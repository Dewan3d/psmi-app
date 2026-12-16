// ============================================================
// PSMI System — Automatic Central Warehouse -> Branch Outbound
// Bridge & CRM Pass-Through Guard (THE SOLE PSMI <-> SHS LINK)
// ============================================================
// Processes completed Bluetti CRM transfers in chronological
// order (`allot_time ASC`):
//   1. Credits non-serialized accessories sent INTO Central
//      Warehouse / Lagos HQ into `crm_hq_passthrough_ledger`.
//   2. For outgoing Central Warehouse -> Branch dispatches:
//      - Serialized units: verifies serial provenance (skips any
//        serial previously sent into HQ, previously transferred
//        in CRM, or already dispatched in PSMI Outbound).
//      - Non-serialized accessories: consumes from the CRM
//        Pass-Through Pool FIRST (FIFO), deducting only the net
//        fresh physical quantity from Main Warehouse PSMI.
//      - Creates official PSMI OUTBOUND (route = 'TB') strictly
//        for fresh physical warehouse stock; parks shortages or
//        unmapped branches as `NEEDS_REVIEW` without fabricating
//        phantom stock.
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { createInboundByQuantity } from '@/actions/inbound';
import { resolvePsmiLocationName } from '@/lib/shs/branch-aliases';
import {
  canonicalizeSku,
  isEligibleHqOutboundSku,
  isEligibleHqOutboundTransfer,
} from '@/lib/shs/ground-zero-engine';
import { invalidateShsCloudSnapshots } from '@/lib/shs/live-ledger-engine';
import { revalidatePath } from 'next/cache';

const CUTOFF_DATE = '2026-09-29T00:00:00Z';
const MAIN_WAREHOUSE_NAME = 'Main Warehouse';

export interface PartShortage {
  sku: string;
  requestedQty: number;
  availableQty: number;
  shortfall: number;
}

export interface PassthroughSummaryInfo {
  passthroughSerials: string[];
  alreadyDispatchedSerials: string[];
  passthroughParts: Array<{ sku: string; qty: number }>;
}

export interface ProcessAllotmentResult {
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
  passthrough?: PassthroughSummaryInfo;
}

export interface AutoOutboundBridgeSummary {
  creditsRecorded: number;
  evaluated: number;
  synced: number;
  passthroughSkipped: number;
  alreadyDispatched: number;
  needsReview: number;
  skipped: number;
  passthroughTableReady: boolean;
}

export interface PassthroughPoolBalanceRow {
  sku: string;
  credited: number;
  debited: number;
  balance: number;
  lastMovementAt: string | null;
}

export interface PassthroughLedgerEntry {
  id: number;
  allot_no: string;
  sku: string;
  direction: 'CREDIT' | 'DEBIT' | 'ADJUST';
  quantity: number;
  allot_time: string;
  source_branch: string | null;
  target_branch: string | null;
  notes: string | null;
}

export function isCentralWarehouseOrHqName(raw: string | null | undefined): boolean {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return false;
  return (
    s === 'hq' ||
    s === 'lagos hq' ||
    s === 'central warehouse' ||
    s === 'main warehouse' ||
    s.includes('central warehouse') ||
    s.includes('lagos hq')
  );
}

export function findMainWarehouse<T extends { id: string; name: string; type: string }>(
  locations: T[]
): T | undefined {
  return (
    locations.find((l) => l.name.toLowerCase().trim() === MAIN_WAREHOUSE_NAME.toLowerCase()) ||
    locations.find((l) => l.type === 'WAREHOUSE')
  );
}

export async function resolveBranchLocation<T extends { id: string; name: string; type: string }>(
  admin: ReturnType<typeof createAdminClient>,
  locations: T[],
  rawBranch: string | null | undefined,
  receiverName: string | null | undefined,
  allotTime: string | null | undefined
): Promise<{ location: T | undefined; resolvedBranchName: string | null }> {
  // Never treat Central Warehouse receiver as a branch destination
  if (isCentralWarehouseOrHqName(receiverName) && !String(receiverName || '').toLowerCase().includes('lagos hq')) {
    return { location: undefined, resolvedBranchName: 'Central Warehouse' };
  }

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
  for (const it of serializedItems) {
    const raw = it.sku.trim();
    if (!raw) continue;
    skuKindMap.set(raw.toLowerCase(), { sku: raw, isSerialized: true });
  }
  for (const pt of partsItems) {
    const raw = pt.sku.trim();
    if (!raw) continue;
    if (!skuKindMap.has(raw.toLowerCase())) {
      skuKindMap.set(raw.toLowerCase(), { sku: raw, isSerialized: false });
    }
  }

  const canonicalSkuMap = new Map<string, string>();
  if (skuKindMap.size === 0) return canonicalSkuMap;

  const { data: existing } = await admin.from('products').select('sku');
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

async function fetchAvailableWarehousePartSerials(
  admin: ReturnType<typeof createAdminClient>,
  warehouseLocationId: string,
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
      .eq('location_id', warehouseLocationId)
      .ilike('sku', sku)
      .eq('status', 'IN_WAREHOUSE')
      .order('upload_date', { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) {
      return { serialNumbers: [], error: error.message };
    }
    if (!data || data.length === 0) break;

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

// ── 1. Credit Incoming CRM Transfers INTO Central Warehouse ──
export async function recordIncomingCentralWarehousePassthroughs(
  admin: ReturnType<typeof createAdminClient>,
  specificAllotNos?: string[]
): Promise<{ creditedRows: number; tableReady: boolean }> {
  // Quick probe to verify migration table exists
  const probe = await admin.from('crm_hq_passthrough_ledger').select('id').limit(1);
  if (probe.error && (probe.error.code === '42P01' || probe.error.message?.includes('does not exist'))) {
    return { creditedRows: 0, tableReady: false };
  }

  let q = admin
    .from('shs_transfers')
    .select('allot_no, allot_time, allot_status, sender, receiver, from_branch, to_branch')
    .gte('allot_time', CUTOFF_DATE)
    .ilike('allot_status', 'inbound completed')
    .or('to_branch.eq.HQ,to_branch.ilike.%central warehouse%,to_branch.ilike.%lagos hq%,receiver.ilike.%central warehouse%,receiver.ilike.%lagos hq%')
    .order('allot_time', { ascending: true })
    .limit(500);

  if (specificAllotNos && specificAllotNos.length > 0) {
    q = q.in('allot_no', specificAllotNos);
  }

  const { data: incomingTransfers } = await q;
  const qualifying = (incomingTransfers || []).filter((t) => {
    const senderLower = String(t.sender || '').trim().toLowerCase();
    const receiverLower = String(t.receiver || '').trim().toLowerCase();
    // Skip Central Warehouse -> Central Warehouse self-transfers
    if (senderLower.includes('central warehouse') && receiverLower.includes('central warehouse')) {
      return false;
    }
    return true;
  });

  if (qualifying.length === 0) {
    return { creditedRows: 0, tableReady: true };
  }

  const transferByAllot = new Map(qualifying.map((t) => [t.allot_no, t]));
  const allotNos = qualifying.map((t) => t.allot_no);

  const items: Array<{ allot_no: string; sku: string; quantity: number | null; is_serialized: boolean }> = [];
  for (let i = 0; i < allotNos.length; i += 100) {
    const { data: chunkItems } = await admin
      .from('shs_transfer_items')
      .select('allot_no, sku, quantity, is_serialized')
      .in('allot_no', allotNos.slice(i, i + 100))
      .eq('is_serialized', false);
    if (chunkItems) items.push(...(chunkItems as any[]));
  }

  if (items.length === 0) {
    return { creditedRows: 0, tableReady: true };
  }

  // Collapse quantity per (allot_no, canonicalSku)
  const grouped = new Map<string, { allotNo: string; sku: string; qty: number }>();
  for (const it of items) {
    const sku = canonicalizeSku(it.sku);
    const qty = Math.max(0, Number(it.quantity) || 0);
    if (!sku || qty <= 0) continue;
    const key = `${it.allot_no}:::${sku}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.qty += qty;
    } else {
      grouped.set(key, { allotNo: it.allot_no, sku, qty });
    }
  }

  const rowsToInsert = Array.from(grouped.values()).map((g) => {
    const tr = transferByAllot.get(g.allotNo)!;
    return {
      allot_no: g.allotNo,
      sku: g.sku,
      direction: 'CREDIT' as const,
      quantity: g.qty,
      allot_time: tr.allot_time,
      source_branch: tr.from_branch || tr.sender || 'Branch',
      target_branch: 'Central Warehouse',
      notes: `Auto-credited from CRM transfer into Central Warehouse (${tr.sender || tr.from_branch || 'Branch'})`,
    };
  });

  let creditedRows = 0;
  for (let i = 0; i < rowsToInsert.length; i += 200) {
    const { data: ins, error } = await admin
      .from('crm_hq_passthrough_ledger')
      .upsert(rowsToInsert.slice(i, i + 200), {
        onConflict: 'allot_no,sku,direction',
        ignoreDuplicates: true,
      })
      .select('id');
    if (!error && ins) {
      creditedRows += ins.length;
    }
  }

  return { creditedRows, tableReady: true };
}

// ── 2. Read Current CRM Pass-Through Pool Balances ───────────
export async function getPassthroughPoolSnapshot(
  admin: ReturnType<typeof createAdminClient>,
  asOfIso?: string
): Promise<{
  tableReady: boolean;
  balanceMap: Map<string, number>;
  balances: PassthroughPoolBalanceRow[];
  recentEntries: PassthroughLedgerEntry[];
}> {
  let q = admin
    .from('crm_hq_passthrough_ledger')
    .select('id, allot_no, sku, direction, quantity, allot_time, source_branch, target_branch, notes')
    .order('allot_time', { ascending: true })
    .order('id', { ascending: true })
    .limit(5000);

  if (asOfIso) {
    q = q.lte('allot_time', asOfIso);
  }

  const { data, error } = await q;
  if (error) {
    if (error.code === '42P01' || error.message?.includes('does not exist')) {
      return { tableReady: false, balanceMap: new Map(), balances: [], recentEntries: [] };
    }
    return { tableReady: false, balanceMap: new Map(), balances: [], recentEntries: [] };
  }

  const rows = (data || []) as PassthroughLedgerEntry[];
  const statsBySku = new Map<
    string,
    { credited: number; debited: number; lastMovementAt: string | null }
  >();

  for (const r of rows) {
    const sku = canonicalizeSku(r.sku);
    if (!sku) continue;
    const cur = statsBySku.get(sku) || { credited: 0, debited: 0, lastMovementAt: null };
    if (r.direction === 'CREDIT') {
      cur.credited += Number(r.quantity) || 0;
    } else {
      // Both DEBIT and ADJUST reduce available pass-through balance
      cur.debited += Number(r.quantity) || 0;
    }
    cur.lastMovementAt = r.allot_time;
    statsBySku.set(sku, cur);
  }

  const balanceMap = new Map<string, number>();
  const balances: PassthroughPoolBalanceRow[] = [];
  for (const [sku, st] of statsBySku.entries()) {
    const balance = Math.max(0, st.credited - st.debited);
    balanceMap.set(sku, balance);
    balances.push({
      sku,
      credited: st.credited,
      debited: st.debited,
      balance,
      lastMovementAt: st.lastMovementAt,
    });
  }
  balances.sort((a, b) => b.balance - a.balance || a.sku.localeCompare(b.sku));

  const recentEntries = rows.slice(-40).reverse();
  return { tableReady: true, balanceMap, balances, recentEntries };
}

// ── 3. Serial Provenance Check (Detects Returned / Re-Routed Units) ──
async function detectPassthroughSerials(
  admin: ReturnType<typeof createAdminClient>,
  serials: string[],
  currentAllotNo: string,
  currentAllotTimeIso: string | null
): Promise<Set<string>> {
  const passthroughSet = new Set<string>();
  if (serials.length === 0) return passthroughSet;

  const currentTs = currentAllotTimeIso ? new Date(currentAllotTimeIso).getTime() : Date.now();

  // Fetch all CRM transfer history for these exact serials
  const historyRows: Array<{ allot_no: string; serial_number: string }> = [];
  for (let i = 0; i < serials.length; i += 150) {
    const chunk = serials.slice(i, i + 150);
    const { data } = await admin
      .from('shs_transfer_items')
      .select('allot_no, serial_number')
      .in('serial_number', chunk);
    if (data) {
      for (const r of data) {
        if (r.serial_number && r.allot_no && r.allot_no !== currentAllotNo) {
          historyRows.push({ allot_no: r.allot_no, serial_number: r.serial_number });
        }
      }
    }
  }

  if (historyRows.length === 0) return passthroughSet;

  const otherAllotNos = Array.from(new Set(historyRows.map((h) => h.allot_no)));
  const transferMeta = new Map<
    string,
    { allot_time: string; allot_status: string | null; to_branch: string | null; receiver: string | null }
  >();

  for (let i = 0; i < otherAllotNos.length; i += 150) {
    const { data } = await admin
      .from('shs_transfers')
      .select('allot_no, allot_time, allot_status, to_branch, receiver')
      .in('allot_no', otherAllotNos.slice(i, i + 150));
    for (const tr of data || []) {
      transferMeta.set(tr.allot_no, tr);
    }
  }

  for (const h of historyRows) {
    const tr = transferMeta.get(h.allot_no);
    if (!tr) continue;
    const statusLower = String(tr.allot_status || '').toLowerCase();
    if (statusLower.includes('cancel') || statusLower.includes('draft')) continue;

    const trTs = tr.allot_time ? new Date(tr.allot_time).getTime() : 0;
    const sentIntoHq =
      isCentralWarehouseOrHqName(tr.to_branch) || isCentralWarehouseOrHqName(tr.receiver);

    // Flag as CRM pass-through if:
    //  (a) It was sent INTO Central Warehouse / Lagos HQ at or before this dispatch, OR
    //  (b) It already appeared in ANY earlier CRM transfer (meaning it had already left HQ earlier!)
    if ((sentIntoHq && trTs <= currentTs) || (trTs > 0 && trTs < currentTs)) {
      passthroughSet.add(h.serial_number.trim().toUpperCase());
    }
  }

  return passthroughSet;
}

// ── 4. Process Single HQ -> Branch Allotment Into PSMI Outbound ──
export async function processHqAllotmentToPsmi(params: {
  admin: ReturnType<typeof createAdminClient>;
  allotNo: string;
  actorUserId: string;
  autoInboundMissingParts: boolean;
  locations: Array<{ id: string; name: string; type: string }>;
  isAutoSync?: boolean;
  skipRevalidate?: boolean;
  enforcePassthroughGuard?: boolean;
}): Promise<ProcessAllotmentResult> {
  const {
    admin,
    allotNo,
    actorUserId,
    autoInboundMissingParts,
    locations,
    isAutoSync = false,
    skipRevalidate = false,
    enforcePassthroughGuard = true,
  } = params;

  const { data: dbOrder } = await admin
    .from('shs_transfers')
    .select('*')
    .eq('allot_no', allotNo)
    .maybeSingle();

  if (!dbOrder) {
    return { success: false, status: 'ERROR', message: `Allotment order ${allotNo} not found` };
  }

  const allotTime: string | null = dbOrder.allot_time || null;
  const toBranchName: string | null = dbOrder.to_branch || null;
  const receiverName: string | null = dbOrder.receiver || null;

  // Never auto-deduct Draft or Cancelled transfers
  if (isAutoSync && String(dbOrder.allot_status || '').trim().toLowerCase() !== 'inbound completed') {
    return {
      success: true,
      status: 'SKIPPED',
      message: `Allotment #${allotNo} is "${dbOrder.allot_status}" (waiting for Inbound Completed).`,
    };
  }

  // Skip internal Central Warehouse / return-to-HQ records (not branch outbounds!)
  if (
    String(receiverName || '').toLowerCase().includes('central warehouse') ||
    (toBranchName && toBranchName.trim().toLowerCase() === 'hq')
  ) {
    await admin
      .from('shs_transfers')
      .update({ psmi_sync_status: 'SKIPPED' })
      .eq('allot_no', allotNo);
    return {
      success: true,
      status: 'SKIPPED',
      message: `Allotment #${allotNo} is an internal Central Warehouse record (not a branch outbound) — marked SKIPPED.`,
    };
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

  const rawSerialized = (items || [])
    .filter((i) => i.is_serialized && Boolean(i.serial_number))
    .map((i) => ({ sku: String(i.sku || '').trim(), serial_number: String(i.serial_number || '').trim() }));

  const rawParts = (items || [])
    .filter((i) => !i.is_serialized && (Number(i.quantity) || 0) > 0)
    .map((i) => ({ sku: String(i.sku || '').trim(), quantity: Number(i.quantity) || 0 }));

  // Deduplicate serials within the allotment
  const seenSn = new Set<string>();
  const uniqueSerialized = rawSerialized.filter((it) => {
    const k = it.serial_number.toUpperCase();
    if (seenSn.has(k)) return false;
    seenSn.add(k);
    return true;
  });

  // Aggregate non-serialized parts by canonical SKU
  const requestedPartsBySku = new Map<string, number>();
  for (const pt of rawParts) {
    const cSku = canonicalizeSku(pt.sku);
    if (!cSku || pt.quantity <= 0) continue;
    requestedPartsBySku.set(cSku, (requestedPartsBySku.get(cSku) || 0) + pt.quantity);
  }

  if (uniqueSerialized.length === 0 && requestedPartsBySku.size === 0) {
    return {
      success: false,
      status: 'SKIPPED',
      message: `Allotment #${allotNo} has no serialized units or parts to dispatch.`,
    };
  }

  // Enforce New SHS / AC180 / Accessories eligibility rule (exclude legacy-only P-100/P-200/E-60 transfers)
  const allOrderSkus = [
    ...uniqueSerialized.map((i) => i.sku),
    ...Array.from(requestedPartsBySku.keys()),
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

  // Keep only eligible warehouse serialized SKUs (AC180 + legacy items stay manual / excluded)
  const excludedAc180Count = uniqueSerialized.filter((it) =>
    canonicalizeSku(it.sku).includes('AC180')
  ).length;
  const eligibleSerialized = uniqueSerialized.filter((it) => isEligibleHqOutboundSku(it.sku));
  const eligibleSerials = eligibleSerialized.map((it) => it.serial_number);

  // Deduplication check 2: Already dispatched in PSMI Outbound (`transaction_items`)
  const alreadyDispatchedSnSet = new Set<string>();
  if (eligibleSerials.length > 0) {
    for (let i = 0; i < eligibleSerials.length; i += 200) {
      const chunk = eligibleSerials.slice(i, i + 200);
      const { data: dispatchedItems } = await admin
        .from('transaction_items')
        .select('serial_number, transactions!inner(type)')
        .in('serial_number', chunk)
        .eq('transactions.type', 'OUTBOUND');
      for (const d of dispatchedItems || []) {
        if (d.serial_number) alreadyDispatchedSnSet.add(d.serial_number.trim().toUpperCase());
      }
    }
  }

  // Pass-Through Guard Layer 1: Serial Provenance Check
  const passthroughSnSet =
    enforcePassthroughGuard && eligibleSerials.length > 0
      ? await detectPassthroughSerials(admin, eligibleSerials, allotNo, allotTime)
      : new Set<string>();

  const freshSerialized = eligibleSerialized.filter((it) => {
    const k = it.serial_number.toUpperCase();
    return !alreadyDispatchedSnSet.has(k) && !passthroughSnSet.has(k);
  });
  const freshSerials = freshSerialized.map((it) => it.serial_number);

  // Auto-bundle 2 x PV430W for every fresh M170 (ASTAR1) dispatched from Main Warehouse.
  // (Freezers are already tracked in Bluetti CRM allotments, so we do NOT auto-add Freezers here.)
  const freshM170Count = freshSerialized.filter((it) =>
    canonicalizeSku(it.sku).includes('ASTAR')
  ).length;
  let bundledPv430Added = 0;
  if (freshM170Count > 0) {
    const requiredPv430 = freshM170Count * 2;
    const existingPv430 = requestedPartsBySku.get('PV430W') || 0;
    if (existingPv430 < requiredPv430) {
      bundledPv430Added = requiredPv430 - existingPv430;
      requestedPartsBySku.set('PV430W', requiredPv430);
    }
  }

  // Pass-Through Guard Layer 2: Accessory CRM Pass-Through Pool (FIFO)
  const passthroughDebits: Array<{ sku: string; qty: number }> = [];
  const netFreshPartsBySku = new Map<string, number>();
  let passthroughTableReady = false;

  if (requestedPartsBySku.size > 0) {
    if (enforcePassthroughGuard) {
      const poolSnap = await getPassthroughPoolSnapshot(admin, allotTime || undefined);
      passthroughTableReady = poolSnap.tableReady;
      for (const [sku, reqQty] of requestedPartsBySku.entries()) {
        const availPool = poolSnap.balanceMap.get(sku) || 0;
        const consumedFromPool = Math.min(reqQty, availPool);
        const netFresh = reqQty - consumedFromPool;
        if (consumedFromPool > 0) {
          passthroughDebits.push({ sku, qty: consumedFromPool });
        }
        if (netFresh > 0) {
          netFreshPartsBySku.set(sku, netFresh);
        }
      }
    } else {
      for (const [sku, reqQty] of requestedPartsBySku.entries()) {
        netFreshPartsBySku.set(sku, reqQty);
      }
    }
  }

  const passthroughInfo: PassthroughSummaryInfo = {
    passthroughSerials: eligibleSerialized
      .map((i) => i.serial_number)
      .filter((sn) => passthroughSnSet.has(sn.toUpperCase()) && !alreadyDispatchedSnSet.has(sn.toUpperCase())),
    alreadyDispatchedSerials: Array.from(alreadyDispatchedSnSet),
    passthroughParts: passthroughDebits,
  };

  // Resolve Main Warehouse & Destination Branch before writing anything
  const mainWh = findMainWarehouse(locations);
  const { location: toBranchLoc, resolvedBranchName } = await resolveBranchLocation(
    admin,
    locations,
    toBranchName,
    receiverName,
    allotTime
  );

  // If 0 fresh warehouse items remain (100% Pass-Through or Already Dispatched)
  if (freshSerials.length === 0 && netFreshPartsBySku.size === 0) {
    // Record pass-through debits for consumed accessories
    if (passthroughTableReady && passthroughDebits.length > 0) {
      await admin.from('crm_hq_passthrough_ledger').upsert(
        passthroughDebits.map((d) => ({
          allot_no: allotNo,
          sku: d.sku,
          direction: 'DEBIT' as const,
          quantity: d.qty,
          allot_time: allotTime || new Date().toISOString(),
          source_branch: 'Central Warehouse',
          target_branch: resolvedBranchName || toBranchName || 'Branch',
          notes: `100% CRM Pass-Through consumed by Allotment #${allotNo}`,
        })),
        { onConflict: 'allot_no,sku,direction', ignoreDuplicates: true }
      );
    }

    const hadPassthrough =
      passthroughInfo.passthroughSerials.length > 0 || passthroughDebits.length > 0;
    const nextStatus = hadPassthrough ? 'PASSTHROUGH_SKIPPED' : 'ALREADY_DISPATCHED';

    await admin
      .from('shs_transfers')
      .update({ psmi_sync_status: nextStatus })
      .eq('allot_no', allotNo);

    const totalPtParts = passthroughDebits.reduce((sum, d) => sum + d.qty, 0);
    return {
      success: true,
      status: nextStatus,
      passthrough: passthroughInfo,
      message: hadPassthrough
        ? `Allotment #${allotNo} is 100% CRM Pass-Through (${passthroughInfo.passthroughSerials.length} unit(s), ${totalPtParts} accessory qty) — 0 Main Warehouse deduction.`
        : `All items in #${allotNo} were already dispatched in PSMI Outbound — marked ALREADY_DISPATCHED.`,
    };
  }

  // Must have valid Main Warehouse + non-warehouse destination branch
  if (!mainWh || !toBranchLoc || toBranchLoc.id === mainWh.id) {
    if (isAutoSync) {
      await admin
        .from('shs_transfers')
        .update({ psmi_sync_status: 'NEEDS_REVIEW' })
        .eq('allot_no', allotNo);
    }
    return {
      success: false,
      status: isAutoSync ? 'NEEDS_REVIEW' : 'ERROR',
      passthrough: passthroughInfo,
      message: `Could not resolve destination branch "${resolvedBranchName || toBranchName || 'Unmapped'}" in PSMI locations.`,
    };
  }

  // Ensure all SKUs exist in products table and map to canonical product SKU casing
  const canonicalSkuMap = await ensureProductsRegistered(
    admin,
    freshSerialized,
    Array.from(netFreshPartsBySku.keys()).map((sku) => ({ sku }))
  );

  const canonicalPartsBySku = new Map<string, number>();
  for (const [rawSku, qty] of netFreshPartsBySku.entries()) {
    const canonicalSku = canonicalSkuMap.get(rawSku.trim().toLowerCase()) || rawSku.trim();
    canonicalPartsBySku.set(canonicalSku, (canonicalPartsBySku.get(canonicalSku) || 0) + qty);
  }

  // Check Main Warehouse stock for net fresh non-serialized parts BEFORE mutating anything
  const shortages: PartShortage[] = [];
  const partSerialsBySku = new Map<string, string[]>();

  for (const [sku, qty] of canonicalPartsBySku.entries()) {
    const fifoRes = await fetchAvailableWarehousePartSerials(admin, mainWh.id, sku, qty);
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
    if (isAutoSync) {
      await admin
        .from('shs_transfers')
        .update({ psmi_sync_status: 'NEEDS_REVIEW' })
        .eq('allot_no', allotNo);
    }
    const summaryText = shortages
      .map((s) => `${s.sku} (need ${s.requestedQty}, have ${s.availableQty}, short ${s.shortfall})`)
      .join('; ');
    return {
      success: false,
      status: isAutoSync ? 'NEEDS_REVIEW' : undefined,
      needsInboundConfirmation: true,
      shortages,
      passthrough: passthroughInfo,
      message: `Insufficient Main Warehouse stock for parts: ${summaryText}.`,
    };
  }

  // Step A: Inspect existing inventory_units for fresh serialized units
  const existingUnitsMap = new Map<string, { status: string; location_id: string | null }>();
  for (let i = 0; i < freshSerials.length; i += 200) {
    const chunk = freshSerials.slice(i, i + 200);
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

  const missingBySku = new Map<string, string[]>();
  const existingWarehouseToMove: string[] = [];

  for (const it of freshSerialized) {
    const ex = existingUnitsMap.get(it.serial_number.toUpperCase());
    if (!ex) {
      const canonicalSku = canonicalSkuMap.get(it.sku.trim().toLowerCase()) || it.sku.trim();
      const arr = missingBySku.get(canonicalSku) || [];
      arr.push(it.serial_number);
      missingBySku.set(canonicalSku, arr);
    } else if (ex.status === 'IN_WAREHOUSE' || ex.status === 'RESERVED') {
      existingWarehouseToMove.push(it.serial_number);
    }
  }

  // In automatic sync mode, verify Main Warehouse actually has enough PENDING_SERIAL slots
  // so auto-sync NEVER fabricates phantom units out of thin air.
  const placeholdersBySku = new Map<string, string[]>();
  for (const [sku, missingSns] of missingBySku.entries()) {
    const { data: placeholders } = await admin
      .from('inventory_units')
      .select('serial_number')
      .eq('location_id', mainWh.id)
      .eq('status', 'PENDING_SERIAL')
      .ilike('sku', sku)
      .order('upload_date', { ascending: true })
      .limit(missingSns.length);

    const foundPlaceholders = (placeholders || []).map((p) => p.serial_number);
    if (isAutoSync && foundPlaceholders.length < missingSns.length) {
      await admin
        .from('shs_transfers')
        .update({ psmi_sync_status: 'NEEDS_REVIEW' })
        .eq('allot_no', allotNo);
      return {
        success: false,
        status: 'NEEDS_REVIEW',
        passthrough: passthroughInfo,
        message: `Main Warehouse has ${foundPlaceholders.length} PENDING_SERIAL slot(s) for ${sku}, but #${allotNo} needs ${missingSns.length} fresh unit(s) — parked in NEEDS_REVIEW.`,
      };
    }
    placeholdersBySku.set(sku, foundPlaceholders);
  }

  // Auto-inbound missing parts ONLY if explicitly confirmed by Admin (never in auto-sync mode)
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

      const refreshed = await fetchAvailableWarehousePartSerials(admin, mainWh.id, s.sku, s.requestedQty);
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

  // Execute deductions on Main Warehouse `inventory_units`
  // CRITICAL: Never run `.update({ serial_number: realSn })` directly on a PENDING_SERIAL row
  // because `transaction_items.serial_number` references `inventory_units.serial_number` (FK)
  // without ON UPDATE CASCADE! Instead use a safe 3-step conversion:
  //   1. Insert real serial in `inventory_units`
  //   2. Repoint placeholder's INBOUND `transaction_items` row -> real serial
  //   3. Delete the old placeholder row from `inventory_units`
  const nowIso = new Date().toISOString();
  const unitsToInsert: Array<{
    serial_number: string;
    sku: string;
    location_id: string;
    status: 'IN_BRANCH';
    upload_date: string;
    updated_at: string;
  }> = [];

  for (const [sku, missingSns] of missingBySku.entries()) {
    const placeholders = placeholdersBySku.get(sku) || [];
    const convertCount = Math.min(placeholders.length, missingSns.length);

    if (convertCount > 0) {
      const batchToCreate = missingSns.slice(0, convertCount).map((sn) => ({
        serial_number: sn,
        sku,
        location_id: toBranchLoc.id,
        status: 'IN_BRANCH' as const,
        upload_date: nowIso,
        updated_at: nowIso,
      }));

      for (let i = 0; i < batchToCreate.length; i += 200) {
        const { error: insErr } = await admin
          .from('inventory_units')
          .upsert(batchToCreate.slice(i, i + 200), {
            onConflict: 'serial_number',
            ignoreDuplicates: false,
          });
        if (insErr) {
          if (isAutoSync) {
            await admin
              .from('shs_transfers')
              .update({ psmi_sync_status: 'NEEDS_REVIEW' })
              .eq('allot_no', allotNo);
          }
          return {
            success: false,
            status: isAutoSync ? 'NEEDS_REVIEW' : 'ERROR',
            message: `Failed inserting converted serials for ${sku} (#${allotNo}): ${insErr.message}`,
          };
        }
      }

      // Repoint each placeholder's INBOUND transaction_items FK -> real serial, then delete placeholder
      const placeholdersToDelete: string[] = [];
      for (let idx = 0; idx < convertCount; idx++) {
        const ph = placeholders[idx];
        const realSn = missingSns[idx];
        const { error: repointErr } = await admin
          .from('transaction_items')
          .update({ serial_number: realSn })
          .eq('serial_number', ph);
        if (!repointErr) {
          placeholdersToDelete.push(ph);
        } else {
          console.error(
            `[auto-outbound-bridge] Failed repointing placeholder ${ph} -> ${realSn}:`,
            repointErr.message
          );
        }
      }

      for (let i = 0; i < placeholdersToDelete.length; i += 200) {
        const { error: delErr } = await admin
          .from('inventory_units')
          .delete()
          .in('serial_number', placeholdersToDelete.slice(i, i + 200))
          .eq('status', 'PENDING_SERIAL');
        if (delErr) {
          console.error(
            `[auto-outbound-bridge] Non-fatal placeholder cleanup warning (${allotNo}):`,
            delErr.message
          );
        }
      }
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
      const { error: moveErr } = await admin
        .from('inventory_units')
        .update({ status: 'IN_BRANCH', location_id: toBranchLoc.id, updated_at: nowIso })
        .in('serial_number', existingWarehouseToMove.slice(i, i + 200));
      if (moveErr) {
        return {
          success: false,
          status: 'ERROR',
          message: `Failed moving warehouse serials for #${allotNo}: ${moveErr.message}`,
        };
      }
    }
  }

  if (unitsToInsert.length > 0) {
    for (let i = 0; i < unitsToInsert.length; i += 200) {
      const { error: upErr } = await admin
        .from('inventory_units')
        .upsert(unitsToInsert.slice(i, i + 200), { onConflict: 'serial_number', ignoreDuplicates: true });
      if (upErr) {
        return {
          success: false,
          status: 'ERROR',
          message: `Failed upserting new serials for #${allotNo}: ${upErr.message}`,
        };
      }
    }
  }

  const allPartSerials = Array.from(partSerialsBySku.values()).flat();
  if (allPartSerials.length > 0) {
    for (let i = 0; i < allPartSerials.length; i += 200) {
      const { error: partErr } = await admin
        .from('inventory_units')
        .update({ status: 'IN_BRANCH', location_id: toBranchLoc.id, updated_at: nowIso })
        .in('serial_number', allPartSerials.slice(i, i + 200));
      if (partErr) {
        return {
          success: false,
          status: 'ERROR',
          message: `Failed moving accessory parts for #${allotNo}: ${partErr.message}`,
        };
      }
    }
  }

  // Debit consumed accessories from `crm_hq_passthrough_ledger`
  if (passthroughTableReady && passthroughDebits.length > 0) {
    await admin.from('crm_hq_passthrough_ledger').upsert(
      passthroughDebits.map((d) => ({
        allot_no: allotNo,
        sku: d.sku,
        direction: 'DEBIT' as const,
        quantity: d.qty,
        allot_time: allotTime || nowIso,
        source_branch: 'Central Warehouse',
        target_branch: toBranchLoc.name,
        notes: `Consumed from CRM Pass-Through Pool during Allotment #${allotNo}`,
      })),
      { onConflict: 'allot_no,sku,direction', ignoreDuplicates: true }
    );
  }

  // Step B: Create the official PSMI OUTBOUND (TB) transaction stamped with CRM allot_time
  const allOutboundSerials = [...freshSerials, ...allPartSerials];
  const parsedAllotDate = allotTime ? new Date(allotTime) : null;
  const createdAtIso =
    parsedAllotDate && !Number.isNaN(parsedAllotDate.getTime())
      ? parsedAllotDate.toISOString()
      : nowIso;

  const ptPartsCount = passthroughDebits.reduce((sum, d) => sum + d.qty, 0);
  const ptFragments: string[] = [];
  if (passthroughInfo.passthroughSerials.length > 0) {
    ptFragments.push(`${passthroughInfo.passthroughSerials.length} pass-through unit(s)`);
  }
  if (ptPartsCount > 0) {
    ptFragments.push(`${ptPartsCount} pass-through accessory qty`);
  }
  if (bundledPv430Added > 0) {
    ptFragments.push(`+${bundledPv430Added} PV430W auto-bundled`);
  }
  if (excludedAc180Count > 0) {
    ptFragments.push(`${excludedAc180Count} AC180 excluded (manual outbound)`);
  }
  const ptNoteSuffix = ptFragments.length > 0 ? ` [${ptFragments.join(', ')}]` : '';
  const modeLabel = isAutoSync ? 'SHS Auto-Outbound' : 'SHS Approved Outbound';

  const { data: txn, error: txnErr } = await admin
    .from('transactions')
    .insert({
      type: 'OUTBOUND',
      route: 'TB',
      from_location_id: mainWh.id,
      to_location_id: toBranchLoc.id,
      user_id: actorUserId,
      notes: `${modeLabel} via Allotment #${allotNo}${ptNoteSuffix}`,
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
  let itemsInsertFailed: string | null = null;
  for (let i = 0; i < itemRows.length; i += 400) {
    const { error: itemErr } = await admin
      .from('transaction_items')
      .insert(itemRows.slice(i, i + 400));
    if (itemErr) {
      itemsInsertFailed = itemErr.message;
      console.error(`[auto-outbound-bridge] transaction_items insert error (${allotNo}):`, itemErr.message);
      break;
    }
  }

  if (itemsInsertFailed) {
    // Never leave an empty 0-item transaction marked SYNCED!
    await admin.from('transactions').delete().eq('id', txn.id);
    if (isAutoSync) {
      await admin
        .from('shs_transfers')
        .update({ psmi_sync_status: 'NEEDS_REVIEW' })
        .eq('allot_no', allotNo);
    }
    return {
      success: false,
      status: isAutoSync ? 'NEEDS_REVIEW' : 'ERROR',
      message: `Aborted outbound #${allotNo} because transaction_items insert failed: ${itemsInsertFailed}`,
    };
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
    revalidatePath('/');
  }

  const dedupNote =
    alreadyDispatchedSnSet.size > 0
      ? ` (${alreadyDispatchedSnSet.size} duplicate serials skipped)`
      : '';
  return {
    success: true,
    status: 'SYNCED',
    passthrough: passthroughInfo,
    message: `Recorded outbound #${allotNo}: ${freshSerials.length} unit(s) and ${allPartSerials.length} part(s) from ${mainWh.name} -> ${toBranchLoc.name}${ptNoteSuffix}${dedupNote}`,
  };
}

// ── 5. Automatic Batch Runner (Called in Step 3B of CRM Auto-Sync) ──
export async function runAutoOutboundBridge(
  admin: ReturnType<typeof createAdminClient>,
  opts?: {
    maxTransfers?: number;
    deadlineMs?: number;
  }
): Promise<AutoOutboundBridgeSummary> {
  const summary: AutoOutboundBridgeSummary = {
    creditsRecorded: 0,
    evaluated: 0,
    synced: 0,
    passthroughSkipped: 0,
    alreadyDispatched: 0,
    needsReview: 0,
    skipped: 0,
    passthroughTableReady: false,
  };

  // Step 1: Always credit incoming branch -> Central Warehouse transfers FIRST
  const creditRes = await recordIncomingCentralWarehousePassthroughs(admin);
  summary.creditsRecorded = creditRes.creditedRows;
  summary.passthroughTableReady = creditRes.tableReady;

  // Step 2: Resolve a system Admin actor for generated PSMI Outbound transactions
  const { data: adminProfile } = await admin
    .from('profiles')
    .select('id')
    .eq('role', 'ADMIN')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!adminProfile?.id) {
    console.warn('[auto-outbound-bridge] No ADMIN profile found; skipping auto-outbound run.');
    return summary;
  }

  const { data: locations } = await admin.from('locations').select('id, name, type');
  const locList = (locations || []) as Array<{ id: string; name: string; type: string }>;

  // Step 3: Fetch PENDING completed HQ -> Branch transfers in strict chronological order
  const maxBatch = Math.max(1, Math.min(30, opts?.maxTransfers ?? 15));
  const { data: pendingAllots } = await admin
    .from('shs_transfers')
    .select('allot_no, allot_time')
    .eq('is_from_hq', true)
    .eq('psmi_sync_status', 'PENDING')
    .ilike('allot_status', 'inbound completed')
    .gte('allot_time', CUTOFF_DATE)
    .order('allot_time', { ascending: true })
    .limit(maxBatch);

  if (!pendingAllots || pendingAllots.length === 0) {
    return summary;
  }

  // Only process transfers whose line items have already been scraped into shs_transfer_items
  const allotNos = pendingAllots.map((a) => a.allot_no);
  const { data: itemPresence } = await admin
    .from('shs_transfer_items')
    .select('allot_no')
    .in('allot_no', allotNos);
  const hasItemsSet = new Set((itemPresence || []).map((r) => r.allot_no));

  for (const tr of pendingAllots) {
    if (opts?.deadlineMs && Date.now() >= opts.deadlineMs) break;
    if (!hasItemsSet.has(tr.allot_no)) continue;

    summary.evaluated += 1;
    try {
      const res = await processHqAllotmentToPsmi({
        admin,
        allotNo: tr.allot_no,
        actorUserId: adminProfile.id,
        autoInboundMissingParts: false,
        locations: locList,
        isAutoSync: true,
        skipRevalidate: true,
        enforcePassthroughGuard: true,
      });

      if (res.status === 'SYNCED') summary.synced += 1;
      else if (res.status === 'PASSTHROUGH_SKIPPED') summary.passthroughSkipped += 1;
      else if (res.status === 'ALREADY_DISPATCHED') summary.alreadyDispatched += 1;
      else if (res.status === 'NEEDS_REVIEW') summary.needsReview += 1;
      else summary.skipped += 1;
    } catch (err: any) {
      console.error(`[auto-outbound-bridge] Non-fatal error on ${tr.allot_no}:`, err?.message || err);
    }
  }

  return summary;
}
