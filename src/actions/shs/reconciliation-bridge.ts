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

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createOutboundTransaction, getFifoSerialsForQuantity } from '@/actions/outbound';
import { createInboundTransaction, createInboundByQuantity } from '@/actions/inbound';
import { resolvePsmiLocationName } from '@/lib/shs/branch-aliases';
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
  needsInboundConfirmation?: boolean;
  shortages?: PartShortage[];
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
  let resolvedName = resolvePsmiLocationName(rawBranch, allotTime);

  if (!resolvedName && receiverName) {
    const cleanReceiver = receiverName.trim();
    const { data: rosterMatches } = await admin
      .from('shs_staff_roster')
      .select('branch, staff_name')
      .ilike('staff_name', cleanReceiver)
      .limit(1);

    const rosterBranch = rosterMatches?.[0]?.branch;
    if (rosterBranch) {
      resolvedName = resolvePsmiLocationName(rosterBranch, allotTime);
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
): Promise<void> {
  const skuKindMap = new Map<string, boolean>();
  for (const item of partsItems) {
    const sku = item.sku.trim();
    if (sku && !skuKindMap.has(sku)) skuKindMap.set(sku, false);
  }
  for (const item of serializedItems) {
    const sku = item.sku.trim();
    if (sku) skuKindMap.set(sku, true);
  }

  const allSkus = Array.from(skuKindMap.keys());
  if (allSkus.length === 0) return;

  const { data: existing } = await admin
    .from('products')
    .select('sku')
    .in('sku', allSkus);

  const existingSet = new Set((existing || []).map((p) => p.sku));
  const missingRows = allSkus
    .filter((sku) => !existingSet.has(sku))
    .map((sku) => ({
      sku,
      model_name: sku,
      is_serialized: skuKindMap.get(sku) ?? true,
    }));

  if (missingRows.length > 0) {
    await admin.from('products').insert(missingRows);
  }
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

// ── Reconcile Single Post-Cutoff Allotment ────────────────────
export async function reconcilePostCutoffAllotment(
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

// ── 1-Click Approve Unmatched Allotment (Inbound to Main Warehouse + Outbound to Branch)
// Restricted strictly to ADMIN users.
export async function approveUnmatchedAllotmentAction(
  allotNo: string,
  options?: string | { userId?: string; autoInboundMissingParts?: boolean }
): Promise<ApproveAllotmentResult> {
  const userId = typeof options === 'string' ? options : options?.userId;
  const autoInboundMissingParts =
    typeof options === 'object' ? Boolean(options?.autoInboundMissingParts) : false;

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const admin = createAdminClient();

    if (!user) {
      return { success: false, message: 'Unauthorized: You must be signed in as an Admin.' };
    }

    const { data: profile } = await admin
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();

    if (!profile || profile.role !== 'ADMIN') {
      return {
        success: false,
        message: 'Permission denied: Only Admins can automatically process outbound shipments.',
      };
    }

    const { data: dbOrder } = await admin
      .from('shs_transfers')
      .select('*')
      .eq('allot_no', allotNo)
      .maybeSingle();

    // Fallback to post_cutoff_orders.json + cache if not in shs_transfers table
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
      return { success: false, message: `Allotment order ${allotNo} not found` };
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

    const serials = serializedItems.map((i) => i.serial_number.trim());

    // Aggregate non-serialized parts by SKU
    const partsBySku = new Map<string, number>();
    for (const pt of partsItems) {
      if (!pt.sku || pt.quantity <= 0) continue;
      partsBySku.set(pt.sku, (partsBySku.get(pt.sku) || 0) + pt.quantity);
    }

    if (serials.length === 0 && partsBySku.size === 0) {
      return {
        success: false,
        message: `Allotment #${allotNo} has no serialized units or parts to dispatch.`,
      };
    }

    const { data: locations } = await admin.from('locations').select('id, name, type');
    const locList = locations || [];
    const mainWh = findMainWarehouse(locList);
    const { location: toBranchLoc, resolvedBranchName } = await resolveBranchLocation(
      admin,
      locList,
      toBranchName,
      receiverName,
      allotTime
    );

    if (!mainWh || !toBranchLoc) {
      return {
        success: false,
        message: `Could not resolve Main Warehouse or Branch "${resolvedBranchName || toBranchName || 'Unmapped'}" location in PSMI.`,
      };
    }

    const defaultUserId = user.id || userId || '00000000-0000-0000-0000-000000000000';

    // Ensure all SKUs (including unregistered accessories like P-B300S-UN-GY-BL-010-P0) exist in products
    await ensureProductsRegistered(admin, serializedItems, partsItems);

    // Check Main Warehouse stock for non-serialized parts before mutating anything
    const shortages: PartShortage[] = [];
    const partSerialsBySku = new Map<string, string[]>();

    for (const [sku, qty] of partsBySku.entries()) {
      const fifoRes = await getFifoSerialsForQuantity({
        sku,
        location_id: mainWh.id,
        quantity: qty,
      });

      if (fifoRes.error) {
        return { success: false, message: `Failed checking ${sku} stock: ${fifoRes.error}` };
      }

      if (fifoRes.serial_numbers.length < qty) {
        shortages.push({
          sku,
          requestedQty: qty,
          availableQty: fifoRes.serial_numbers.length,
          shortfall: qty - fifoRes.serial_numbers.length,
        });
      } else {
        partSerialsBySku.set(sku, fifoRes.serial_numbers);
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

    // If user confirmed auto-inbound for short parts, inbound the shortfall into Main Warehouse
    if (shortages.length > 0 && autoInboundMissingParts) {
      for (const s of shortages) {
        const inboundRes = await createInboundByQuantity({
          location_id: mainWh.id,
          sku: s.sku,
          quantity: s.shortfall,
          user_id: defaultUserId,
          notes: `SHS Auto-Inbound for Allotment #${allotNo}`,
        });
        if (inboundRes.error) {
          return {
            success: false,
            message: `Auto-inbound failed for ${s.sku}: ${inboundRes.error}`,
          };
        }

        const refreshed = await getFifoSerialsForQuantity({
          sku: s.sku,
          location_id: mainWh.id,
          quantity: s.requestedQty,
        });
        if (refreshed.error || refreshed.serial_numbers.length < s.requestedQty) {
          return {
            success: false,
            message: `Could not allocate ${s.requestedQty} units of ${s.sku} after auto-inbound.`,
          };
        }
        partSerialsBySku.set(s.sku, refreshed.serial_numbers);
      }
    }

    // Step A: Inbound serialized units into Main Warehouse
    if (serials.length > 0) {
      const bySku = new Map<string, string[]>();
      serializedItems.forEach((it) => {
        const arr = bySku.get(it.sku) || [];
        arr.push(it.serial_number!);
        bySku.set(it.sku, arr);
      });

      for (const [sku, sns] of bySku.entries()) {
        await createInboundTransaction({
          location_id: mainWh.id,
          serial_numbers: sns,
          sku,
          user_id: defaultUserId,
          notes: `SHS Approved Inbound via Allotment #${allotNo}`,
        });
      }
    }

    // Step B: Outbound all serialized units + non-serialized parts to Destination Branch
    const allPartSerials = Array.from(partSerialsBySku.values()).flat();
    const allSerials = [...serials, ...allPartSerials];

    if (allSerials.length > 0) {
      await admin
        .from('inventory_units')
        .update({ status: 'RESERVED' })
        .in('serial_number', allSerials);

      const { data: txn, error } = await createOutboundTransaction({
        route: 'TB',
        from_location_id: mainWh.id,
        to_location_id: toBranchLoc.id,
        serial_numbers: allSerials,
        user_id: defaultUserId,
        notes: `SHS Approved Outbound via Allotment #${allotNo}`,
      });

      if (error) return { success: false, message: `Outbound failed: ${error}` };

      await admin
        .from('shs_transfers')
        .update({
          psmi_sync_status: 'SYNCED',
          psmi_transaction_id: txn?.id || null,
        })
        .eq('allot_no', allotNo);
    }

    revalidatePath('/shs');
    revalidatePath('/shs/outbounds');
    revalidatePath('/outbound');
    revalidatePath('/inbound');
    return {
      success: true,
      message: `Successfully dispatched ${serials.length} unit(s) and ${allPartSerials.length} part(s) from ${mainWh.name} to ${toBranchLoc.name}`,
    };
  } catch (err: any) {
    return { success: false, message: err.message || 'Approval execution failed' };
  }
}

