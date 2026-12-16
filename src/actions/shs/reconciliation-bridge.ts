'use server';

// ============================================================
// PSMI System — SHS to PSMI Auto-Reconciliation Bridge
// ============================================================
// Post-Cutoff (29/09/2026) reconciliation for Lagos HQ transfers:
// 1. Checks if serials already have an OUTBOUND in PSMI.
// 2. Converts matching PENDING_SERIAL units in Lagos HQ to real serials.
// 3. Creates official PSMI OUTBOUND transaction to destination branch.
// 4. Stages unmatched units in NEEDS_REVIEW with 1-click approval.
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { createOutboundTransaction } from '@/actions/outbound';
import { createInboundByQuantity } from '@/actions/inbound';
import { resolvePsmiLocationName } from '@/lib/shs/branch-aliases';
import { isEligibleHqOutboundTransfer, canonicalizeSku } from '@/lib/shs/ground-zero-engine';
import { invalidateShsCloudSnapshots } from '@/lib/shs/live-ledger-engine';
import {
  getPassthroughPoolSnapshot,
  processHqAllotmentToPsmi,
  recordIncomingCentralWarehousePassthroughs,
  type PassthroughLedgerEntry,
  type PassthroughPoolBalanceRow,
} from '@/lib/shs/auto-outbound-bridge';
import { revalidatePath } from 'next/cache';
import fs from 'fs';
import path from 'path';

const CUTOFF_DATE = '2026-09-29T00:00:00Z';
const MAIN_WAREHOUSE_NAME = 'Main Warehouse';
const CACHE_FILE = path.resolve(process.cwd(), '../FISR/cache/transfers_detail_cache.json');

export interface PartShortage {
  sku: string;
  requestedQty: number;
  availableQty: number;
  shortfall: number;
}

export interface ApproveAllotmentResult {
  success: boolean;
  message: string;
  status?:
    | 'SYNCED'
    | 'ALREADY_DISPATCHED'
    | 'PASSTHROUGH_SKIPPED'
    | 'NEEDS_REVIEW'
    | 'SKIPPED'
    | 'ERROR';
  needsInboundConfirmation?: boolean;
  shortages?: PartShortage[];
}

export interface BulkOutboundsPreviewResult {
  ok: boolean;
  error?: string;
  totalSelected: number;
  readyCount: number;
  alreadyDispatchedCount: number;
  unresolvableCount: number;
  totalUnits: number;
  totalParts: number;
  pendingSerialsToConvert: number;
  alreadyDispatchedAllots: string[];
  unresolvableAllots: Array<{ allotNo: string; reason: string }>;
  partShortages: PartShortage[];
}

export interface BulkApproveBatchResult {
  ok: boolean;
  error?: string;
  synced: number;
  alreadyDispatched: number;
  failed: number;
  failures: Array<{ allotNo: string; message: string }>;
}

function findMainWarehouse<T extends { id: string; name: string; type: string }>(
  locations: T[]
): T | undefined {
  return (
    locations.find((l) => l.name.toLowerCase().trim() === MAIN_WAREHOUSE_NAME.toLowerCase()) ||
    locations.find((l) => l.type === 'WAREHOUSE')
  );
}

async function resolveBranchLocation<T extends { id: string; name: string; type: string }>(
  admin: ReturnType<typeof createAdminClient>,
  locations: T[],
  rawBranch: string | null | undefined,
  receiverName: string | null | undefined,
  allotTime: string | null | undefined
): Promise<{ location: T | undefined; resolvedBranchName: string | null }> {
  const rawLower = String(rawBranch || '').trim().toLowerCase();
  let resolvedName: string | null =
    rawLower === 'lagos hq' || rawLower.includes('lagos hq')
      ? 'Lagos HQ'
      : resolvePsmiLocationName(rawBranch, allotTime);

  if (!resolvedName && receiverName) {
    const cleanReceiver = receiverName.trim();
    const { data: rosterMatches } = await admin
      .from('shs_staff_roster')
      .select('branch, staff_name')
      .ilike('staff_name', cleanReceiver)
      .limit(1);

    const rosterBranch = rosterMatches?.[0]?.branch;
    if (rosterBranch) {
      const rbLower = String(rosterBranch).trim().toLowerCase();
      resolvedName =
        rbLower === 'lagos hq' || rbLower.includes('lagos hq')
          ? 'Lagos HQ'
          : resolvePsmiLocationName(rosterBranch, allotTime);
    }
  }

  if (!resolvedName) {
    return { location: undefined, resolvedBranchName: rawBranch || null };
  }

  const location = locations.find(
    (l) => l.name.toLowerCase().trim() === resolvedName!.toLowerCase().trim()
  );
  return { location, resolvedBranchName: resolvedName };
}

async function ensureProductsRegistered(
  admin: ReturnType<typeof createAdminClient>,
  serializedItems: Array<{ sku: string }>,
  partsItems: Array<{ sku: string }>
): Promise<Map<string, string>> {
  const skuKindMap = new Map<string, { sku: string; isSerialized: boolean }>();
  for (const item of partsItems) {
    const sku = item.sku.trim();
    const key = sku.toLowerCase();
    if (sku && !skuKindMap.has(key)) skuKindMap.set(key, { sku, isSerialized: false });
  }
  for (const item of serializedItems) {
    const sku = item.sku.trim();
    const key = sku.toLowerCase();
    if (sku) skuKindMap.set(key, { sku, isSerialized: true });
  }

  const canonicalSkuMap = new Map<string, string>();
  if (skuKindMap.size === 0) return canonicalSkuMap;

  const { data: existing } = await admin
    .from('products')
    .select('sku');

  for (const p of existing || []) {
    if (p.sku) {
      canonicalSkuMap.set(p.sku.trim().toLowerCase(), p.sku.trim());
    }
  }

  const missingRows: Array<{ sku: string; model_name: string; is_serialized: boolean }> = [];
  for (const [key, info] of skuKindMap.entries()) {
    if (!canonicalSkuMap.has(key)) {
      missingRows.push({
        sku: info.sku,
        model_name: info.sku,
        is_serialized: info.isSerialized,
      });
      canonicalSkuMap.set(key, info.sku);
    }
  }

  if (missingRows.length > 0) {
    await admin.from('products').insert(missingRows);
  }

  return canonicalSkuMap;
}

async function fetchAvailablePartSerials(
  admin: ReturnType<typeof createAdminClient>,
  locationId: string,
  sku: string,
  quantity: number
): Promise<{ serialNumbers: string[]; error: string | null }> {
  const collected: string[] = [];
  const pageSize = Math.max(100, Math.min(1000, quantity));
  let from = 0;

  while (collected.length < quantity) {
    const { data, error } = await admin
      .from('inventory_units')
      .select('serial_number')
      .eq('location_id', locationId)
      .ilike('sku', sku)
      .in('status', ['IN_WAREHOUSE', 'IN_BRANCH'])
      .order('upload_date', { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      return { serialNumbers: [], error: error.message };
    }
    if (!data || data.length === 0) {
      break;
    }

    for (const row of data) {
      if (row.serial_number) {
        collected.push(row.serial_number);
        if (collected.length >= quantity) break;
      }
    }

    if (data.length < pageSize) break;
    from += pageSize;
  }

  return { serialNumbers: collected, error: null };
}

function getCachedAllotmentItems(allotNo: string): {
  serializedItems: Array<{ sku: string; serial_number: string }>;
  partsItems: Array<{ sku: string; quantity: number }>;
  receiver?: string;
} {
  try {
    if (!fs.existsSync(CACHE_FILE)) return { serializedItems: [], partsItems: [] };
    const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    const entry = cache[allotNo];
    if (!entry) return { serializedItems: [], partsItems: [] };
    const serializedItems = (entry.paygo_products || [])
      .filter((eq: any) => Boolean(eq?.sn))
      .map((eq: any) => ({
        sku: String(eq.sku || '').trim(),
        serial_number: String(eq.sn || '').trim(),
      }));
    const partsItems = (entry.parts_products || []).map((pt: any) => ({
      sku: String(pt.sku || '').trim(),
      quantity: Number(pt.quantity) || 0,
    }));
    return {
      serializedItems,
      partsItems,
      receiver: entry.receiver ? String(entry.receiver).trim() : undefined,
    };
  } catch {
    return { serializedItems: [], partsItems: [] };
  }
}

export interface PostCutoffSyncResult {
  allotNo: string;
  destinationBranch: string;
  status: 'ALREADY_DISPATCHED' | 'SYNCED' | 'NEEDS_REVIEW' | 'SKIPPED';
  serializedCount: number;
  partsCount: number;
  message: string;
}

// ── Internal helper: Reconcile Single Post-Cutoff Allotment ───
async function reconcilePostCutoffAllotment(
  allotNo: string,
  userId?: string
): Promise<PostCutoffSyncResult> {
  const admin = createAdminClient();

  // 1. Fetch allotment & its items
  const { data: order } = await admin
    .from('shs_transfers')
    .select('*')
    .eq('allot_no', allotNo)
    .single();

  if (!order) {
    return {
      allotNo,
      destinationBranch: 'Unknown',
      status: 'SKIPPED',
      serializedCount: 0,
      partsCount: 0,
      message: 'Allotment order not found',
    };
  }

  const { data: items } = await admin
    .from('shs_transfer_items')
    .select('*')
    .eq('allot_no', allotNo);

  const serializedItems = (items || []).filter((i) => i.is_serialized && Boolean(i.serial_number));
  const partsItems = (items || []).filter((i) => !i.is_serialized);

  const serials = serializedItems.map((i) => i.serial_number!.trim());

  // 2. Resolve Main Warehouse & Destination Branch location IDs in PSMI
  const { data: locations } = await admin.from('locations').select('id, name, type');
  const locList = locations || [];

  const mainWh = findMainWarehouse(locList);
  const { location: toBranchLoc, resolvedBranchName } = await resolveBranchLocation(
    admin,
    locList,
    order.to_branch,
    order.receiver,
    order.allot_time
  );

  if (!mainWh || !toBranchLoc) {
    await admin
      .from('shs_transfers')
      .update({ psmi_sync_status: 'NEEDS_REVIEW' })
      .eq('allot_no', allotNo);

    return {
      allotNo,
      destinationBranch: resolvedBranchName || order.to_branch || 'Unresolved',
      status: 'NEEDS_REVIEW',
      serializedCount: serializedItems.length,
      partsCount: partsItems.length,
      message: `Destination location for "${resolvedBranchName || order.to_branch}" not found in PSMI locations`,
    };
  }

  // 3. Deduplication Check: Were these serials already dispatched from PSMI?
  if (serials.length > 0) {
    const { data: dispatchedTxnItems } = await admin
      .from('transaction_items')
      .select('serial_number, transactions!inner(type)')
      .in('serial_number', serials)
      .eq('transactions.type', 'OUTBOUND');

    if (dispatchedTxnItems && dispatchedTxnItems.length === serials.length) {
      // All units already dispatched in PSMI
      await admin
        .from('shs_transfers')
        .update({ psmi_sync_status: 'ALREADY_DISPATCHED' })
        .eq('allot_no', allotNo);

      return {
        allotNo,
        destinationBranch: order.to_branch || toBranchLoc.name,
        status: 'ALREADY_DISPATCHED',
        serializedCount: serials.length,
        partsCount: partsItems.length,
        message: 'All serial numbers already recorded as outbound in PSMI',
      };
    }
  }

  // 4. Pending Serial Conversion: Look for PENDING_SERIAL placeholders in Lagos HQ
  // Group needed serials by SKU
  const skuCounts = new Map<string, string[]>();
  for (const item of serializedItems) {
    const arr = skuCounts.get(item.sku) || [];
    arr.push(item.serial_number!);
    skuCounts.set(item.sku, arr);
  }

  let allPlaceholdersFound = true;
  const serialConversions: Array<{ placeholderSn: string; realSn: string }> = [];

  for (const [sku, neededSns] of skuCounts.entries()) {
    const { data: placeholders } = await admin
      .from('inventory_units')
      .select('serial_number')
      .eq('location_id', mainWh.id)
      .eq('status', 'PENDING_SERIAL')
      .ilike('sku', sku)
      .limit(neededSns.length);

    if (!placeholders || placeholders.length < neededSns.length) {
      allPlaceholdersFound = false;
      break;
    }

    placeholders.forEach((ph, idx) => {
      serialConversions.push({
        placeholderSn: ph.serial_number,
        realSn: neededSns[idx],
      });
    });
  }

  // If no matching placeholders exist, stage in NEEDS_REVIEW (Option B)
  if (!allPlaceholdersFound && serials.length > 0) {
    await admin
      .from('shs_transfers')
      .update({ psmi_sync_status: 'NEEDS_REVIEW' })
      .eq('allot_no', allotNo);

    return {
      allotNo,
      destinationBranch: order.to_branch || toBranchLoc.name,
      status: 'NEEDS_REVIEW',
      serializedCount: serials.length,
      partsCount: partsItems.length,
      message: 'Pending serial placeholders in Lagos HQ are insufficient. Ready for staged approval.',
    };
  }

  // 5. Convert placeholders to real serial numbers atomically
  for (const conv of serialConversions) {
    await admin
      .from('inventory_units')
      .update({
        serial_number: conv.realSn,
        status: 'IN_WAREHOUSE',
      })
      .eq('serial_number', conv.placeholderSn);
  }

  // 6. Execute PSMI Outbound from Lagos HQ to Destination Branch
  const defaultUserId = userId || '00000000-0000-0000-0000-000000000000';
  
  // Reserve units for outbound
  if (serials.length > 0) {
    await admin
      .from('inventory_units')
      .update({ status: 'RESERVED' })
      .in('serial_number', serials);
  }

  const { data: txn, error: txnError } = await createOutboundTransaction({
    route: 'TB',
    from_location_id: mainWh.id,
    to_location_id: toBranchLoc.id,
    serial_numbers: serials,
    user_id: defaultUserId,
    notes: `SHS Auto-Outbound via Allotment #${allotNo}`,
  });

  if (txnError || !txn) {
    return {
      allotNo,
      destinationBranch: toBranchLoc.name,
      status: 'NEEDS_REVIEW',
      serializedCount: serials.length,
      partsCount: partsItems.length,
      message: `Failed to create PSMI Outbound: ${txnError}`,
    };
  }

  // Mark allotment as SYNCED
  await admin
    .from('shs_transfers')
    .update({
      psmi_sync_status: 'SYNCED',
      psmi_transaction_id: txn.id,
    })
    .eq('allot_no', allotNo);

  revalidatePath('/shs');
  revalidatePath('/outbound');
  revalidatePath('/inventory');

  return {
    allotNo,
    destinationBranch: toBranchLoc.name,
    status: 'SYNCED',
    serializedCount: serials.length,
    partsCount: partsItems.length,
    message: `Successfully reconciled and dispatched to ${toBranchLoc.name}`,
  };
}

// ── Internal atomic processor for 1 HQ Allotment -> PSMI /outbound ──
async function processSingleHqAllotmentToPsmi(params: {
  admin: ReturnType<typeof createAdminClient>;
  allotNo: string;
  actorUserId: string;
  autoInboundMissingParts: boolean;
  locations: Array<{ id: string; name: string; type: string }>;
  skipRevalidate?: boolean;
}): Promise<ApproveAllotmentResult> {
  const { admin, allotNo, actorUserId, autoInboundMissingParts, locations, skipRevalidate } = params;

  const { data: dbOrder } = await admin
    .from('shs_transfers')
    .select('*')
    .eq('allot_no', allotNo)
    .maybeSingle();

  let toBranchName: string | null = dbOrder?.to_branch || null;
  let receiverName: string | null = dbOrder?.receiver || null;
  let allotTime: string | null = dbOrder?.allot_time || null;

  if (!toBranchName || !receiverName) {
    try {
      const postCutoffPath = path.join(process.cwd(), 'src/lib/shs/post_cutoff_orders.json');
      if (fs.existsSync(postCutoffPath)) {
        const postOrders = JSON.parse(fs.readFileSync(postCutoffPath, 'utf-8'));
        const matched = postOrders.find((o: any) => o.allot_no === allotNo);
        if (matched) {
          if (!toBranchName && matched.to_branch) toBranchName = matched.to_branch;
          if (!receiverName && matched.receiver) receiverName = matched.receiver;
          if (!allotTime && matched.allot_time) allotTime = matched.allot_time;
        }
      }
    } catch {
      // ignore
    }
  }

  const cached = getCachedAllotmentItems(allotNo);
  if (!receiverName && cached.receiver) {
    receiverName = cached.receiver;
  }

  if (!dbOrder && !toBranchName && !receiverName) {
    return { success: false, status: 'ERROR', message: `Allotment order ${allotNo} not found` };
  }

  // Deduplication check 1: Already linked in `transactions.notes`
  const { data: existingNoteTxn } = await admin
    .from('transactions')
    .select('id')
    .eq('type', 'OUTBOUND')
    .ilike('notes', `%${allotNo}%`)
    .limit(1);

  if (existingNoteTxn && existingNoteTxn.length > 0) {
    await admin
      .from('shs_transfers')
      .update({
        psmi_sync_status: 'SYNCED',
        psmi_transaction_id: existingNoteTxn[0].id,
      })
      .eq('allot_no', allotNo);
    return {
      success: true,
      status: 'ALREADY_DISPATCHED',
      message: `Allotment #${allotNo} was already synced to PSMI Outbound.`,
    };
  }

  const { data: items } = await admin
    .from('shs_transfer_items')
    .select('*')
    .eq('allot_no', allotNo);

  let serializedItems = (items || [])
    .filter((i) => i.is_serialized && Boolean(i.serial_number))
    .map((i) => ({ sku: i.sku.trim(), serial_number: i.serial_number!.trim() }));

  let partsItems = (items || [])
    .filter((i) => !i.is_serialized && (i.quantity || 0) > 0)
    .map((i) => ({ sku: i.sku.trim(), quantity: i.quantity || 0 }));

  if (serializedItems.length === 0 && cached.serializedItems.length > 0) {
    serializedItems = cached.serializedItems;
  }
  if (partsItems.length === 0 && cached.partsItems.length > 0) {
    partsItems = cached.partsItems;
  }

  // Deduplicate serials within the allotment
  const seenSn = new Set<string>();
  const uniqueSerialized = serializedItems.filter((it) => {
    const k = it.serial_number.toUpperCase();
    if (seenSn.has(k)) return false;
    seenSn.add(k);
    return true;
  });
  const serials = uniqueSerialized.map((i) => i.serial_number);

  // Aggregate non-serialized parts by SKU
  const partsBySku = new Map<string, number>();
  for (const pt of partsItems) {
    if (!pt.sku || pt.quantity <= 0) continue;
    partsBySku.set(pt.sku, (partsBySku.get(pt.sku) || 0) + pt.quantity);
  }

  if (serials.length === 0 && partsBySku.size === 0) {
    return {
      success: false,
      status: 'SKIPPED',
      message: `Allotment #${allotNo} has no serialized units or parts to dispatch.`,
    };
  }

  // Enforce New SHS / AC180 / Accessories eligibility rule (exclude legacy-only P-100/P-200/E-60 transfers)
  const allOrderSkus = [
    ...uniqueSerialized.map((i) => i.sku),
    ...Array.from(partsBySku.keys()),
  ];
  if (!isEligibleHqOutboundTransfer(allOrderSkus)) {
    await admin
      .from('shs_transfers')
      .update({ psmi_sync_status: 'SKIPPED' })
      .eq('allot_no', allotNo);
    return {
      success: true,
      status: 'SKIPPED',
      message: `Allotment #${allotNo} contains only legacy SHS units (excluded from PSMI Outbound) — marked SKIPPED.`,
    };
  }

  // Deduplication check 2: Were these serials already dispatched manually via TB Outbound?
  const alreadyDispatchedSnSet = new Set<string>();
  if (serials.length > 0) {
    for (let i = 0; i < serials.length; i += 200) {
      const chunk = serials.slice(i, i + 200);
      const { data: dispatchedItems } = await admin
        .from('transaction_items')
        .select('serial_number, transactions!inner(type)')
        .in('serial_number', chunk)
        .eq('transactions.type', 'OUTBOUND');
      for (const d of dispatchedItems || []) {
        if (d.serial_number) alreadyDispatchedSnSet.add(d.serial_number.trim().toUpperCase());
      }
    }

    if (alreadyDispatchedSnSet.size === serials.length && partsBySku.size === 0) {
      await admin
        .from('shs_transfers')
        .update({ psmi_sync_status: 'ALREADY_DISPATCHED' })
        .eq('allot_no', allotNo);
      return {
        success: true,
        status: 'ALREADY_DISPATCHED',
        message: `All ${serials.length} serial(s) in #${allotNo} were already dispatched in PSMI Outbound — marked ALREADY_DISPATCHED.`,
      };
    }
  }

  const remainingSerialized = uniqueSerialized.filter(
    (it) => !alreadyDispatchedSnSet.has(it.serial_number.toUpperCase())
  );
  const remainingSerials = remainingSerialized.map((it) => it.serial_number);

  const mainWh = findMainWarehouse(locations);
  const { location: toBranchLoc, resolvedBranchName } = await resolveBranchLocation(
    admin,
    locations,
    toBranchName,
    receiverName,
    allotTime
  );

  if (!mainWh || !toBranchLoc) {
    return {
      success: false,
      status: 'ERROR',
      message: `Could not resolve Main Warehouse or Branch "${resolvedBranchName || toBranchName || 'Unmapped'}" location in PSMI.`,
    };
  }

  // Ensure all SKUs exist in products table and map to canonical product SKU casing
  const canonicalSkuMap = await ensureProductsRegistered(admin, remainingSerialized, partsItems);
  const canonicalPartsBySku = new Map<string, number>();
  for (const [rawSku, qty] of partsBySku.entries()) {
    const canonicalSku = canonicalSkuMap.get(rawSku.trim().toLowerCase()) || rawSku.trim();
    canonicalPartsBySku.set(canonicalSku, (canonicalPartsBySku.get(canonicalSku) || 0) + qty);
  }

  // Check Main Warehouse stock for non-serialized parts before mutating anything
  const shortages: PartShortage[] = [];
  const partSerialsBySku = new Map<string, string[]>();

  for (const [sku, qty] of canonicalPartsBySku.entries()) {
    const fifoRes = await fetchAvailablePartSerials(admin, mainWh.id, sku, qty);

    if (fifoRes.error) {
      return { success: false, status: 'ERROR', message: `Failed checking ${sku} stock: ${fifoRes.error}` };
    }

    if (fifoRes.serialNumbers.length < qty) {
      shortages.push({
        sku,
        requestedQty: qty,
        availableQty: fifoRes.serialNumbers.length,
        shortfall: qty - fifoRes.serialNumbers.length,
      });
    } else {
      partSerialsBySku.set(sku, fifoRes.serialNumbers);
    }
  }

  if (shortages.length > 0 && !autoInboundMissingParts) {
    const summaryText = shortages
      .map((s) => `${s.sku} (need ${s.requestedQty}, have ${s.availableQty}, short ${s.shortfall})`)
      .join('; ');
    return {
      success: false,
      needsInboundConfirmation: true,
      shortages,
      message: `Insufficient Main Warehouse stock for parts: ${summaryText}. Confirm auto-inbound to proceed.`,
    };
  }

  // Auto-inbound missing parts if confirmed by Admin
  if (shortages.length > 0 && autoInboundMissingParts) {
    for (const s of shortages) {
      const inboundRes = await createInboundByQuantity({
        location_id: mainWh.id,
        sku: s.sku,
        quantity: s.shortfall,
        user_id: actorUserId,
        notes: `SHS Auto-Inbound for Allotment #${allotNo}`,
      });
      if (inboundRes.error) {
        return {
          success: false,
          status: 'ERROR',
          message: `Auto-inbound failed for ${s.sku}: ${inboundRes.error}`,
        };
      }

      const refreshed = await fetchAvailablePartSerials(admin, mainWh.id, s.sku, s.requestedQty);
      if (refreshed.error || refreshed.serialNumbers.length < s.requestedQty) {
        return {
          success: false,
          status: 'ERROR',
          message: `Could not allocate ${s.requestedQty} units of ${s.sku} after auto-inbound.`,
        };
      }
      partSerialsBySku.set(s.sku, refreshed.serialNumbers);
    }
  }

  // Step A: Reconcile serialized units safely without overwriting SOLD / IN_BRANCH live statuses!
  // 1. Check which serials already exist in `inventory_units`
  const existingUnitsMap = new Map<string, { status: string; location_id: string | null }>();
  for (let i = 0; i < remainingSerials.length; i += 200) {
    const chunk = remainingSerials.slice(i, i + 200);
    const { data: exUnits } = await admin
      .from('inventory_units')
      .select('serial_number, status, location_id')
      .in('serial_number', chunk);
    for (const u of exUnits || []) {
      existingUnitsMap.set(u.serial_number.trim().toUpperCase(), {
        status: u.status,
        location_id: u.location_id,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const missingBySku = new Map<string, string[]>();
  const existingWarehouseToMove: string[] = [];

  for (const it of remainingSerialized) {
    const ex = existingUnitsMap.get(it.serial_number.toUpperCase());
    if (!ex) {
      const canonicalSku = canonicalSkuMap.get(it.sku.trim().toLowerCase()) || it.sku.trim();
      const arr = missingBySku.get(canonicalSku) || [];
      arr.push(it.serial_number);
      missingBySku.set(canonicalSku, arr);
    } else if (ex.status === 'IN_WAREHOUSE' || ex.status === 'RESERVED') {
      existingWarehouseToMove.push(it.serial_number);
    }
    // Note: units already SOLD, IN_BRANCH, DAMAGED_REPAIR, or REPOSSESSED keep their live status intact!
  }

  // 2. For missing serials, convert matching PENDING_SERIAL placeholders in Main Warehouse FIRST
  const unitsToInsert: Array<{
    serial_number: string;
    sku: string;
    location_id: string;
    status: 'IN_BRANCH';
    upload_date: string;
    updated_at: string;
  }> = [];

  for (const [sku, missingSns] of missingBySku.entries()) {
    const { data: placeholders } = await admin
      .from('inventory_units')
      .select('serial_number')
      .eq('location_id', mainWh.id)
      .eq('status', 'PENDING_SERIAL')
      .ilike('sku', sku)
      .limit(missingSns.length);

    const convertCount = Math.min(placeholders?.length || 0, missingSns.length);
    for (let idx = 0; idx < convertCount; idx++) {
      await admin
        .from('inventory_units')
        .update({
          serial_number: missingSns[idx],
          status: 'IN_BRANCH',
          location_id: toBranchLoc.id,
          updated_at: nowIso,
        })
        .eq('serial_number', placeholders![idx].serial_number);
    }

    for (let idx = convertCount; idx < missingSns.length; idx++) {
      unitsToInsert.push({
        serial_number: missingSns[idx],
        sku,
        location_id: toBranchLoc.id,
        status: 'IN_BRANCH',
        upload_date: nowIso,
        updated_at: nowIso,
      });
    }
  }

  if (existingWarehouseToMove.length > 0) {
    for (let i = 0; i < existingWarehouseToMove.length; i += 200) {
      await admin
        .from('inventory_units')
        .update({ status: 'IN_BRANCH', location_id: toBranchLoc.id, updated_at: nowIso })
        .in('serial_number', existingWarehouseToMove.slice(i, i + 200));
    }
  }

  if (unitsToInsert.length > 0) {
    for (let i = 0; i < unitsToInsert.length; i += 200) {
      await admin
        .from('inventory_units')
        .upsert(unitsToInsert.slice(i, i + 200), { onConflict: 'serial_number', ignoreDuplicates: true });
    }
  }

  // Move allocated non-serialized part serials to destination branch
  const allPartSerials = Array.from(partSerialsBySku.values()).flat();
  if (allPartSerials.length > 0) {
    for (let i = 0; i < allPartSerials.length; i += 200) {
      await admin
        .from('inventory_units')
        .update({ status: 'IN_BRANCH', location_id: toBranchLoc.id, updated_at: nowIso })
        .in('serial_number', allPartSerials.slice(i, i + 200));
    }
  }

  // Step B: Create the official PSMI OUTBOUND transaction stamped with original CRM allot_time
  const allOutboundSerials = [...remainingSerials, ...allPartSerials];
  if (allOutboundSerials.length === 0) {
    await admin
      .from('shs_transfers')
      .update({ psmi_sync_status: 'ALREADY_DISPATCHED' })
      .eq('allot_no', allotNo);
    return {
      success: true,
      status: 'ALREADY_DISPATCHED',
      message: `All items in #${allotNo} were already dispatched in PSMI Outbound.`,
    };
  }

  const parsedAllotDate = allotTime ? new Date(allotTime) : null;
  const createdAtIso =
    parsedAllotDate && !Number.isNaN(parsedAllotDate.getTime())
      ? parsedAllotDate.toISOString()
      : nowIso;

  const { data: txn, error: txnErr } = await admin
    .from('transactions')
    .insert({
      type: 'OUTBOUND',
      route: 'TB',
      from_location_id: mainWh.id,
      to_location_id: toBranchLoc.id,
      user_id: actorUserId,
      notes: `SHS Approved Outbound via Allotment #${allotNo}`,
      verified: true,
      created_at: createdAtIso,
    })
    .select('id')
    .single();

  if (txnErr || !txn) {
    return {
      success: false,
      status: 'ERROR',
      message: `Failed creating PSMI Outbound for #${allotNo}: ${txnErr?.message || 'Unknown error'}`,
    };
  }

  const itemRows = allOutboundSerials.map((sn) => ({
    transaction_id: txn.id,
    serial_number: sn,
    sale_price: null,
  }));
  for (let i = 0; i < itemRows.length; i += 400) {
    const { error: itemErr } = await admin
      .from('transaction_items')
      .insert(itemRows.slice(i, i + 400));
    if (itemErr) {
      console.error(`[reconciliation-bridge] transaction_items insert error (${allotNo}):`, itemErr.message);
    }
  }

  await admin
    .from('shs_transfers')
    .update({
      psmi_sync_status: 'SYNCED',
      psmi_transaction_id: txn.id,
    })
    .eq('allot_no', allotNo);

  if (!skipRevalidate) {
    await invalidateShsCloudSnapshots(['hq_outbounds_log_v3']);
    revalidatePath('/shs');
    revalidatePath('/shs/outbounds');
    revalidatePath('/outbound');
    revalidatePath('/inbound');
    revalidatePath('/inventory');
  }

  const dedupNote =
    alreadyDispatchedSnSet.size > 0
      ? ` (${alreadyDispatchedSnSet.size} duplicate serials skipped)`
      : '';
  return {
    success: true,
    status: 'SYNCED',
    message: `Recorded outbound #${allotNo}: ${remainingSerials.length} unit(s) and ${allPartSerials.length} part(s) from ${mainWh.name} → ${toBranchLoc.name}${dedupNote}`,
  };
}

// ── 1-Click Approve Unmatched Allotment (Admin-only) ─────────
export async function approveUnmatchedAllotmentAction(
  allotNo: string,
  options?: string | { userId?: string; autoInboundMissingParts?: boolean }
): Promise<ApproveAllotmentResult> {
  const autoInboundMissingParts =
    typeof options === 'object' ? Boolean(options?.autoInboundMissingParts) : false;

  try {
    const auth = await requireAccess({
      roles: ['ADMIN'],
      actionName: 'approveUnmatchedAllotmentAction',
      resourceTable: 'shs_transfers',
      resourceId: allotNo,
      logSuccess: true,
    });
    if (!auth.ok) {
      return { success: false, status: 'ERROR', message: auth.error };
    }

    const admin = createAdminClient();
    await recordIncomingCentralWarehousePassthroughs(admin);
    const { data: locations } = await admin.from('locations').select('id, name, type');

    return await processHqAllotmentToPsmi({
      admin,
      allotNo,
      actorUserId: auth.user.userId,
      autoInboundMissingParts,
      locations: locations || [],
      isAutoSync: false,
      enforcePassthroughGuard: true,
    });
  } catch (err: any) {
    return { success: false, status: 'ERROR', message: err.message || 'Approval execution failed' };
  }
}

// ── Bulk Catch-Up Pre-Flight Preview (Admin-only) ────────────
export async function previewBulkOutboundsAction(
  allotNos: string[]
): Promise<BulkOutboundsPreviewResult> {
  const empty: BulkOutboundsPreviewResult = {
    ok: false,
    totalSelected: 0,
    readyCount: 0,
    alreadyDispatchedCount: 0,
    unresolvableCount: 0,
    totalUnits: 0,
    totalParts: 0,
    pendingSerialsToConvert: 0,
    alreadyDispatchedAllots: [],
    unresolvableAllots: [],
    partShortages: [],
  };

  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'previewBulkOutbounds',
    resourceTable: 'shs_transfers',
  });
  if (!auth.ok) return { ...empty, error: auth.error };

  const cleanNos = Array.from(new Set(allotNos.map((a) => String(a || '').trim()).filter(Boolean)));
  if (cleanNos.length === 0) return { ...empty, ok: true };

  const admin = createAdminClient();
  const [{ data: locations }, { data: orders }, { data: existingTxns }] = await Promise.all([
    admin.from('locations').select('id, name, type'),
    admin.from('shs_transfers').select('*').in('allot_no', cleanNos),
    admin.from('transactions').select('notes').eq('type', 'OUTBOUND'),
  ]);

  const locList = locations || [];
  const mainWh = findMainWarehouse(locList);
  const txnNotes = (existingTxns || []).map((t: any) => String(t.notes || ''));

  // Fetch all transfer items in chunks
  const itemsByAllot = new Map<string, any[]>();
  for (let i = 0; i < cleanNos.length; i += 35) {
    const chunk = cleanNos.slice(i, i + 35);
    const { data: items } = await admin
      .from('shs_transfer_items')
      .select('allot_no, is_serialized, serial_number, sku, quantity')
      .in('allot_no', chunk);
    for (const it of items || []) {
      const arr = itemsByAllot.get(it.allot_no) || [];
      arr.push(it);
      itemsByAllot.set(it.allot_no, arr);
    }
  }

  // Collect all serials across selected orders to batch-check existing OUTBOUND transaction_items
  const allSns = new Set<string>();
  for (const list of itemsByAllot.values()) {
    for (const it of list) {
      if (it.is_serialized && it.serial_number) allSns.add(it.serial_number.trim());
    }
  }
  const dispatchedSnSet = new Set<string>();
  const allSnArr = Array.from(allSns);
  for (let i = 0; i < allSnArr.length; i += 250) {
    const { data: dItems } = await admin
      .from('transaction_items')
      .select('serial_number, transactions!inner(type)')
      .in('serial_number', allSnArr.slice(i, i + 250))
      .eq('transactions.type', 'OUTBOUND');
    for (const d of dItems || []) {
      if (d.serial_number) dispatchedSnSet.add(d.serial_number.trim().toUpperCase());
    }
  }

  // Check existing inventory_units to estimate PENDING_SERIAL conversions
  const existingInvSnSet = new Set<string>();
  for (let i = 0; i < allSnArr.length; i += 250) {
    const { data: inv } = await admin
      .from('inventory_units')
      .select('serial_number')
      .in('serial_number', allSnArr.slice(i, i + 250));
    for (const u of inv || []) {
      if (u.serial_number) existingInvSnSet.add(u.serial_number.trim().toUpperCase());
    }
  }

  const orderMap = new Map<string, any>((orders || []).map((o) => [o.allot_no, o]));
  const totalPartsNeededBySku = new Map<string, number>();
  const missingUnitsBySku = new Map<string, number>();

  let readyCount = 0;
  let totalUnits = 0;
  let totalParts = 0;
  const alreadyDispatchedAllots: string[] = [];
  const unresolvableAllots: Array<{ allotNo: string; reason: string }> = [];

  for (const allotNo of cleanNos) {
    const o = orderMap.get(allotNo);
    if (!o) {
      unresolvableAllots.push({ allotNo, reason: 'Allotment record not found' });
      continue;
    }

    const syncStatus = String(o.psmi_sync_status || '').toUpperCase();
    if (
      syncStatus === 'SYNCED' ||
      syncStatus === 'ALREADY_DISPATCHED' ||
      txnNotes.some((n) => n.includes(allotNo))
    ) {
      alreadyDispatchedAllots.push(allotNo);
      continue;
    }

    const list = itemsByAllot.get(allotNo) || [];
    const serItems = list.filter((i) => i.is_serialized && Boolean(i.serial_number));
    const partItems = list.filter((i) => !i.is_serialized && (i.quantity || 0) > 0);
    if (serItems.length === 0 && partItems.length === 0) {
      unresolvableAllots.push({ allotNo, reason: '0 units and 0 accessories' });
      continue;
    }

    const allPreviewSkus = [
      ...serItems.map((i) => i.sku),
      ...partItems.map((i) => i.sku),
    ];
    if (!isEligibleHqOutboundTransfer(allPreviewSkus)) {
      unresolvableAllots.push({
        allotNo,
        reason: 'Legacy-only SHS transfer (excluded from PSMI Outbound)',
      });
      continue;
    }

    const remainingSer = serItems.filter(
      (i) => !dispatchedSnSet.has(String(i.serial_number).trim().toUpperCase())
    );
    if (remainingSer.length === 0 && partItems.length === 0) {
      alreadyDispatchedAllots.push(allotNo);
      continue;
    }

    const { location: toLoc } = await resolveBranchLocation(
      admin,
      locList,
      o.to_branch,
      o.receiver,
      o.allot_time
    );
    if (!mainWh || !toLoc) {
      unresolvableAllots.push({
        allotNo,
        reason: `Unmapped branch "${o.to_branch || o.receiver || 'Unknown'}"`,
      });
      continue;
    }

    readyCount += 1;
    totalUnits += remainingSer.length;
    for (const s of remainingSer) {
      const snKey = String(s.serial_number).trim().toUpperCase();
      if (!existingInvSnSet.has(snKey)) {
        const sku = String(s.sku || '').trim();
        if (sku) missingUnitsBySku.set(sku, (missingUnitsBySku.get(sku) || 0) + 1);
      }
    }
    for (const p of partItems) {
      const qty = Number(p.quantity || 0);
      totalParts += qty;
      const sku = String(p.sku || '').trim();
      if (sku && qty > 0) {
        totalPartsNeededBySku.set(sku, (totalPartsNeededBySku.get(sku) || 0) + qty);
      }
    }
  }

  // Estimate PENDING_SERIAL conversions & part shortfalls against Main Warehouse
  let pendingSerialsToConvert = 0;
  if (mainWh) {
    for (const [sku, needed] of missingUnitsBySku.entries()) {
      const { count } = await admin
        .from('inventory_units')
        .select('*', { count: 'exact', head: true })
        .eq('location_id', mainWh.id)
        .eq('status', 'PENDING_SERIAL')
        .ilike('sku', sku);
      pendingSerialsToConvert += Math.min(needed, count || 0);
    }
  }

  const partShortages: PartShortage[] = [];
  if (mainWh) {
    for (const [sku, requestedQty] of totalPartsNeededBySku.entries()) {
      const { count } = await admin
        .from('inventory_units')
        .select('*', { count: 'exact', head: true })
        .eq('location_id', mainWh.id)
        .eq('status', 'IN_WAREHOUSE')
        .ilike('sku', sku);
      const availableQty = count || 0;
      if (availableQty < requestedQty) {
        partShortages.push({
          sku,
          requestedQty,
          availableQty,
          shortfall: requestedQty - availableQty,
        });
      }
    }
  }
  partShortages.sort((a, b) => b.shortfall - a.shortfall);

  return {
    ok: true,
    totalSelected: cleanNos.length,
    readyCount,
    alreadyDispatchedCount: alreadyDispatchedAllots.length,
    unresolvableCount: unresolvableAllots.length,
    totalUnits,
    totalParts,
    pendingSerialsToConvert,
    alreadyDispatchedAllots,
    unresolvableAllots,
    partShortages,
  };
}

// ── Bulk Approve Wave (Admin-only — called in batches of ~8-10 from UI) ──
export async function bulkApproveOutboundsAction(input: {
  allotNos: string[];
  autoInboundMissingParts: boolean;
  isFinalWave?: boolean;
}): Promise<BulkApproveBatchResult> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'bulkApproveOutbounds',
    resourceTable: 'shs_transfers',
    logSuccess: true,
  });
  if (!auth.ok) {
    return { ok: false, error: auth.error, synced: 0, alreadyDispatched: 0, failed: 0, failures: [] };
  }

  const admin = createAdminClient();
  await recordIncomingCentralWarehousePassthroughs(admin);
  const { data: locations } = await admin.from('locations').select('id, name, type');
  const locList = locations || [];

  let synced = 0;
  let alreadyDispatched = 0;
  let failed = 0;
  const failures: Array<{ allotNo: string; message: string }> = [];

  for (const allotNo of input.allotNos) {
    try {
      const res = await processHqAllotmentToPsmi({
        admin,
        allotNo,
        actorUserId: auth.user.userId,
        autoInboundMissingParts: input.autoInboundMissingParts,
        locations: locList,
        isAutoSync: false,
        skipRevalidate: true,
        enforcePassthroughGuard: true,
      });
      if (res.success && (res.status === 'ALREADY_DISPATCHED' || res.status === 'PASSTHROUGH_SKIPPED')) {
        alreadyDispatched += 1;
      } else if (res.success) {
        synced += 1;
      } else {
        failed += 1;
        failures.push({ allotNo, message: res.message });
      }
    } catch (err: any) {
      failed += 1;
      failures.push({ allotNo, message: err?.message || 'Unexpected error' });
    }
  }

  if (input.isFinalWave !== false) {
    await invalidateShsCloudSnapshots(['hq_outbounds_log_v3']);
    revalidatePath('/shs');
    revalidatePath('/shs/outbounds');
    revalidatePath('/outbound');
    revalidatePath('/inbound');
    revalidatePath('/inventory');
  }

  return { ok: true, synced, alreadyDispatched, failed, failures };
}

// ── CRM Pass-Through Pool Overview & Admin Adjustment ────────
export async function getPassthroughPoolOverviewAction(): Promise<{
  ok: boolean;
  tableReady: boolean;
  balances: PassthroughPoolBalanceRow[];
  recentEntries: PassthroughLedgerEntry[];
  error?: string;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getPassthroughPoolOverview',
    resourceTable: 'crm_hq_passthrough_ledger',
  });
  if (!auth.ok) {
    return { ok: false, tableReady: false, balances: [], recentEntries: [], error: auth.error };
  }

  const admin = createAdminClient();
  const snap = await getPassthroughPoolSnapshot(admin);
  return {
    ok: true,
    tableReady: snap.tableReady,
    balances: snap.balances,
    recentEntries: snap.recentEntries,
  };
}

export async function adjustPassthroughPoolAction(input: {
  sku: string;
  quantity: number;
  reason?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'adjustPassthroughPool',
    resourceTable: 'crm_hq_passthrough_ledger',
    resourceId: input.sku,
    logSuccess: true,
  });
  if (!auth.ok) return { ok: false, error: auth.error };

  const cleanSku = canonicalizeSku(input.sku);
  const qty = Math.floor(Number(input.quantity) || 0);
  if (!cleanSku || qty <= 0) {
    return { ok: false, error: 'Valid SKU and positive quantity are required.' };
  }

  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const adjustRef = `ADMIN-ADJ-${Date.now()}`;
  const { error } = await admin.from('crm_hq_passthrough_ledger').insert({
    allot_no: adjustRef,
    sku: cleanSku,
    direction: 'ADJUST',
    quantity: qty,
    allot_time: nowIso,
    source_branch: 'Central Warehouse',
    target_branch: 'Main Warehouse (Physical Inbound)',
    notes: input.reason?.trim() || 'Cleared by Admin (physically shelved into Main Warehouse)',
  });

  if (error) {
    return { ok: false, error: error.message };
  }

  revalidatePath('/shs/outbounds');
  return { ok: true };
}

