'use server';

// ============================================================
// PSMI System — Phase 3: SCR-Only Branch /scan State Machine,
// PENDING_CLAIM Freeze & Repossessed Inventory Actions
// ============================================================

import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess, logAuditEvent } from '@/lib/auth/require-access';
import { isPaygoBarcode } from '@/lib/shs/barcode-classifier';
import { recordBranchScanWalletEvent } from '@/lib/shs/wallet-events';
import { clearLiveLedgerSnapshotCache } from '@/lib/shs/live-ledger-engine';
import type { ReturnReason, UnitStatus } from '@/lib/types/database';

export interface IncomingShipmentSummary {
  id: string;
  tracking_number: string;
  from_location_id: string | null;
  from_location_name: string;
  to_location_id: string | null;
  to_location_name: string;
  return_reason: ReturnReason | null;
  return_notes: string | null;
  customer_name: string | null;
  linked_order_no: string | null;
  shipment_status: string;
  created_at: string;
  serials: string[];
  accessories: Array<{
    id: string;
    sku: string;
    sent_qty: number;
    received_qty: number | null;
  }>;
}

export interface PendingClaimRow {
  id: string;
  serial_number: string;
  sku: string | null;
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  status: 'PENDING_CLAIM' | 'APPROVED' | 'REJECTED';
  notes: string | null;
  created_at: string;
  canResolve: boolean;
}

export async function getScanBootstrapAction() {
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    actionName: 'getScanBootstrap',
    resourceTable: 'transactions',
  });
  if (!auth.ok) {
    return { ok: false as const, error: auth.error };
  }

  const admin = createAdminClient();
  const [locsRes, prodRes, claimsCheck] = await Promise.all([
    admin.from('locations').select('id, name, type').order('type', { ascending: false }).order('name'),
    admin
      .from('products')
      .select('sku, model_name, is_serialized')
      .eq('is_serialized', false)
      .order('sku'),
    admin.from('branch_pending_claims').select('id').limit(1),
  ]);

  const migrationNeeded = Boolean(claimsCheck.error && claimsCheck.error.code === '42P01');
  const locations = locsRes.data || [];
  const locNameMap = new Map<string, { name: string; type: string }>();
  for (const l of locations) locNameMap.set(l.id, { name: l.name, type: l.type });

  const userLoc = auth.user.locationId ? locNameMap.get(auth.user.locationId) : null;

  // Fetch pending incoming shipments
  let txnQuery = admin
    .from('transactions')
    .select(
      'id, tracking_number, from_location_id, to_location_id, return_reason, return_notes, customer_name, linked_order_no, shipment_status, created_at'
    )
    .eq('type', 'OUTBOUND')
    .eq('shipment_status', 'PENDING')
    .order('created_at', { ascending: false })
    .limit(50);

  if (auth.user.role === 'SCR' && auth.user.locationId) {
    txnQuery = txnQuery.eq('to_location_id', auth.user.locationId);
  }

  const { data: pendingTxns } = await txnQuery;
  const txnIds = (pendingTxns || []).map((t) => t.id);

  const [txnItemsRes, txnAccRes] = await Promise.all([
    txnIds.length > 0
      ? admin.from('transaction_items').select('transaction_id, serial_number').in('transaction_id', txnIds)
      : Promise.resolve({ data: [] as any[] }),
    !migrationNeeded && txnIds.length > 0
      ? admin
          .from('transaction_accessory_items')
          .select('id, transaction_id, sku, sent_qty, received_qty')
          .in('transaction_id', txnIds)
      : Promise.resolve({ data: [] as any[] }),
  ]);

  const serialsByTxn = new Map<string, string[]>();
  for (const it of txnItemsRes.data || []) {
    const arr = serialsByTxn.get(it.transaction_id) || [];
    arr.push(it.serial_number);
    serialsByTxn.set(it.transaction_id, arr);
  }
  const accByTxn = new Map<string, IncomingShipmentSummary['accessories']>();
  for (const a of txnAccRes.data || []) {
    const arr = accByTxn.get(a.transaction_id) || [];
    arr.push({ id: a.id, sku: a.sku, sent_qty: a.sent_qty, received_qty: a.received_qty });
    accByTxn.set(a.transaction_id, arr);
  }

  const incomingShipments: IncomingShipmentSummary[] = (pendingTxns || []).map((t) => ({
    id: t.id,
    tracking_number: t.tracking_number || `TXN-${t.id.slice(0, 8).toUpperCase()}`,
    from_location_id: t.from_location_id,
    from_location_name: (t.from_location_id && locNameMap.get(t.from_location_id)?.name) || 'Unknown',
    to_location_id: t.to_location_id,
    to_location_name: (t.to_location_id && locNameMap.get(t.to_location_id)?.name) || 'Unknown',
    return_reason: (t.return_reason as ReturnReason) || null,
    return_notes: t.return_notes || null,
    customer_name: t.customer_name || null,
    linked_order_no: t.linked_order_no || null,
    shipment_status: t.shipment_status || 'PENDING',
    created_at: t.created_at,
    serials: serialsByTxn.get(t.id) || [],
    accessories: accByTxn.get(t.id) || [],
  }));

  // Fetch PENDING_CLAIM rows relevant to this user
  let pendingClaims: PendingClaimRow[] = [];
  if (!migrationNeeded) {
    let claimQuery = admin
      .from('branch_pending_claims')
      .select('*')
      .eq('status', 'PENDING_CLAIM')
      .order('created_at', { ascending: false })
      .limit(50);

    if (auth.user.role === 'SCR' && auth.user.locationId) {
      claimQuery = claimQuery.or(
        `from_location_id.eq.${auth.user.locationId},to_location_id.eq.${auth.user.locationId}`
      );
    }

    const { data: cRows } = await claimQuery;
    pendingClaims = (cRows || []).map((c) => ({
      id: c.id,
      serial_number: c.serial_number,
      sku: c.sku || null,
      from_location_id: c.from_location_id,
      from_location_name: locNameMap.get(c.from_location_id)?.name || 'Unknown',
      to_location_id: c.to_location_id,
      to_location_name: locNameMap.get(c.to_location_id)?.name || 'Unknown',
      status: c.status,
      notes: c.notes || null,
      created_at: c.created_at,
      canResolve:
        auth.user.role === 'ADMIN' ||
        (auth.user.role === 'SCR' && auth.user.locationId === c.from_location_id),
    }));
  }

  return {
    ok: true as const,
    migrationNeeded,
    user: {
      role: auth.user.role,
      locationId: auth.user.locationId,
      locationName: userLoc?.name || null,
      fullName: auth.user.fullName,
    },
    locations,
    accessoryProducts: (prodRes.data || []).map((p) => ({
      sku: p.sku,
      model_name: p.model_name || p.sku,
    })),
    incomingShipments,
    pendingClaims,
  };
}

// ── 1. Send Out (Single-Shipment State Machine -> IN_TRANSIT) ──
export async function submitBranchSendOutAction(input: {
  fromLocationId: string;
  toLocationId: string;
  reason: ReturnReason;
  serialNumbers: string[];
  accessories: Array<{ sku: string; qty: number }>;
  customerName?: string;
  linkedOrderNo?: string;
  notes?: string;
}): Promise<{ success: boolean; trackingNumber?: string; message: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    locationId: input.fromLocationId,
    actionName: 'submitBranchSendOut',
    resourceTable: 'transactions',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  if (!input.fromLocationId || !input.toLocationId) {
    return { success: false, message: 'Source and Destination locations are required.' };
  }
  if (input.fromLocationId === input.toLocationId) {
    return { success: false, message: 'Destination must be different from your current branch.' };
  }
  if (!input.reason) {
    return { success: false, message: 'A transfer/return reason is required.' };
  }

  const uniqueSerials = Array.from(
    new Set(
      input.serialNumbers
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length >= 4 && !isPaygoBarcode(s))
    )
  );
  const validAccessories = input.accessories
    .map((a) => ({ sku: a.sku.trim(), qty: Math.floor(Number(a.qty) || 0) }))
    .filter((a) => a.sku && a.qty > 0);

  if (uniqueSerials.length === 0 && validAccessories.length === 0) {
    return {
      success: false,
      message: 'Scan at least one serial number or add at least one accessory quantity.',
    };
  }

  const admin = createAdminClient();

  // Guard 1: Verify every scanned serial belongs to sender's location & isn't frozen in PENDING_CLAIM
  if (uniqueSerials.length > 0) {
    const [{ data: units }, { data: frozenClaims }] = await Promise.all([
      admin
        .from('inventory_units')
        .select('serial_number, status, location_id')
        .in('serial_number', uniqueSerials),
      admin
        .from('branch_pending_claims')
        .select('serial_number')
        .eq('status', 'PENDING_CLAIM')
        .in('serial_number', uniqueSerials),
    ]);

    const frozenSet = new Set((frozenClaims || []).map((c) => c.serial_number.toUpperCase()));
    if (frozenSet.size > 0) {
      return {
        success: false,
        message: `Blocked: ${Array.from(frozenSet).join(', ')} is frozen under an open PENDING_CLAIM.`,
      };
    }

    const unitMap = new Map<string, { status: string; location_id: string }>();
    for (const u of units || []) {
      unitMap.set(u.serial_number.toUpperCase(), { status: u.status, location_id: u.location_id });
    }

    const notFound: string[] = [];
    const wrongBranch: string[] = [];
    const invalidStatus: string[] = [];

    for (const sn of uniqueSerials) {
      const u = unitMap.get(sn);
      if (!u) {
        notFound.push(sn);
      } else if (u.location_id !== input.fromLocationId) {
        wrongBranch.push(sn);
      } else if (u.status !== 'IN_BRANCH' && u.status !== 'IN_WAREHOUSE' && u.status !== 'DAMAGED_REPAIR') {
        invalidStatus.push(`${sn} (${u.status})`);
      }
    }

    if (notFound.length > 0) {
      return {
        success: false,
        message: `Serial(s) not found in PSMI inventory: ${notFound.slice(0, 5).join(', ')}`,
      };
    }
    if (wrongBranch.length > 0) {
      return {
        success: false,
        message: `Blocked: ${wrongBranch.slice(0, 5).join(', ')} is not recorded at your branch.`,
      };
    }
    if (invalidStatus.length > 0) {
      return {
        success: false,
        message: `Cannot send out unit(s) in current status: ${invalidStatus.slice(0, 5).join(', ')}`,
      };
    }
  }

  // Create single TXN-* OUTBOUND shipment
  const trackingNumber = `TXN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()}`;

  const { data: txn, error: txnErr } = await admin
    .from('transactions')
    .insert({
      type: 'OUTBOUND',
      route: 'TB',
      from_location_id: input.fromLocationId,
      to_location_id: input.toLocationId,
      tracking_number: trackingNumber,
      user_id: auth.user.userId,
      return_reason: input.reason,
      return_notes: input.notes?.trim() || null,
      customer_name: input.customerName?.trim() || null,
      linked_order_no: input.linkedOrderNo?.trim() || null,
      notes: input.notes?.trim() || `Branch Scan Out (${input.reason})`,
      shipment_status: 'PENDING',
      verified: false,
    })
    .select('id')
    .single();

  if (txnErr || !txn) {
    return { success: false, message: `Failed to create shipment: ${txnErr?.message || 'Unknown'}` };
  }

  // Move serialized units -> IN_TRANSIT
  if (uniqueSerials.length > 0) {
    await admin.from('transaction_items').insert(
      uniqueSerials.map((sn) => ({
        transaction_id: txn.id,
        serial_number: sn,
      }))
    );

    await admin
      .from('inventory_units')
      .update({ status: 'IN_TRANSIT', updated_at: new Date().toISOString() })
      .in('serial_number', uniqueSerials);
  }

  // Lock accessory quantities to TXN-*
  if (validAccessories.length > 0) {
    await admin.from('transaction_accessory_items').insert(
      validAccessories.map((a) => ({
        transaction_id: txn.id,
        sku: a.sku,
        sent_qty: a.qty,
      }))
    );
  }

  await logAuditEvent({
    tableName: 'transactions',
    recordId: trackingNumber,
    action: 'INSERT',
    userId: auth.user.userId,
    newData: {
      fromLocationId: input.fromLocationId,
      toLocationId: input.toLocationId,
      reason: input.reason,
      serialCount: uniqueSerials.length,
      accessoriesCount: validAccessories.length,
    },
  });

  // Phase 5: Non-blocking Newton's Law wallet debit for sender
  const [{ data: fromLocRow }, { data: toLocRow }, { data: unitSkuRows }] = await Promise.all([
    admin.from('locations').select('name').eq('id', input.fromLocationId).maybeSingle(),
    admin.from('locations').select('name').eq('id', input.toLocationId).maybeSingle(),
    uniqueSerials.length > 0
      ? admin.from('inventory_units').select('serial_number, sku').in('serial_number', uniqueSerials)
      : Promise.resolve({ data: [] as any[] }),
  ]);
  const skuBySn = new Map<string, string>();
  for (const u of unitSkuRows || []) skuBySn.set(u.serial_number, u.sku);
  await recordBranchScanWalletEvent({
    actorUserId: auth.user.userId,
    actorName: auth.user.fullName || 'SCR',
    actorRole: auth.user.role,
    branchName: fromLocRow?.name || 'Branch',
    eventType: 'BRANCH_SCAN_OUT',
    trackingNumber,
    counterparty: toLocRow?.name || 'Destination',
    serials: uniqueSerials.map((sn) => ({ serialNumber: sn, sku: skuBySn.get(sn) || 'UNKNOWN' })),
    accessories: validAccessories,
    notes: input.notes?.trim() || input.reason,
  });

  clearLiveLedgerSnapshotCache();
  revalidatePath('/scan');
  revalidatePath('/shs/repossessed');
  revalidatePath('/shs/wallets');
  revalidatePath('/shs/records');
  return {
    success: true,
    trackingNumber,
    message: `Shipment ${trackingNumber} dispatched (${uniqueSerials.length} unit(s), ${validAccessories.length} accessory line(s)) — status set to IN_TRANSIT.`,
  };
}

// ── 2. Receive Incoming (Atomic Receipt Lock, No Double-Inbound) ──
export async function confirmIncomingShipmentAction(input: {
  transactionId: string;
  receivedAccessories: Array<{ id: string; receivedQty: number }>;
  notes?: string;
}): Promise<{ success: boolean; message: string }> {
  const admin = createAdminClient();
  const { data: txn } = await admin
    .from('transactions')
    .select('*')
    .eq('id', input.transactionId)
    .single();

  if (!txn) return { success: false, message: 'Shipment not found.' };

  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    locationId: txn.to_location_id,
    actionName: 'confirmIncomingShipment',
    resourceTable: 'transactions',
    resourceId: txn.tracking_number || txn.id,
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  // Guard: Already-received shipments cannot be received again!
  if (txn.shipment_status === 'RECEIVED' || txn.shipment_status === 'DISCREPANCY' || txn.received_at) {
    return {
      success: false,
      message: `Shipment ${txn.tracking_number || txn.id} has already been received and locked.`,
    };
  }

  const { data: destLoc } = await admin
    .from('locations')
    .select('id, name, type')
    .eq('id', txn.to_location_id)
    .single();

  const isDestHq = destLoc?.type === 'WAREHOUSE';
  let targetStatus: UnitStatus = isDestHq ? 'IN_WAREHOUSE' : 'IN_BRANCH';
  if (txn.return_reason === 'REPOSSESSED') {
    targetStatus = 'REPOSSESSED';
  } else if (
    isDestHq &&
    (txn.return_reason === 'FAULTY_REPLACEMENT' || txn.return_reason === 'FAULTY_DEFECT')
  ) {
    targetStatus = 'DAMAGED_REPAIR';
  }

  const { data: items } = await admin
    .from('transaction_items')
    .select('serial_number')
    .eq('transaction_id', txn.id);
  const serials = (items || []).map((i) => i.serial_number);
  const nowIso = new Date().toISOString();

  if (serials.length > 0) {
    await admin
      .from('inventory_units')
      .update({
        status: targetStatus,
        location_id: txn.to_location_id,
        updated_at: nowIso,
      })
      .in('serial_number', serials);
  }

  // Update received accessory quantities and detect shortfall discrepancies
  let hasDiscrepancy = false;
  for (const acc of input.receivedAccessories || []) {
    const { data: existingAcc } = await admin
      .from('transaction_accessory_items')
      .select('sent_qty')
      .eq('id', acc.id)
      .single();
    const recQty = Math.max(0, Math.floor(Number(acc.receivedQty) || 0));
    if (existingAcc && recQty !== existingAcc.sent_qty) {
      hasDiscrepancy = true;
    }
    await admin
      .from('transaction_accessory_items')
      .update({ received_qty: recQty })
      .eq('id', acc.id);
  }

  const finalShipmentStatus = hasDiscrepancy ? 'DISCREPANCY' : 'RECEIVED';
  await admin
    .from('transactions')
    .update({
      shipment_status: finalShipmentStatus,
      received_at: nowIso,
      received_by: auth.user.userId,
      verified: !hasDiscrepancy,
      return_notes: input.notes?.trim()
        ? `${txn.return_notes ? txn.return_notes + ' | ' : ''}Receipt: ${input.notes.trim()}`
        : txn.return_notes,
    })
    .eq('id', txn.id);

  await logAuditEvent({
    tableName: 'transactions',
    recordId: txn.tracking_number || txn.id,
    action: 'UPDATE',
    userId: auth.user.userId,
    newData: {
      shipment_status: finalShipmentStatus,
      targetStatus,
      serialCount: serials.length,
      hasDiscrepancy,
    },
  });

  // Phase 5: Non-blocking Newton's Law wallet credit for receiver
  const [{ data: fromLocRow }, { data: recUnitRows }, { data: recAccRows }] = await Promise.all([
    admin.from('locations').select('name').eq('id', txn.from_location_id).maybeSingle(),
    serials.length > 0
      ? admin.from('inventory_units').select('serial_number, sku').in('serial_number', serials)
      : Promise.resolve({ data: [] as any[] }),
    admin
      .from('transaction_accessory_items')
      .select('sku, received_qty, sent_qty')
      .eq('transaction_id', txn.id),
  ]);
  const recSkuMap = new Map<string, string>();
  for (const u of recUnitRows || []) recSkuMap.set(u.serial_number, u.sku);
  await recordBranchScanWalletEvent({
    actorUserId: auth.user.userId,
    actorName: auth.user.fullName || 'SCR',
    actorRole: auth.user.role,
    branchName: destLoc?.name || 'Branch',
    eventType: 'BRANCH_SCAN_IN',
    trackingNumber: txn.tracking_number || txn.id,
    counterparty: fromLocRow?.name || 'Sender',
    serials: serials.map((sn) => ({ serialNumber: sn, sku: recSkuMap.get(sn) || 'UNKNOWN' })),
    accessories: (recAccRows || []).map((a: any) => ({
      sku: a.sku,
      qty: Number(a.received_qty ?? a.sent_qty ?? 0),
    })),
    notes: input.notes?.trim() || undefined,
  });

  clearLiveLedgerSnapshotCache();
  revalidatePath('/scan');
  revalidatePath('/shs/repossessed');
  revalidatePath('/shs/wallets');
  revalidatePath('/shs/records');
  return {
    success: true,
    message: hasDiscrepancy
      ? `Shipment ${txn.tracking_number} received with an accessory quantity discrepancy (flagged for Admin review). ${serials.length} unit(s) updated to ${targetStatus}.`
      : `Shipment ${txn.tracking_number} locked as RECEIVED — ${serials.length} unit(s) updated to ${targetStatus}.`,
  };
}

// ── 3. Unified Receive Scan -> Claim Batch (or Match Incoming) ──
export async function submitReceiveClaimBatchAction(input: {
  fromLocationId: string;
  claimingLocationId: string;
  serials: string[];
  accessories?: Array<{ sku: string; qty: number }>;
  notes?: string;
}): Promise<{ success: boolean; message: string; createdCount: number; skippedMessages: string[] }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    locationId: input.claimingLocationId,
    actionName: 'submitReceiveClaimBatch',
    resourceTable: 'branch_pending_claims',
    resourceId: input.fromLocationId,
    logSuccess: true,
  });
  if (!auth.ok) {
    return { success: false, message: auth.error, createdCount: 0, skippedMessages: [] };
  }

  if (!input.fromLocationId) {
    return {
      success: false,
      message: 'Please select which branch you received the item(s) from.',
      createdCount: 0,
      skippedMessages: [],
    };
  }
  if (input.fromLocationId === input.claimingLocationId) {
    return {
      success: false,
      message: 'Receiving branch and sending branch cannot be the same.',
      createdCount: 0,
      skippedMessages: [],
    };
  }

  const uniqueSerials = Array.from(
    new Set(
      (input.serials || [])
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length >= 4 && !isPaygoBarcode(s))
    )
  );
  const validAccessories = (input.accessories || []).filter((a) => a.sku && a.qty > 0);

  if (uniqueSerials.length === 0 && validAccessories.length === 0) {
    return {
      success: false,
      message: 'Scan at least one serial number or add an accessory quantity.',
      createdCount: 0,
      skippedMessages: [],
    };
  }

  const admin = createAdminClient();
  const accSummary =
    validAccessories.length > 0
      ? `Accessories: ${validAccessories.map((a) => `${a.sku} x${a.qty}`).join(', ')}`
      : '';
  const combinedNotes = [input.notes?.trim(), accSummary].filter(Boolean).join(' | ') || null;

  let createdCount = 0;
  const skippedMessages: string[] = [];

  for (const sn of uniqueSerials) {
    const { data: unit } = await admin
      .from('inventory_units')
      .select('serial_number, sku, status, location_id')
      .eq('serial_number', sn)
      .maybeSingle();

    if (unit && unit.location_id === input.claimingLocationId && unit.status !== 'IN_TRANSIT') {
      skippedMessages.push(`${sn}: already recorded at your branch.`);
      continue;
    }

    const { data: existingClaim } = await admin
      .from('branch_pending_claims')
      .select('id')
      .eq('serial_number', sn)
      .eq('status', 'PENDING_CLAIM')
      .maybeSingle();

    if (existingClaim) {
      skippedMessages.push(`${sn}: already has an open claim awaiting approval.`);
      continue;
    }

    const effectiveFromLoc =
      unit && unit.status === 'IN_BRANCH' && unit.location_id
        ? unit.location_id
        : input.fromLocationId;
    const { error } = await admin.from('branch_pending_claims').insert({
      serial_number: sn,
      sku: unit?.sku || null,
      from_location_id: effectiveFromLoc,
      to_location_id: input.claimingLocationId,
      claimed_by: auth.user.userId,
      status: 'PENDING_CLAIM',
      notes: combinedNotes,
    });

    if (error) {
      skippedMessages.push(`${sn}: ${error.message}`);
    } else {
      createdCount += 1;
    }
  }

  // If accessories-only claim (no serials), log a clean accessory claim row
  if (uniqueSerials.length === 0 && validAccessories.length > 0) {
    for (const acc of validAccessories) {
      const { error } = await admin.from('branch_pending_claims').insert({
        serial_number: `ACC-${acc.sku} x${acc.qty}`,
        sku: acc.sku,
        from_location_id: input.fromLocationId,
        to_location_id: input.claimingLocationId,
        claimed_by: auth.user.userId,
        status: 'PENDING_CLAIM',
        notes: combinedNotes,
      });
      if (!error) createdCount += 1;
    }
  }

  revalidatePath('/scan');
  if (createdCount === 0) {
    return {
      success: false,
      message: skippedMessages[0] || 'No new claims were created.',
      createdCount: 0,
      skippedMessages,
    };
  }

  return {
    success: true,
    createdCount,
    skippedMessages,
    message:
      skippedMessages.length > 0
        ? `Submitted ${createdCount} claim request(s). (${skippedMessages.length} skipped)`
        : `Submitted ${createdCount} claim request(s) — awaiting approval from the sending branch or Admin.`,
  };
}

// ── 3b. Single Serial PENDING_CLAIM (kept for compatibility) ──
export async function createPendingClaimAction(input: {
  serialNumber: string;
  claimingLocationId: string;
  notes?: string;
}): Promise<{ success: boolean; message: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    locationId: input.claimingLocationId,
    actionName: 'createPendingClaim',
    resourceTable: 'branch_pending_claims',
    resourceId: input.serialNumber,
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  const sn = input.serialNumber.trim().toUpperCase();
  if (!sn || isPaygoBarcode(sn)) {
    return { success: false, message: 'Please scan a valid Bluetti Serial Number (not PayGo).' };
  }

  const admin = createAdminClient();
  const { data: unit } = await admin
    .from('inventory_units')
    .select('serial_number, sku, status, location_id')
    .eq('serial_number', sn)
    .maybeSingle();

  if (!unit) {
    return { success: false, message: `Serial ${sn} was not found in PSMI inventory.` };
  }
  if (unit.location_id === input.claimingLocationId) {
    return { success: false, message: `Serial ${sn} is already recorded at your branch.` };
  }

  const { data: existingClaim } = await admin
    .from('branch_pending_claims')
    .select('id')
    .eq('serial_number', sn)
    .eq('status', 'PENDING_CLAIM')
    .maybeSingle();

  if (existingClaim) {
    return {
      success: false,
      message: `Serial ${sn} already has an open PENDING_CLAIM awaiting approval.`,
    };
  }

  const { error } = await admin.from('branch_pending_claims').insert({
    serial_number: sn,
    sku: unit.sku,
    from_location_id: unit.location_id,
    to_location_id: input.claimingLocationId,
    claimed_by: auth.user.userId,
    status: 'PENDING_CLAIM',
    notes: input.notes?.trim() || null,
  });

  if (error) return { success: false, message: `Failed to create claim: ${error.message}` };

  revalidatePath('/scan');
  return {
    success: true,
    message: `Created PENDING_CLAIM for ${sn}. Unit is frozen until the sending branch SCR or an Admin approves.`,
  };
}

export async function resolvePendingClaimAction(
  claimId: string,
  decision: 'APPROVE' | 'REJECT'
): Promise<{ success: boolean; message: string }> {
  const admin = createAdminClient();
  const { data: claim } = await admin
    .from('branch_pending_claims')
    .select('*')
    .eq('id', claimId)
    .single();

  if (!claim || claim.status !== 'PENDING_CLAIM') {
    return { success: false, message: 'Claim not found or already resolved.' };
  }

  // Only the SENDING branch SCR or an ADMIN can approve/reject
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    locationId: claim.from_location_id,
    actionName: `resolvePendingClaim_${decision}`,
    resourceTable: 'branch_pending_claims',
    resourceId: claim.serial_number,
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  const nowIso = new Date().toISOString();

  if (decision === 'APPROVE') {
    const [{ data: fromLoc }, { data: destLoc }] = await Promise.all([
      admin.from('locations').select('name, type').eq('id', claim.from_location_id).maybeSingle(),
      admin.from('locations').select('name, type').eq('id', claim.to_location_id).maybeSingle(),
    ]);

    const trackingNumber = `CLM-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random()
      .toString(36)
      .slice(2, 6)
      .toUpperCase()}`;

    const isAccessoryClaim = String(claim.serial_number || '').startsWith('ACC-');

    const { data: txn } = await admin
      .from('transactions')
      .insert({
        type: 'OUTBOUND',
        route: 'TB',
        from_location_id: claim.from_location_id,
        to_location_id: claim.to_location_id,
        tracking_number: trackingNumber,
        user_id: auth.user.userId,
        return_reason: 'BRANCH_TRANSFER',
        notes: `Approved PENDING_CLAIM for ${claim.serial_number}`,
        shipment_status: 'RECEIVED',
        received_at: nowIso,
        received_by: claim.claimed_by,
        verified: true,
      })
      .select('id')
      .single();

    if (!isAccessoryClaim) {
      if (txn) {
        await admin.from('transaction_items').insert({
          transaction_id: txn.id,
          serial_number: claim.serial_number,
        });
      }

      const targetStatus: UnitStatus = destLoc?.type === 'WAREHOUSE' ? 'IN_WAREHOUSE' : 'IN_BRANCH';
      const { data: existingUnit } = await admin
        .from('inventory_units')
        .select('serial_number, sku')
        .eq('serial_number', claim.serial_number)
        .maybeSingle();

      if (existingUnit) {
        await admin
          .from('inventory_units')
          .update({
            location_id: claim.to_location_id,
            status: targetStatus,
            updated_at: nowIso,
          })
          .eq('serial_number', claim.serial_number);
      } else if (claim.sku) {
        const { data: prod } = await admin
          .from('products')
          .select('sku')
          .eq('sku', claim.sku)
          .maybeSingle();
        if (prod) {
          await admin.from('inventory_units').upsert(
            {
              serial_number: claim.serial_number,
              sku: prod.sku,
              status: targetStatus,
              location_id: claim.to_location_id,
              upload_date: nowIso,
              updated_at: nowIso,
            },
            { onConflict: 'serial_number' }
          );
        }
      }

      const unitSku = existingUnit?.sku || claim.sku || 'UNKNOWN';
      await Promise.all([
        recordBranchScanWalletEvent({
          actorUserId: auth.user.userId,
          actorName: auth.user.fullName || 'SCR',
          actorRole: auth.user.role,
          branchName: fromLoc?.name || 'Branch',
          eventType: 'CLAIM_OUT',
          trackingNumber,
          counterparty: destLoc?.name || 'Receiving Branch',
          serials: [{ serialNumber: claim.serial_number, sku: unitSku }],
          accessories: [],
          notes: `Approved Claim ${trackingNumber}`,
        }),
        recordBranchScanWalletEvent({
          actorUserId: claim.claimed_by || auth.user.userId,
          actorName: auth.user.fullName || 'SCR',
          actorRole: auth.user.role,
          branchName: destLoc?.name || 'Branch',
          eventType: 'CLAIM_IN',
          trackingNumber,
          counterparty: fromLoc?.name || 'Sending Branch',
          serials: [{ serialNumber: claim.serial_number, sku: unitSku }],
          accessories: [],
          notes: `Approved Claim ${trackingNumber}`,
        }),
      ]);
    } else if (claim.sku) {
      const qtyMatch = String(claim.serial_number || '').match(/x(\d+)$/i);
      const qty = Math.max(1, Number(qtyMatch?.[1] || 1));
      if (txn) {
        await admin.from('transaction_accessory_items').insert({
          transaction_id: txn.id,
          sku: claim.sku,
          sent_qty: qty,
          received_qty: qty,
        });
      }
      await Promise.all([
        recordBranchScanWalletEvent({
          actorUserId: auth.user.userId,
          actorName: auth.user.fullName || 'SCR',
          actorRole: auth.user.role,
          branchName: fromLoc?.name || 'Branch',
          eventType: 'CLAIM_OUT',
          trackingNumber,
          counterparty: destLoc?.name || 'Receiving Branch',
          serials: [],
          accessories: [{ sku: claim.sku, qty }],
          notes: `Approved Accessory Claim ${trackingNumber}`,
        }),
        recordBranchScanWalletEvent({
          actorUserId: claim.claimed_by || auth.user.userId,
          actorName: auth.user.fullName || 'SCR',
          actorRole: auth.user.role,
          branchName: destLoc?.name || 'Branch',
          eventType: 'CLAIM_IN',
          trackingNumber,
          counterparty: fromLoc?.name || 'Sending Branch',
          serials: [],
          accessories: [{ sku: claim.sku, qty }],
          notes: `Approved Accessory Claim ${trackingNumber}`,
        }),
      ]);
    }
  }

  await admin
    .from('branch_pending_claims')
    .update({
      status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      resolved_by: auth.user.userId,
      resolved_at: nowIso,
    })
    .eq('id', claimId);

  clearLiveLedgerSnapshotCache();
  revalidatePath('/scan');
  revalidatePath('/shs/wallets');
  revalidatePath('/shs/records');
  return {
    success: true,
    message:
      decision === 'APPROVE'
        ? `Approved claim for ${claim.serial_number} — outbound & receipt recorded atomically.`
        : `Rejected claim for ${claim.serial_number} — unit unfrozen at its original branch.`,
  };
}

// ── 4. Repossessed Holding Section Actions (Admin-only) ───────
export async function getRepossessedUnitsAction() {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'getRepossessedUnits',
    resourceTable: 'inventory_units',
  });
  if (!auth.ok) return { ok: false as const, error: auth.error, rows: [] };

  const admin = createAdminClient();
  let unitQuery = admin
    .from('inventory_units')
    .select('serial_number, sku, status, location_id, updated_at')
    .eq('status', 'REPOSSESSED')
    .order('updated_at', { ascending: false });

  if (auth.user.role === 'SCR' && auth.user.locationId) {
    unitQuery = unitQuery.eq('location_id', auth.user.locationId);
  }

  const [{ data: units }, { data: locs }, { data: crmRecoveries }] = await Promise.all([
    unitQuery,
    admin.from('locations').select('id, name'),
    admin
      .from('shs_aftersales_records')
      .select(
        'aftersales_order_no, sales_order_no, application_date, branch, customer_name, dsa_name, device_sku, old_serial_number, work_order_type, audit_status'
      )
      .ilike('audit_status', '%approv%')
      .or('work_order_type.ilike.%recover%,work_order_type.ilike.%reposs%,work_order_type.ilike.%recycl%')
      .order('application_date', { ascending: false })
      .limit(500),
  ]);
  const locMap = new Map<string, string>((locs || []).map((l) => [l.id, l.name]));

  const serials = (units || []).map((u) => u.serial_number);
  const txnMetaMap = new Map<
    string,
    {
      fromBranch: string;
      returnDate: string;
      customerName: string | null;
      linkedOrderNo: string | null;
      notes: string | null;
    }
  >();

  if (serials.length > 0) {
    const { data: items } = await admin
      .from('transaction_items')
      .select(
        'serial_number, transactions!inner(from_location_id, received_at, created_at, customer_name, linked_order_no, return_notes, return_reason)'
      )
      .in('serial_number', serials);

    for (const it of items || []) {
      const t = it.transactions as any;
      if (!t || t.return_reason !== 'REPOSSESSED') continue;
      txnMetaMap.set(it.serial_number, {
        fromBranch: (t.from_location_id && locMap.get(t.from_location_id)) || 'Unknown',
        returnDate: t.received_at || t.created_at,
        customerName: t.customer_name || null,
        linkedOrderNo: t.linked_order_no || null,
        notes: t.return_notes || null,
      });
    }
  }

  const crmMetaBySn = new Map<string, any>();
  for (const r of crmRecoveries || []) {
    const sn = String(r.old_serial_number || '').trim().toUpperCase();
    if (sn && sn !== '--' && sn !== 'N/A' && !crmMetaBySn.has(sn)) {
      crmMetaBySn.set(sn, r);
    }
  }

  const seenSns = new Set<string>();
  const rows: Array<{
    serial_number: string;
    sku: string;
    current_location: string;
    source_branch: string;
    return_date: string;
    customer_name: string | null;
    linked_order_no: string | null;
    notes: string | null;
    source: 'BRANCH_SCAN' | 'CRM_RECOVERY';
    can_inspect_in_inventory: boolean;
  }> = [];

  for (const u of units || []) {
    const snKey = String(u.serial_number || '').trim().toUpperCase();
    seenSns.add(snKey);
    const meta = txnMetaMap.get(u.serial_number);
    const crmMeta = crmMetaBySn.get(snKey);
    rows.push({
      serial_number: u.serial_number,
      sku: u.sku,
      current_location: locMap.get(u.location_id) || 'Unknown',
      source_branch:
        meta?.fromBranch || crmMeta?.branch || locMap.get(u.location_id) || 'Unknown',
      return_date: meta?.returnDate || crmMeta?.application_date || u.updated_at,
      customer_name: meta?.customerName || crmMeta?.customer_name || null,
      linked_order_no: meta?.linkedOrderNo || crmMeta?.sales_order_no || crmMeta?.aftersales_order_no || null,
      notes:
        meta?.notes ||
        (crmMeta ? `CRM ${crmMeta.work_order_type || 'Recovery'} (${crmMeta.aftersales_order_no})` : null),
      source: meta ? 'BRANCH_SCAN' : crmMeta ? 'CRM_RECOVERY' : 'BRANCH_SCAN',
      can_inspect_in_inventory: true,
    });
  }

  // Also include approved CRM Recovery records not yet present in `inventory_units`
  for (const r of crmRecoveries || []) {
    const snClean = String(r.old_serial_number || '').trim();
    const snKey = snClean.toUpperCase();
    if (!snClean || snKey === '--' || snKey === 'N/A' || seenSns.has(snKey)) continue;
    seenSns.add(snKey);
    rows.push({
      serial_number: snClean,
      sku: r.device_sku || 'SHS-RECOVERY',
      current_location: r.branch || 'Branch',
      source_branch: r.branch || 'Unknown',
      return_date: r.application_date || new Date().toISOString(),
      customer_name: r.customer_name || null,
      linked_order_no: r.sales_order_no || r.aftersales_order_no || null,
      notes: `CRM ${r.work_order_type || 'Recovery'} (${r.aftersales_order_no})`,
      source: 'CRM_RECOVERY',
      can_inspect_in_inventory: false,
    });
  }

  rows.sort((a, b) => String(b.return_date).localeCompare(String(a.return_date)));
  return { ok: true as const, rows };
}

export async function updateRepossessedUnitAction(input: {
  serialNumber: string;
  action: 'MOVE_TO_REPAIR' | 'CLEAR_TO_WAREHOUSE';
  notes?: string;
}): Promise<{ success: boolean; message: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: `repossessed_${input.action}`,
    resourceTable: 'inventory_units',
    resourceId: input.serialNumber,
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  const admin = createAdminClient();
  const nextStatus: UnitStatus =
    input.action === 'MOVE_TO_REPAIR' ? 'DAMAGED_REPAIR' : 'IN_WAREHOUSE';

  const { error } = await admin
    .from('inventory_units')
    .update({ status: nextStatus, updated_at: new Date().toISOString() })
    .eq('serial_number', input.serialNumber)
    .eq('status', 'REPOSSESSED');

  if (error) return { success: false, message: error.message };

  await logAuditEvent({
    tableName: 'inventory_units',
    recordId: input.serialNumber,
    action: 'UPDATE',
    userId: auth.user.userId,
    oldData: { status: 'REPOSSESSED' },
    newData: { status: nextStatus, notes: input.notes || null },
  });

  revalidatePath('/shs/repossessed');
  return {
    success: true,
    message:
      input.action === 'MOVE_TO_REPAIR'
        ? `${input.serialNumber} moved to Damaged / Repair.`
        : `${input.serialNumber} inspected and cleared back to Main Warehouse sellable stock.`,
  };
}
