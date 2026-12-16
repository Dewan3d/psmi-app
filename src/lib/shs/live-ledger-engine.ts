// ============================================================
// PSMI System — Unified Live SHS Stock Ledger & Inventory Sync
// ============================================================
// Single source of truth unifying:
//   1. Ground Zero Physical Baseline (`ground_zero_baseline`)
//   2. Post-Cutoff Bluetti CRM Transfers, Sales (+ combo parts),
//      and After-Sales Replacements (`shs_transfers`, `shs_sales`,
//      `shs_aftersales_records`)
//   3. Live Branch `/scan` Movements (`staff_wallet_movements`)
//   4. Serial-Level `inventory_units` Location & Status Sync
//
// Safe on Vercel serverless (100% Supabase, zero local filesystem).
// ============================================================

import { unstable_cache, revalidateTag } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  canonicalizeGroundZeroBranch,
  canonicalizeSku,
  isAccessorySku,
  isEligibleHqOutboundTransfer,
} from '@/lib/shs/ground-zero-engine';
import { isClosedShsBranch, normalizeShsBranchName } from '@/lib/shs/branch-aliases';
import { readLiveCrmCustodySnapshot } from '@/lib/shs/live-crm-custody';
import type {
  BranchCustodianDetail,
  BranchCustodyInspectorData,
  BranchLastOutboundSummary,
  BranchOutboundRecord,
  BranchStockSummary,
  CustodianDeviceItem,
  DateActivityItem,
  DefectiveDeviceRecord,
  ExcludedBranchStockItem,
  ExcludedInactiveStaffItem,
  ExcludedShsStockSummary,
  MovementEventType,
  SkuBreakdownItem,
  StockMovementColumn,
  StockMovementRow,
  StockMovementSheetData,
} from '@/lib/types/shs';

export interface LiveLedgerReplayResult {
  success: boolean;
  asOfIso: string;
  isGroundZeroLocked: boolean;
  openingRows: number;
  postCutoffTransfers: number;
  postCutoffSales: number;
  postCutoffAftersales: number;
  walletRowsUpserted: number;
  staleRowsPruned: number;
  serialGuardAlerts: number;
  inventoryUnitsUpdated: number;
  inventoryUnitsInserted: number;
  message: string;
}

const SKU_LABELS: Record<string, string> = {
  'P-E40-SA-GN-BL-010-P0': 'Bluetti E40 Solar Home System',
  'P-E40-UN-YL-BL-010-P0': 'Bluetti E40 Solar Home System',
  'P-E60-UK-GN-BL-010-P0': 'Bluetti E60 Solar Home System',
  'P-E60-SA-GN-BL-010-P0': 'Bluetti E60 Solar Home System (SA)',
  'P-E60-UN-YL-BL-010-P0': 'Bluetti E60 Solar Home System',
  'P-E60-UN-YL-BL-020-P0': 'Bluetti E60 Solar Home System (v2)',
  'P-E60-UN-YL-BL-040-P0': 'Bluetti E60 Solar Home System (v4)',
  'P-E60-NA-RW-BL-010': 'Bluetti E60 Solar Home System (NA)',
  'P-P80-UK-GN-BL-010-P0': 'Bluetti P80 PayGo System',
  'P-P80-UK-GN-BL-020-P0': 'Bluetti P80 PayGo System',
  'P-P100-UK-GN-BL-010-P0': 'Bluetti P100 PayGo System',
  'P-P100-UN-YL-BL-010-P0': 'Bluetti P100 PayGo System',
  'P-P100-UN-YL-BL-020-P0': 'Bluetti P100 PayGo System (v2)',
  'P-P150-UK-GN-BL-010-P0': 'Bluetti P150 PayGo System',
  'P-P200-EU-BK-BL-010-P0': 'Bluetti P200 PayGo Power Station',
  'P-P200-SA-BK-BL-010-P0': 'Bluetti P200 PayGo Power Station (SA)',
  'P-P200-UN-YL-BL-010-P0': 'Bluetti P200 PayGo System',
  'P-P200-UN-YL-BL-020-P0': 'Bluetti P200 PayGo System (v2)',
  'P-P260-UK-GN-BL-010-P0': 'Bluetti P260 PayGo System',
  'P-P260-UK-YL-BL-010-P0': 'Bluetti P260 PayGo System',
  'P-P350-UK-GN-BL-010-P0': 'Bluetti P350 PayGo Power System',
  'P-P350-SA-GN-BL-010-P0': 'Bluetti P350 PayGo Power System (SA)',
  'P-P350-UN-YL-BL-010-P0': 'Bluetti P350 PayGo Power System',
  'P-P350-UN-YL-BL-020-P0': 'Bluetti P350 PayGo Power System (v2)',
  'P-P510-UK-GN-BL-010-P0': 'Bluetti P510 PayGo Power System',
  'P-P510-UK-GN-BL-020-P0': 'Bluetti P510 PayGo Power System',
  'P-AC180-UK-BK-BL-010-P0': 'Bluetti AC180 Portable Power Station',
  'P-AC180-UK-GY-BL-010-P0': 'Bluetti AC180 Portable Power Station',
  'P-AC200MAX-UK-BK-BL-00': 'Bluetti AC200MAX Expandable Power Station',
  'P-AC200MAX-UK-GY-BL-010-P0': 'Bluetti AC200MAX Expandable Power Station',
  'P-AC500-EU-GY-BL-010-P0': 'Bluetti AC500 Inverter Module',
  'P-AC500-UK-GY-BL-010-P0': 'Bluetti AC500 Inverter Module',
  'P-B300S-UN-GY-BL-010-P0': 'Bluetti B300S Expansion Battery',
  'P-EP500P-EU-GY-BL-00': 'Bluetti EP500Pro Solar Power Station',
  'P-EP500P-UK-WH-BL-010': 'Bluetti EP500Pro Solar Power Station (UK)',
  'P-ASTAR1-UK-WH-BL-010-P0': 'Bluetti ASTAR-1 Solar System',
  'P-ASTAR1-UK-YL-BL-020': 'Bluetti ASTAR-1 Solar System',
  'A-FN-BL-0224': 'Bluetti DC Standing Fan',
  'A-DCFAN-SA': 'Solar DC Standing Fan',
  'A-LCD-SA': 'Solar LCD Television',
  'A-LCD-UN-32IN-0199': '32-inch Solar LED TV',
  'A-LCD-UN-43IN-0343': '43-inch Solar LED TV',
  'A-RADIO-SA': 'Solar Rechargeable Radio',
  'A-FREEZER-UN-0215': 'Solar DC Chest Freezer',
  'P-PV50G-SA-BK-BL-010': '50W Solar Panel (PV50G)',
  'P-PV55-EU-BK-BL-010': '55W Solar Panel (PV55)',
  'P-PV75-EU-BK-BL-010': '75W Solar Panel (PV75)',
  'P-PV75G-SA-BK-BL-010': '75W Solar Panel (PV75G)',
  'P-PV100G-UN-WH-10': '100W Solar Panel (PV100G)',
  'P-PV110-EU-BK-BL-010': '110W Solar Panel (PV110)',
  'P-PV125G-SA-BK-BL-010': '125W Solar Panel (PV125G)',
};

export function getLiveSkuLabel(sku: string, productNames?: Map<string, string>): string {
  const clean = canonicalizeSku(sku);
  if (productNames?.has(clean)) return productNames.get(clean)!;
  if (SKU_LABELS[clean]) return SKU_LABELS[clean];
  if (clean.startsWith('P-PV') || clean.startsWith('PV')) return `Solar Panel (${clean})`;
  if (clean.startsWith('A-FN') || clean.includes('FAN')) return `Bluetti DC Fan (${clean})`;
  if (clean.startsWith('A-LCD') || clean.includes('TV')) return `Solar LED TV (${clean})`;
  if (clean.startsWith('A-')) return `SHS Accessory (${clean})`;
  if (clean.startsWith('P-')) return `Bluetti SHS Unit (${clean})`;
  return clean || 'SHS Equipment';
}

function normStr(s?: string | null): string {
  return String(s || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function isHqEntity(name?: string | null): boolean {
  const n = normStr(name);
  if (!n) return false;
  return (
    n === 'hq' ||
    n === 'lagos hq' ||
    n === 'central warehouse' ||
    n === 'main warehouse' ||
    n.includes('central warehouse') ||
    n.includes('main warehouse') ||
    n.includes('lagos hq')
  );
}

export function makeBranchStoreWallet(branch: string) {
  const canon = canonicalizeGroundZeroBranch(branch);
  const cleanBranch = !canon.isUnclaimed ? canon.branch : (branch || 'Unassigned').trim();
  return {
    staffId: `BRANCH_STORE:${normStr(cleanBranch)}`,
    staffName: `${cleanBranch} — Branch Store`,
    staffRole: 'BRANCH_STORE',
    branch: cleanBranch,
  };
}

function isBranchStorePlaceholder(rawName: string, branch: string): boolean {
  const clean = normStr(rawName);
  const b = normStr(branch);
  if (!clean) return true;
  if (
    clean === 'branch scr' ||
    clean === 'branch store' ||
    clean === 'direct / branch sale' ||
    clean.endsWith(' verified') ||
    clean.endsWith(' assigned')
  ) {
    return true;
  }
  if (!b) return false;
  const storeVariants = new Set([
    b,
    `${b} branch`,
    `${b} scr`,
    `${b} branch scr`,
    `${b} store`,
    `${b} branch store`,
    `${b} office`,
    `${b} warehouse`,
    `${b} verified`,
    `${b} assigned`,
  ]);
  return storeVariants.has(clean);
}

/**
 * Resolves the active Ground Zero cutoff timestamp:
 * 1. Explicit `as_of_date` when set (e.g. locked by Admin)
 * 2. Parsed DD/MM/YY or DD/MM/YYYY snapshot date from `source_filename`
 *    (end-of-day Lagos WAT 23:59:59+01:00 = 22:59:59Z)
 * 3. Fallback to `updated_at`
 */
export function resolveGroundZeroCutoffIso(gzConfig?: {
  as_of_date?: string | null;
  source_filename?: string | null;
  updated_at?: string | null;
} | null): string {
  if (gzConfig?.as_of_date) {
    const d = new Date(gzConfig.as_of_date);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }

  const fname = String(gzConfig?.source_filename || '');
  // Match e.g. "27/11/26" or "27/11/2026" or "27_11_2026"
  const slashMatch = fname.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  const underMatch = fname.match(/(\d{1,2})_(\d{1,2})_(\d{4})/);
  const m = slashMatch || underMatch;
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 2024 && year <= 2035) {
      const mm = String(month).padStart(2, '0');
      const dd = String(day).padStart(2, '0');
      // End of physical count day in Lagos time (WAT = UTC+1)
      const parsed = new Date(`${year}-${mm}-${dd}T23:59:59+01:00`);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
  }

  if (gzConfig?.updated_at) {
    const d = new Date(gzConfig.updated_at);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }

  return new Date().toISOString();
}

export async function fetchAllParallel<T = any>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error?: any }>,
  waveSize = 6,
  pageSize = 1000
): Promise<T[]> {
  const all: T[] = [];
  for (let waveStart = 0; ; waveStart += waveSize) {
    const promises = [];
    for (let w = 0; w < waveSize; w++) {
      const from = (waveStart + w) * pageSize;
      promises.push(buildQuery(from, from + pageSize - 1));
    }
    const results = await Promise.all(promises);
    let reachedEnd = false;
    for (const res of results) {
      if (res.error) {
        console.error('[fetchAllParallel] Supabase query error:', res.error);
        reachedEnd = true;
        break;
      }
      const rows = res.data || [];
      if (rows.length > 0) all.push(...rows);
      if (rows.length < pageSize) reachedEnd = true;
    }
    if (reachedEnd) break;
  }
  return all;
}

export function parseSaleProductDetail(detailStr?: string | null): {
  primaryUnitSku: string | null;
  accessories: Array<{ sku: string; qty: number }>;
} {
  const raw = String(detailStr || '').trim();
  let primaryUnitSku: string | null = null;
  const accMap = new Map<string, number>();

  if (raw) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const [rawSku, rawQty] = trimmed.split('*');
      const sku = canonicalizeSku(rawSku);
      const qty = Math.max(1, Math.round(Number(rawQty) || 1));
      if (!sku) continue;

      if (isAccessorySku(sku)) {
        accMap.set(sku, (accMap.get(sku) || 0) + qty);
      } else if (!primaryUnitSku) {
        primaryUnitSku = sku;
      }
    }
  }

  const accessories = Array.from(accMap.entries()).map(([sku, qty]) => ({ sku, qty }));
  return { primaryUnitSku, accessories };
}

function resolveProductSkuForDb(
  rawSku: string,
  validProductSkus: Set<string>,
  productSkuList: string[]
): string | null {
  const clean = canonicalizeSku(rawSku);
  if (!clean) return null;
  if (validProductSkus.has(clean)) return clean;

  // Match shorthand SKUs like "P350" -> "P-P350-UK-GN-BL-010-P0"
  const upperNoDash = clean.replace(/[^A-Z0-9]/g, '');
  if (upperNoDash.length >= 3) {
    const prefixMatch = productSkuList.find((p) =>
      p.startsWith(`P-${clean}-`) || p.startsWith(`${clean}-`)
    );
    if (prefixMatch) return prefixMatch;
  }
  return null;
}

// ============================================================
// PART A: UNIFIED LEDGER REPLAY -> staff_wallet_movements + inventory_units
// ============================================================
export async function replayLiveShsLedger(opts?: {
  syncInventoryUnits?: boolean;
}): Promise<LiveLedgerReplayResult> {
  // Default FALSE: SHS ledger replay stays strictly inside SHS tables and never writes to PSMI inventory_units
  const syncInventoryUnits = opts?.syncInventoryUnits === true;
  const admin = createAdminClient();

  const { data: gzConfig } = await admin
    .from('ground_zero_config')
    .select('*')
    .eq('id', 'default')
    .maybeSingle();

  const asOfIso = resolveGroundZeroCutoffIso(gzConfig);
  const isGroundZeroLocked = Boolean(gzConfig?.is_locked);

  // Check required tables (deterministic PK ordering prevents parallel-page overlaps)
  const [baselineRows, roster, locsRes, prodsRes] = await Promise.all([
    fetchAllParallel(
      (from, to) =>
        admin
          .from('ground_zero_baseline')
          .select('*')
          .order('id', { ascending: true })
          .range(from, to),
      2,
      1000
    ),
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_staff_roster')
          .select('id, crm_code, staff_name, branch, role, is_active')
          .order('id', { ascending: true })
          .range(from, to),
      3,
      1000
    ),
    admin.from('locations').select('id, name, type'),
    admin.from('products').select('sku, is_serialized, model_name'),
  ]);

  if (baselineRows.length === 0) {
    return {
      success: true,
      asOfIso,
      isGroundZeroLocked,
      openingRows: 0,
      postCutoffTransfers: 0,
      postCutoffSales: 0,
      postCutoffAftersales: 0,
      walletRowsUpserted: 0,
      staleRowsPruned: 0,
      serialGuardAlerts: 0,
      inventoryUnitsUpdated: 0,
      inventoryUnitsInserted: 0,
      message: 'No Ground Zero baseline rows found yet — skipped ledger replay.',
    };
  }

  // Build location lookup (canonical branch name -> location.id)
  const locations = (locsRes.data || []) as Array<{ id: string; name: string; type: string }>;
  const locByNorm = new Map<string, { id: string; name: string; type: string }>();
  let hqLocationId: string | null = null;
  for (const loc of locations) {
    locByNorm.set(normStr(loc.name), loc);
    const canon = canonicalizeGroundZeroBranch(loc.name);
    if (!canon.isUnclaimed) {
      locByNorm.set(normStr(canon.branch), loc);
    }
    if (loc.type === 'WAREHOUSE') {
      if (normStr(loc.name).includes('main') || !hqLocationId) {
        hqLocationId = loc.id;
      }
    }
  }
  const findLocationId = (branch: string): string | null => {
    if (isHqEntity(branch)) return hqLocationId;
    const direct = locByNorm.get(normStr(branch));
    if (direct) return direct.id;
    const canon = canonicalizeGroundZeroBranch(branch);
    if (!canon.isUnclaimed) {
      const m = locByNorm.get(normStr(canon.branch));
      if (m) return m.id;
    }
    return null;
  };

  // Build product SKU lookup for safe inventory_units inserts
  const products = (prodsRes.data || []) as Array<{
    sku: string;
    is_serialized: boolean;
    model_name: string;
  }>;
  const validProductSkus = new Set(products.map((p) => canonicalizeSku(p.sku)));
  const productSkuList = Array.from(validProductSkus);

  // Build canonical staff lookup (prefer active crm_code by name+branch, then name alone)
  const byNameBranch = new Map<string, any>();
  const byNameOnly = new Map<string, any>();
  for (const r of roster) {
    const rCanon = canonicalizeGroundZeroBranch(r.branch);
    const rBranch = !rCanon.isUnclaimed ? rCanon.branch : String(r.branch || '').trim();
    const rec = { ...r, canonicalBranch: rBranch };
    const nbKey = `${normStr(r.staff_name)}||${normStr(rBranch)}`;
    const nKey = normStr(r.staff_name);
    if (!byNameBranch.has(nbKey) || r.is_active) byNameBranch.set(nbKey, rec);
    if (!byNameOnly.has(nKey) || r.is_active) byNameOnly.set(nKey, rec);
  }

  const resolveStaff = (
    name: string,
    branchHint: string,
    fallbackRole = 'DSA'
  ): { staffId: string; staffName: string; staffRole: string; branch: string } => {
    const cleanName = String(name || '').trim();
    const bCanon = canonicalizeGroundZeroBranch(branchHint);
    const cleanBranch = !bCanon.isUnclaimed ? bCanon.branch : String(branchHint || '').trim() || 'Unassigned';

    if (isBranchStorePlaceholder(cleanName, cleanBranch)) {
      return makeBranchStoreWallet(cleanBranch);
    }
    const nbKey = `${normStr(cleanName)}||${normStr(cleanBranch)}`;
    const match = byNameBranch.get(nbKey) || byNameOnly.get(normStr(cleanName));
    if (match) {
      return {
        staffId: match.crm_code || `ROSTER:${match.id}`,
        staffName: match.staff_name,
        staffRole: match.role || fallbackRole,
        branch: match.canonicalBranch || cleanBranch,
      };
    }
    return {
      staffId: `STAFF:${normStr(cleanBranch)}:${normStr(cleanName)}`,
      staffName: cleanName,
      staffRole: fallbackRole,
      branch: cleanBranch,
    };
  };

  // In-memory chronological state
  interface OwnerInfo {
    staffId: string;
    staffName: string;
    staffRole: string;
    branch: string;
    sku: string;
  }
  const snOwner = new Map<string, OwnerInfo>();
  const snFinalState = new Map<
    string,
    {
      status: 'IN_BRANCH' | 'IN_WAREHOUSE' | 'SOLD' | 'DAMAGED_REPAIR' | 'REPOSSESSED';
      branch: string;
      sku: string;
      eventAt: string;
    }
  >();
  const accBalance = new Map<string, Map<string, number>>();
  const adjustAcc = (staffId: string, sku: string, delta: number) => {
    let m = accBalance.get(staffId);
    if (!m) {
      m = new Map();
      accBalance.set(staffId, m);
    }
    m.set(sku, (m.get(sku) || 0) + delta);
  };
  const getAcc = (staffId: string, sku: string): number => accBalance.get(staffId)?.get(sku) || 0;

  const computedRows: Array<Record<string, any>> = [];
  const computedKeySet = new Set<string>();
  const pushMovement = (row: Record<string, any>) => {
    if (!row.qty_delta || row.qty_delta === 0) return;
    const k = `${row.staff_id}:::${row.source_ref}`;
    if (computedKeySet.has(k)) return;
    computedKeySet.add(k);
    computedRows.push(row);
  };

  // ── STAGE A: Opening Balances from Ground Zero Baseline ──────
  // Strip any serial already sold in a verified paid pre-cutoff CRM sale
  const preCutoffPaidSales = await fetchAllParallel<{ sn: string | null; order_status: string | null }>(
    (from, to) =>
      admin
        .from('shs_sales')
        .select('sn, order_status')
        .lte('order_date', asOfIso)
        .gt('amount_paid', 0)
        .not('sn', 'is', null)
        .order('order_no', { ascending: true })
        .range(from, to),
    8,
    1000
  );
  const preCutoffSoldSnSet = new Set<string>();
  for (const s of preCutoffPaidSales) {
    const sn = String(s.sn || '').trim().toUpperCase();
    if (!sn) continue;
    const st = String(s.order_status || '').trim().toLowerCase();
    if (st.includes('pending') || st.includes('refund') || st.includes('cancel')) continue;
    preCutoffSoldSnSet.add(sn);
  }

  let openingRows = 0;
  for (const row of baselineRows) {
    const bCanon = canonicalizeGroundZeroBranch(row.branch);
    const branch = !bCanon.isUnclaimed ? bCanon.branch : String(row.branch || 'Unknown').trim();
    const sku = canonicalizeSku(row.sku);
    if (!sku) continue;

    if (row.is_serialized) {
      const serials = Array.isArray(row.confirmed_serials) ? row.confirmed_serials : [];
      for (const item of serials) {
        const sn = String(item?.sn || '').trim().toUpperCase();
        if (!sn || preCutoffSoldSnSet.has(sn)) continue;
        const staff = resolveStaff(item?.holder || '', branch, item?.role || 'DSA');
        // Keep opening branch aligned with the baseline row's branch
        const effectiveBranch = branch;
        snOwner.set(sn, {
          staffId: staff.staffId,
          staffName: staff.staffName,
          staffRole: staff.staffRole,
          branch: effectiveBranch,
          sku,
        });
        snFinalState.set(sn, {
          status: isHqEntity(effectiveBranch) ? 'IN_WAREHOUSE' : 'IN_BRANCH',
          branch: effectiveBranch,
          sku,
          eventAt: asOfIso,
        });
        pushMovement({
          staff_id: staff.staffId,
          staff_name: staff.staffName,
          staff_role: staff.staffRole,
          branch: effectiveBranch,
          sku,
          is_serialized: true,
          serial_number: sn,
          qty_delta: 1,
          event_type: 'GROUND_ZERO_OPENING',
          source_ref: `GZ:${effectiveBranch}:${sku}:${sn}`,
          counterparty: 'Ground Zero Baseline',
          notes: `Opening balance (${item?.source || 'CRM'})`,
          event_at: asOfIso,
        });
        openingRows += 1;
      }
    } else if (Number(row.physical_qty || 0) > 0) {
      const qty = Math.round(Number(row.physical_qty));
      const store = makeBranchStoreWallet(branch);
      adjustAcc(store.staffId, sku, qty);
      pushMovement({
        staff_id: store.staffId,
        staff_name: store.staffName,
        staff_role: store.staffRole,
        branch: store.branch,
        sku,
        is_serialized: false,
        serial_number: null,
        qty_delta: qty,
        event_type: 'GROUND_ZERO_OPENING',
        source_ref: `GZ_ACC:${store.branch}:${sku}`,
        counterparty: 'Ground Zero Baseline',
        notes: 'Opening physical accessory count',
        event_at: asOfIso,
      });
      openingRows += 1;
    }
  }

  // ── Load ALL Post-Cutoff Events in Parallel (deterministic tiebreakers) ──
  const [postTransfers, postSales, postAftersales, scanMovements] = await Promise.all([
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_transfers')
          .select('allot_no, allot_time, sender, receiver, from_branch, to_branch, allot_status, is_from_hq')
          .gt('allot_time', asOfIso)
          .order('allot_time', { ascending: true })
          .order('allot_no', { ascending: true })
          .range(from, to),
      3,
      1000
    ),
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_sales')
          .select('order_no, order_date, customer_name, dsa_name, commission_name, branch, sn, product_name, product_detail, order_status, amount_paid')
          .gt('order_date', asOfIso)
          .gt('amount_paid', 0)
          .order('order_date', { ascending: true })
          .order('order_no', { ascending: true })
          .range(from, to),
      3,
      1000
    ),
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_aftersales_records')
          .select('aftersales_order_no, sales_order_no, application_date, branch, customer_name, dsa_name, product_name, device_sku, old_serial_number, new_serial_number, work_order_type, audit_status, replacement_status')
          .gt('application_date', asOfIso)
          .order('application_date', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      2,
      1000
    ),
    fetchAllParallel(
      (from, to) =>
        admin
          .from('staff_wallet_movements')
          .select('*')
          .in('event_type', ['BRANCH_SCAN_OUT', 'BRANCH_SCAN_IN', 'CLAIM_OUT', 'CLAIM_IN', 'MANUAL_ADJUSTMENT'])
          .gt('event_at', asOfIso)
          .order('event_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      2,
      1000
    ),
  ]);

  // Filter valid CRM transfers under strict Newton's Law:
  // Do NOT remove stock from sender's wallet until accepted (`Inbound Completed`).
  // Draft, Outbound Completed (unaccepted), and Reject Inventory Entry leave stock with the sender.
  const validTransfers = postTransfers.filter((t) => {
    const st = String(t.allot_status || '').trim().toLowerCase();
    return st === 'inbound completed';
  });

  // Fetch shs_transfer_items for valid post-cutoff transfers safely paginated in parallel waves
  const itemsByAllotNo = new Map<string, any[]>();
  const validAllotNos = validTransfers.map((t) => t.allot_no).filter(Boolean);
  const transferChunks: string[][] = [];
  for (let i = 0; i < validAllotNos.length; i += 35) {
    transferChunks.push(validAllotNos.slice(i, i + 35));
  }
  for (let i = 0; i < transferChunks.length; i += 6) {
    const group = transferChunks.slice(i, i + 6);
    const results = await Promise.all(
      group.map((chunk) =>
        fetchAllParallel(
          (from, to) =>
            admin
              .from('shs_transfer_items')
              .select('allot_no, sku, serial_number, is_serialized, quantity, status')
              .in('allot_no', chunk)
              .order('id', { ascending: true })
              .range(from, to),
          1,
          1000
        )
      )
    );
    for (const items of results) {
      for (const it of items) {
        const ist = String(it.status || '').trim().toLowerCase();
        if (
          ist === 'draft' ||
          ist === 'outbound completed' ||
          ist === 'reject inventory entry' ||
          ist === 'rejected'
        ) {
          continue;
        }
        const list = itemsByAllotNo.get(it.allot_no) || [];
        list.push(it);
        itemsByAllotNo.set(it.allot_no, list);
      }
    }
  }

  // Filter valid verified paid CRM sales (exclude Pending Down Payment, Refunded, Cancelled)
  const validSales = postSales.filter((s) => {
    if (Number(s.amount_paid || 0) <= 0) return false;
    const st = String(s.order_status || '').trim().toLowerCase();
    if (st.includes('pending') || st.includes('refund') || st.includes('cancel')) return false;
    return true;
  });

  // Filter valid approved aftersales (Replacements, CRM Recoveries/Repossessions, and Standalone Return & Refunds)
  const postPaidSaleSns = new Set(
    validSales.map((s) => String(s.sn || '').trim().toUpperCase()).filter(Boolean)
  );
  const validAftersales = postAftersales.filter((a) => {
    const audit = String(a.audit_status || '').trim().toLowerCase();
    const repl = String(a.replacement_status || '').trim().toLowerCase();
    const wt = String(a.work_order_type || '').trim().toLowerCase();
    if (audit.includes('reject') || repl.includes('reject')) return false;
    if (!audit.includes('approv')) return false;

    const isReplacement =
      repl.includes('replac') ||
      repl.includes('complet') ||
      (Boolean(a.new_serial_number) && wt.includes('replace'));
    const isRecovery = wt.includes('recover') || wt.includes('reposs') || wt.includes('recycl');
    const isReturnRefund = wt.includes('return') || wt.includes('refund');
    return isReplacement || isRecovery || isReturnRefund;
  });

  // Build unified chronological timeline
  type TimelineEvent =
    | { kind: 'TRANSFER'; at: string; data: any }
    | { kind: 'SALE'; at: string; data: any }
    | { kind: 'AFTERSALES'; at: string; data: any }
    | { kind: 'SCAN'; at: string; data: any };

  const timeline: TimelineEvent[] = [
    ...validTransfers.map((t) => ({ kind: 'TRANSFER' as const, at: String(t.allot_time || ''), data: t })),
    ...validSales.map((s) => ({ kind: 'SALE' as const, at: String(s.order_date || ''), data: s })),
    ...validAftersales.map((a) => ({ kind: 'AFTERSALES' as const, at: String(a.application_date || ''), data: a })),
    ...scanMovements.map((m) => ({ kind: 'SCAN' as const, at: String(m.event_at || ''), data: m })),
  ];
  timeline.sort((a, b) => a.at.localeCompare(b.at));

  const alertBatch: Array<Record<string, any>> = [];
  const seenAlertKeys = new Set<string>();
  const queueAlert = (alert: {
    serial_number: string;
    sku: string | null;
    event_type: 'SALE' | 'TRANSFER' | 'AFTERSALES';
    reference_no: string;
    event_branch: string | null;
    recorded_branch: string | null;
    alert_type: 'NOT_IN_ANY_WALLET' | 'CROSS_BRANCH_MISMATCH';
  }) => {
    const k = `${alert.serial_number}:::${alert.event_type}:::${alert.reference_no}`;
    if (seenAlertKeys.has(k)) return;
    seenAlertKeys.add(k);
    alertBatch.push({ ...alert, status: 'OPEN' });
  };

  // Helper: deduct accessory from preferred person first, spilling any shortfall to branch store
  const deductAccessoryWithStoreFallback = (params: {
    preferred: { staffId: string; staffName: string; staffRole: string; branch: string };
    branch: string;
    sku: string;
    qty: number;
    eventType: 'CRM_TRANSFER_OUT' | 'CRM_SALE' | 'CRM_REPLACEMENT';
    sourceRefBase: string;
    counterparty: string;
    notes: string;
    eventAt: string;
  }) => {
    const { preferred, branch, sku, qty, eventType, sourceRefBase, counterparty, notes, eventAt } = params;
    if (qty <= 0) return;

    const store = makeBranchStoreWallet(branch || preferred.branch);
    if (preferred.staffId === store.staffId) {
      adjustAcc(store.staffId, sku, -qty);
      pushMovement({
        staff_id: store.staffId,
        staff_name: store.staffName,
        staff_role: store.staffRole,
        branch: store.branch,
        sku,
        is_serialized: false,
        serial_number: null,
        qty_delta: -qty,
        event_type: eventType,
        source_ref: `${sourceRefBase}:STORE`,
        counterparty,
        notes,
        event_at: eventAt,
      });
      return;
    }

    const personBal = Math.max(0, getAcc(preferred.staffId, sku));
    const fromPerson = Math.min(personBal, qty);
    const fromStore = qty - fromPerson;

    if (fromPerson > 0) {
      adjustAcc(preferred.staffId, sku, -fromPerson);
      pushMovement({
        staff_id: preferred.staffId,
        staff_name: preferred.staffName,
        staff_role: preferred.staffRole,
        branch: preferred.branch,
        sku,
        is_serialized: false,
        serial_number: null,
        qty_delta: -fromPerson,
        event_type: eventType,
        source_ref: sourceRefBase,
        counterparty,
        notes,
        event_at: eventAt,
      });
    }

    if (fromStore > 0) {
      adjustAcc(store.staffId, sku, -fromStore);
      pushMovement({
        staff_id: store.staffId,
        staff_name: store.staffName,
        staff_role: store.staffRole,
        branch: store.branch,
        sku,
        is_serialized: false,
        serial_number: null,
        qty_delta: -fromStore,
        event_type: eventType,
        source_ref: `${sourceRefBase}:STORE`,
        counterparty,
        notes: `${notes} (via ${preferred.staffName})`,
        event_at: eventAt,
      });
    }
  };

  // ── Replay Timeline Chronologically ──────────────────────────
  for (const ev of timeline) {
    if (ev.kind === 'SCAN') {
      // Reflect existing /scan movements in in-memory state (never rewrite them!)
      const m = ev.data;
      const sku = canonicalizeSku(m.sku);
      if (m.is_serialized && m.serial_number) {
        const sn = String(m.serial_number).trim().toUpperCase();
        if (Number(m.qty_delta) > 0) {
          snOwner.set(sn, {
            staffId: m.staff_id,
            staffName: m.staff_name,
            staffRole: m.staff_role,
            branch: m.branch,
            sku,
          });
        } else if (Number(m.qty_delta) < 0) {
          snOwner.delete(sn);
        }
      } else if (sku) {
        adjustAcc(m.staff_id, sku, Number(m.qty_delta || 0));
      }
      continue;
    }

    if (ev.kind === 'TRANSFER') {
      const tr = ev.data;
      const items = itemsByAllotNo.get(tr.allot_no) || [];
      if (items.length === 0) continue;

      const senderIsHq = Boolean(tr.is_from_hq) || isHqEntity(tr.sender) || isHqEntity(tr.from_branch);
      const receiverIsHq = isHqEntity(tr.receiver) || isHqEntity(tr.to_branch);

      const fromBranchCanon = canonicalizeGroundZeroBranch(tr.from_branch, tr.allot_time);
      const toBranchCanon = canonicalizeGroundZeroBranch(tr.to_branch, tr.allot_time);
      const senderBranch = !fromBranchCanon.isUnclaimed ? fromBranchCanon.branch : '';
      const receiverBranch = !toBranchCanon.isUnclaimed ? toBranchCanon.branch : '';

      const sender = !senderIsHq && tr.sender ? resolveStaff(tr.sender, senderBranch, 'SCR') : null;
      const receiver = !receiverIsHq && tr.receiver ? resolveStaff(tr.receiver, receiverBranch, 'DSA') : null;

      // Aggregate duplicate accessory SKUs within the same transfer order cleanly
      const accTotals = new Map<string, number>();

      for (const it of items) {
        const sn = it.serial_number ? String(it.serial_number).trim().toUpperCase() : null;
        const sku = canonicalizeSku(it.sku);
        const isSer = Boolean(sn) && it.is_serialized !== false;

        if (isSer && sn) {
          const currentOwner = snOwner.get(sn);

          // Debit current holder (or sender) when leaving non-HQ custody
          if (!senderIsHq) {
            const debitTarget = currentOwner || sender;
            if (debitTarget) {
              pushMovement({
                staff_id: debitTarget.staffId,
                staff_name: debitTarget.staffName,
                staff_role: debitTarget.staffRole,
                branch: debitTarget.branch,
                sku: sku || currentOwner?.sku || 'UNKNOWN',
                is_serialized: true,
                serial_number: sn,
                qty_delta: -1,
                event_type: 'CRM_TRANSFER_OUT',
                source_ref: `CRM_TR_OUT:${tr.allot_no}:${sn}`,
                counterparty: receiverIsHq ? 'Lagos HQ' : receiver?.staffName || tr.receiver || 'Branch',
                notes: `CRM Transfer ${tr.allot_no}`,
                event_at: tr.allot_time,
              });
            }
            snOwner.delete(sn);
          }

          // Credit receiver or return to HQ warehouse
          if (receiverIsHq) {
            snOwner.delete(sn);
            snFinalState.set(sn, {
              status: 'IN_WAREHOUSE',
              branch: 'Main Warehouse',
              sku: sku || currentOwner?.sku || 'UNKNOWN',
              eventAt: tr.allot_time,
            });
          } else if (receiver) {
            const effBranch = receiverBranch || receiver.branch;
            snOwner.set(sn, {
              staffId: receiver.staffId,
              staffName: receiver.staffName,
              staffRole: receiver.staffRole,
              branch: effBranch,
              sku: sku || currentOwner?.sku || 'UNKNOWN',
            });
            snFinalState.set(sn, {
              status: 'IN_BRANCH',
              branch: effBranch,
              sku: sku || currentOwner?.sku || 'UNKNOWN',
              eventAt: tr.allot_time,
            });
            pushMovement({
              staff_id: receiver.staffId,
              staff_name: receiver.staffName,
              staff_role: receiver.staffRole,
              branch: effBranch,
              sku: sku || currentOwner?.sku || 'UNKNOWN',
              is_serialized: true,
              serial_number: sn,
              qty_delta: 1,
              event_type: 'CRM_TRANSFER_IN',
              source_ref: `CRM_TR_IN:${tr.allot_no}:${sn}`,
              counterparty: senderIsHq ? 'Lagos HQ' : sender?.staffName || tr.sender || 'Branch',
              notes: `CRM Transfer ${tr.allot_no}`,
              event_at: tr.allot_time,
            });
          }
        } else if (sku) {
          const qty = Math.max(1, Math.round(Number(it.quantity) || 1));
          accTotals.set(sku, (accTotals.get(sku) || 0) + qty);
        }
      }

      // Apply aggregated accessories for this transfer
      for (const [sku, qty] of accTotals.entries()) {
        if (!senderIsHq && sender) {
          deductAccessoryWithStoreFallback({
            preferred: sender,
            branch: senderBranch || sender.branch,
            sku,
            qty,
            eventType: 'CRM_TRANSFER_OUT',
            sourceRefBase: `CRM_TR_OUT:${tr.allot_no}:ACC:${sku}`,
            counterparty: receiverIsHq ? 'Lagos HQ' : receiver?.staffName || tr.receiver || 'Branch',
            notes: `CRM Transfer ${tr.allot_no}`,
            eventAt: tr.allot_time,
          });
        }
        if (!receiverIsHq && receiver) {
          const effBranch = receiverBranch || receiver.branch;
          adjustAcc(receiver.staffId, sku, qty);
          pushMovement({
            staff_id: receiver.staffId,
            staff_name: receiver.staffName,
            staff_role: receiver.staffRole,
            branch: effBranch,
            sku,
            is_serialized: false,
            serial_number: null,
            qty_delta: qty,
            event_type: 'CRM_TRANSFER_IN',
            source_ref: `CRM_TR_IN:${tr.allot_no}:ACC:${sku}`,
            counterparty: senderIsHq ? 'Lagos HQ' : sender?.staffName || tr.sender || 'Branch',
            notes: `CRM Transfer ${tr.allot_no}`,
            event_at: tr.allot_time,
          });
        }
      }
      continue;
    }

    if (ev.kind === 'SALE') {
      const sale = ev.data;
      const saleBranchCanon = canonicalizeGroundZeroBranch(sale.branch, sale.order_date);
      const saleBranch = !saleBranchCanon.isUnclaimed
        ? saleBranchCanon.branch
        : normalizeShsBranchName(sale.branch, sale.order_date);
      const seller = resolveStaff(sale.commission_name || sale.dsa_name || '', saleBranch, 'DSA');
      const effectiveBranch =
        saleBranch && saleBranch !== 'Other' && saleBranch !== 'Unclaimed'
          ? saleBranch
          : seller.branch;

      const parsed = parseSaleProductDetail(sale.product_detail);
      const sn = String(sale.sn || '').trim().toUpperCase();

      if (sn) {
        const recordedOwner = snOwner.get(sn);
        const unitSku = parsed.primaryUnitSku || recordedOwner?.sku || canonicalizeSku(sale.product_name) || 'UNKNOWN';

        if (!recordedOwner) {
          queueAlert({
            serial_number: sn,
            sku: unitSku,
            event_type: 'SALE',
            reference_no: sale.order_no,
            event_branch: effectiveBranch,
            recorded_branch: null,
            alert_type: 'NOT_IN_ANY_WALLET',
          });
        } else if (
          effectiveBranch &&
          effectiveBranch !== 'Unclaimed' &&
          normStr(recordedOwner.branch) !== normStr(effectiveBranch)
        ) {
          queueAlert({
            serial_number: sn,
            sku: unitSku,
            event_type: 'SALE',
            reference_no: sale.order_no,
            event_branch: effectiveBranch,
            recorded_branch: recordedOwner.branch,
            alert_type: 'CROSS_BRANCH_MISMATCH',
          });
        }

        const debitWallet = recordedOwner || seller;
        snOwner.delete(sn);
        snFinalState.set(sn, {
          status: 'SOLD',
          branch: effectiveBranch || debitWallet.branch,
          sku: unitSku,
          eventAt: sale.order_date,
        });

        pushMovement({
          staff_id: debitWallet.staffId,
          staff_name: debitWallet.staffName,
          staff_role: debitWallet.staffRole,
          branch: debitWallet.branch,
          sku: unitSku,
          is_serialized: true,
          serial_number: sn,
          qty_delta: -1,
          event_type: 'CRM_SALE',
          source_ref: `CRM_SALE:${sale.order_no}:${sn}`,
          counterparty: sale.customer_name ? `${sale.customer_name} (${sale.order_no})` : `Order ${sale.order_no}`,
          notes: `Verified CRM Sale (${sale.product_name || unitSku})`,
          event_at: sale.order_date,
        });
      }

      // Deduct combo accessories (fans, solar panels, TVs, etc.) from seller -> fallback to Branch Store
      for (const acc of parsed.accessories) {
        deductAccessoryWithStoreFallback({
          preferred: seller,
          branch: effectiveBranch,
          sku: acc.sku,
          qty: acc.qty,
          eventType: 'CRM_SALE',
          sourceRefBase: `CRM_SALE_ACC:${sale.order_no}:${acc.sku}`,
          counterparty: sale.customer_name ? `${sale.customer_name} (${sale.order_no})` : `Order ${sale.order_no}`,
          notes: `Combo accessory sold (${sale.product_name || sale.order_no})`,
          eventAt: sale.order_date,
        });
      }
      continue;
    }

    if (ev.kind === 'AFTERSALES') {
      const asRec = ev.data;
      const asBranchCanon = canonicalizeGroundZeroBranch(asRec.branch, asRec.application_date);
      const asBranch = !asBranchCanon.isUnclaimed ? asBranchCanon.branch : '';
      const dsa = resolveStaff(asRec.dsa_name || '', asBranch, 'DSA');
      const effBranch = asBranch || dsa.branch;

      const wt = String(asRec.work_order_type || '').trim().toLowerCase();
      const newSn = String(asRec.new_serial_number || '').trim().toUpperCase();
      const oldSn = String(asRec.old_serial_number || '').trim().toUpperCase();
      const sku = canonicalizeSku(asRec.device_sku);

      const isRecovery = wt.includes('recover') || wt.includes('reposs') || wt.includes('recycl');
      const isReturnRefund = wt.includes('return') || wt.includes('refund');

      if (isRecovery) {
        // Approved CRM Recovery / Repossession -> isolate strictly into /shs/repossessed
        if (oldSn && oldSn !== '--' && oldSn !== 'N/A') {
          snOwner.delete(oldSn);
          snFinalState.set(oldSn, {
            status: 'REPOSSESSED',
            branch: effBranch,
            sku: sku || 'UNKNOWN',
            eventAt: asRec.application_date,
          });
        }
        continue;
      }

      if (isReturnRefund) {
        // If the returned SN was reopened on a new paid sale, the refunded sale is already skipped
        // and the reopened sale deducts -1 once. Only credit +1 back to Branch Store when the returned
        // serial came from a pre-cutoff sale and was NOT reopened on a new post-cutoff sale.
        if (
          oldSn &&
          oldSn !== '--' &&
          oldSn !== 'N/A' &&
          preCutoffSoldSnSet.has(oldSn) &&
          !postPaidSaleSns.has(oldSn) &&
          !snOwner.has(oldSn) &&
          effBranch &&
          effBranch !== 'Unclaimed'
        ) {
          const store = makeBranchStoreWallet(effBranch);
          const unitSku = sku || 'UNKNOWN';
          snOwner.set(oldSn, {
            staffId: store.staffId,
            staffName: store.staffName,
            staffRole: store.staffRole,
            branch: store.branch,
            sku: unitSku,
          });
          snFinalState.set(oldSn, {
            status: 'IN_BRANCH',
            branch: store.branch,
            sku: unitSku,
            eventAt: asRec.application_date,
          });
          pushMovement({
            staff_id: store.staffId,
            staff_name: store.staffName,
            staff_role: store.staffRole,
            branch: store.branch,
            sku: unitSku,
            is_serialized: true,
            serial_number: oldSn,
            qty_delta: 1,
            event_type: 'CRM_RETURN_REFUND',
            source_ref: `CRM_RET:${asRec.aftersales_order_no}:${oldSn}`,
            counterparty: asRec.customer_name || asRec.aftersales_order_no,
            notes: `Return & Refund returned to branch store (${asRec.aftersales_order_no})`,
            event_at: asRec.application_date,
          });
        }
        continue;
      }

      if (newSn && newSn !== '--' && newSn !== 'N/A') {
        const owner = snOwner.get(newSn);
        const unitSku = sku || owner?.sku || 'UNKNOWN';
        const debitWallet = owner || dsa;
        snOwner.delete(newSn);
        snFinalState.set(newSn, {
          status: 'SOLD',
          branch: effBranch,
          sku: unitSku,
          eventAt: asRec.application_date,
        });
        pushMovement({
          staff_id: debitWallet.staffId,
          staff_name: debitWallet.staffName,
          staff_role: debitWallet.staffRole,
          branch: debitWallet.branch,
          sku: unitSku,
          is_serialized: true,
          serial_number: newSn,
          qty_delta: -1,
          event_type: 'CRM_REPLACEMENT',
          source_ref: `CRM_REPL:${asRec.aftersales_order_no}:${newSn}`,
          counterparty: asRec.customer_name || asRec.aftersales_order_no,
          notes: `After-Sales Replacement (${asRec.aftersales_order_no})`,
          event_at: asRec.application_date,
        });
      }

      if (oldSn && oldSn !== '--' && oldSn !== 'N/A') {
        snFinalState.set(oldSn, {
          status: 'DAMAGED_REPAIR',
          branch: effBranch,
          sku: sku || 'UNKNOWN',
          eventAt: asRec.application_date,
        });
      }

      if (sku && sku !== '--' && sku !== 'N/A' && isAccessorySku(sku)) {
        deductAccessoryWithStoreFallback({
          preferred: dsa,
          branch: effBranch,
          sku,
          qty: 1,
          eventType: 'CRM_REPLACEMENT',
          sourceRefBase: `CRM_REPL_ACC:${asRec.aftersales_order_no}:${sku}`,
          counterparty: asRec.customer_name || asRec.aftersales_order_no,
          notes: `After-Sales Accessory Replacement (${asRec.aftersales_order_no})`,
          eventAt: asRec.application_date,
        });
      }
    }
  }

  // ── Diff Against Existing Derived Rows (fast steady-state sync; never touch /scan rows) ──
  const derivedEventTypes = [
    'GROUND_ZERO_OPENING',
    'CRM_TRANSFER_IN',
    'CRM_TRANSFER_OUT',
    'CRM_SALE',
    'CRM_REPLACEMENT',
    'CRM_RETURN_REFUND',
    'CRM_REPOSSESSION',
  ];
  const existingDerived = await fetchAllParallel(
    (from, to) =>
      admin
        .from('staff_wallet_movements')
        .select('id, staff_id, source_ref, qty_delta, branch, sku, event_at')
        .in('event_type', derivedEventTypes)
        .order('id', { ascending: true })
        .range(from, to),
    8,
    1000
  );

  const existingByKey = new Map<string, any>();
  const staleIds: string[] = [];
  for (const row of existingDerived) {
    const k = `${row.staff_id}:::${row.source_ref}`;
    if (!computedKeySet.has(k)) {
      staleIds.push(row.id);
    } else {
      existingByKey.set(k, row);
    }
  }

  const rowsToUpsert = computedRows.filter((r) => {
    const k = `${r.staff_id}:::${r.source_ref}`;
    const prev = existingByKey.get(k);
    if (!prev) return true;
    return (
      Number(prev.qty_delta) !== Number(r.qty_delta) ||
      String(prev.branch || '') !== String(r.branch || '') ||
      String(prev.sku || '') !== String(r.sku || '')
    );
  });

  // Upsert ONLY new or changed derived movements into staff_wallet_movements
  let walletRowsUpserted = 0;
  const upsertChunks: Array<Array<Record<string, any>>> = [];
  for (let i = 0; i < rowsToUpsert.length; i += 400) {
    upsertChunks.push(rowsToUpsert.slice(i, i + 400));
  }
  for (let i = 0; i < upsertChunks.length; i += 5) {
    const group = upsertChunks.slice(i, i + 5);
    const results = await Promise.all(
      group.map((chunk) =>
        admin
          .from('staff_wallet_movements')
          .upsert(chunk, { onConflict: 'staff_id,source_ref' })
          .then((r) => (r.error ? 0 : chunk.length))
      )
    );
    walletRowsUpserted += results.reduce((a, b) => a + b, 0);
  }

  // Prune ONLY obsolete derived rows (after upserts succeed; never touches /scan rows)
  for (let i = 0; i < staleIds.length; i += 200) {
    await admin.from('staff_wallet_movements').delete().in('id', staleIds.slice(i, i + 200));
  }

  // ── Upsert Serial Guard Alerts (idempotent, exact schema) ────
  if (alertBatch.length > 0) {
    for (let i = 0; i < alertBatch.length; i += 200) {
      await admin
        .from('ground_zero_serial_alerts')
        .upsert(alertBatch.slice(i, i + 200), {
          onConflict: 'serial_number,event_type,reference_no',
          ignoreDuplicates: true,
        });
    }
  }

  // ── Sync Live Serial States -> inventory_units (for /scan!) ──
  let inventoryUnitsUpdated = 0;
  let inventoryUnitsInserted = 0;

  if (syncInventoryUnits && snFinalState.size > 0) {
    const allSerials = Array.from(snFinalState.keys());

    // Load open PENDING_CLAIM serials so we never overwrite a frozen claim
    const { data: openClaims } = await admin
      .from('branch_pending_claims')
      .select('serial_number')
      .eq('status', 'PENDING_CLAIM');
    const frozenClaimSet = new Set(
      (openClaims || []).map((c: any) => String(c.serial_number || '').trim().toUpperCase())
    );

    // Fetch current inventory_units rows in parallel waves of 5 x 400 serials
    const existingUnits = new Map<
      string,
      { status: string; location_id: string | null; sku: string; updated_at: string }
    >();
    const serialChunks: string[][] = [];
    for (let i = 0; i < allSerials.length; i += 400) {
      serialChunks.push(allSerials.slice(i, i + 400));
    }
    for (let i = 0; i < serialChunks.length; i += 5) {
      const group = serialChunks.slice(i, i + 5);
      const responses = await Promise.all(
        group.map((chunk) =>
          admin
            .from('inventory_units')
            .select('serial_number, status, location_id, sku, updated_at')
            .in('serial_number', chunk)
        )
      );
      for (const res of responses) {
        for (const u of res.data || []) {
          existingUnits.set(String(u.serial_number).trim().toUpperCase(), u);
        }
      }
    }

    const nowIso = new Date().toISOString();
    const toUpdate: Array<{ serial_number: string; sku: string; status: string; location_id: string; updated_at: string }> = [];
    const toInsert: Array<{
      serial_number: string;
      sku: string;
      status: string;
      location_id: string;
      upload_date: string;
      updated_at: string;
    }> = [];

    for (const [sn, target] of snFinalState.entries()) {
      if (frozenClaimSet.has(sn)) continue;

      const targetLocId = findLocationId(target.branch);
      const existing = existingUnits.get(sn);

      if (existing) {
        // Respect active /scan locks (IN_TRANSIT, REPOSSESSED, DAMAGED_REPAIR)
        // unless a verified post-cutoff CRM sale supersedes it
        const lockedByScan =
          existing.status === 'IN_TRANSIT' ||
          existing.status === 'REPOSSESSED' ||
          existing.status === 'DAMAGED_REPAIR';
        if (lockedByScan && target.status !== 'SOLD') continue;

        // If a /scan receipt updated this unit AFTER the CRM event timestamp, keep /scan's fresher state
        if (
          existing.updated_at &&
          target.eventAt &&
          existing.updated_at > target.eventAt &&
          existing.status === 'IN_BRANCH' &&
          target.status === 'IN_BRANCH' &&
          existing.location_id
        ) {
          continue;
        }

        const effectiveLocId = targetLocId || existing.location_id;
        if (!effectiveLocId) continue;

        if (existing.status !== target.status || existing.location_id !== effectiveLocId) {
          toUpdate.push({
            serial_number: sn,
            sku: existing.sku,
            status: target.status,
            location_id: effectiveLocId,
            updated_at: nowIso,
          });
        }
      } else {
        // Insert missing serial safely only if its SKU exists in `products` and location exists
        const dbSku = resolveProductSkuForDb(target.sku, validProductSkus, productSkuList);
        if (!dbSku || !targetLocId) continue;
        toInsert.push({
          serial_number: sn,
          sku: dbSku,
          status: target.status,
          location_id: targetLocId,
          upload_date: nowIso,
          updated_at: nowIso,
        });
      }
    }

    // Batch upsert updates (chunks of 400, parallel groups of 5)
    for (let i = 0; i < toUpdate.length; i += 400) {
      const chunk = toUpdate.slice(i, i + 400);
      const { error } = await admin
        .from('inventory_units')
        .upsert(chunk, { onConflict: 'serial_number' });
      if (!error) inventoryUnitsUpdated += chunk.length;
    }

    for (let i = 0; i < toInsert.length; i += 400) {
      const chunk = toInsert.slice(i, i + 400);
      const { error } = await admin
        .from('inventory_units')
        .upsert(chunk, { onConflict: 'serial_number', ignoreDuplicates: true });
      if (!error) inventoryUnitsInserted += chunk.length;
    }
  }

  if (walletRowsUpserted > 0 || staleIds.length > 0) {
    await invalidateShsCloudSnapshots();
    clearLiveLedgerSnapshotCache();
  }

  return {
    success: true,
    asOfIso,
    isGroundZeroLocked,
    openingRows,
    postCutoffTransfers: validTransfers.length,
    postCutoffSales: validSales.length,
    postCutoffAftersales: validAftersales.length,
    walletRowsUpserted,
    staleRowsPruned: staleIds.length,
    serialGuardAlerts: alertBatch.length,
    inventoryUnitsUpdated,
    inventoryUnitsInserted,
    message: `Live SHS ledger synced (cutoff ${new Date(asOfIso).toLocaleDateString('en-GB')}): ${openingRows} opening, ${validTransfers.length} transfers, ${validSales.length} paid sales, ${validAftersales.length} replacements, ${inventoryUnitsUpdated + inventoryUnitsInserted} inventory units aligned.`,
  };
}

// ============================================================
// PART B: LIVE BRANCH STOCK & CUSTODY COMPUTATION FROM SUPABASE
// ============================================================
export interface LiveBranchLedgerSnapshot {
  hasLiveData: boolean;
  asOfIso: string | null;
  summaries: BranchStockSummary[];
  detailsByBranch: Record<string, BranchCustodyInspectorData>;
  excludedStock?: ExcludedShsStockSummary;
}

export const SHS_LEDGER_CACHE_TAG = 'shs-live-ledger';

const CLOUD_SNAPSHOT_KEYS = {
  LIVE_BRANCH_SNAPSHOT: 'live_branch_snapshot_v2',
  HQ_OUTBOUNDS_LOG: 'hq_outbounds_log_v3',
  ANALYTICS_AGGREGATES: 'analytics_aggregates_v2',
  SALES_DAILY_ROLLUP: 'sales_analytics_rollup_v1',
} as const;

// Cloud snapshots in Supabase `shs_snapshots` stay valid up to 4 hours and are
// atomically upserted by auto-sync (every 15 mins) or invalidated on Ground Zero / /scan writes.
const CLOUD_SNAPSHOT_MAX_AGE_MS = 4 * 60 * 60 * 1000;

export const SECONDARY_CLOUD_SNAPSHOT_KEYS: string[] = [
  CLOUD_SNAPSHOT_KEYS.HQ_OUTBOUNDS_LOG,
  CLOUD_SNAPSHOT_KEYS.ANALYTICS_AGGREGATES,
  CLOUD_SNAPSHOT_KEYS.SALES_DAILY_ROLLUP,
];

async function readCloudSnapshot<T>(key: string): Promise<T | null> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from('shs_snapshots')
      .select('payload, updated_at')
      .eq('key', key)
      .maybeSingle();
    if (error || !data?.payload || !data.updated_at) return null;
    const ageMs = Date.now() - new Date(data.updated_at).getTime();
    if (Number.isNaN(ageMs) || ageMs > CLOUD_SNAPSHOT_MAX_AGE_MS) return null;
    return data.payload as T;
  } catch {
    return null;
  }
}

async function writeCloudSnapshot(key: string, payload: unknown): Promise<void> {
  try {
    const admin = createAdminClient();
    const { error } = await admin
      .from('shs_snapshots')
      .upsert({ key, payload, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) {
      console.error(`[writeCloudSnapshot:${key}]`, error.message);
    }
  } catch {
    // Non-fatal if shs_snapshots table does not exist
  }
}

export async function invalidateShsCloudSnapshots(keys?: string[]): Promise<void> {
  clearLiveLedgerSnapshotCache();
  try {
    const admin = createAdminClient();
    const targetKeys = keys || Object.values(CLOUD_SNAPSHOT_KEYS);
    await admin.from('shs_snapshots').delete().in('key', targetKeys);
  } catch {
    // Non-fatal
  }
}

const SNAPSHOT_TTL_MS = 15_000;
let cachedSnapshot: { data: LiveBranchLedgerSnapshot; at: number } | null = null;
let inflightSnapshot: Promise<LiveBranchLedgerSnapshot> | null = null;

export function clearLiveLedgerSnapshotCache() {
  cachedSnapshot = null;
  try {
    revalidateTag(SHS_LEDGER_CACHE_TAG, { expire: 0 });
  } catch {
    // Safe outside Next.js request context (e.g. CLI scripts)
  }
}

function mapCustodianRole(rawRole?: string | null): 'SCR' | 'TSE' | 'DSA' | 'TRANSIT' {
  const r = String(rawRole || '').trim().toUpperCase();
  if (r === 'BRANCH_STORE' || r.includes('SCR')) return 'SCR';
  if (r.includes('TSE') || r.includes('SUPERVISOR') || r.includes('MANAGER')) return 'TSE';
  if (r === 'TRANSIT') return 'TRANSIT';
  return 'DSA';
}

async function loadOrComputeLiveBranchSnapshot(): Promise<LiveBranchLedgerSnapshot> {
  const persisted = await readCloudSnapshot<LiveBranchLedgerSnapshot>(
    CLOUD_SNAPSHOT_KEYS.LIVE_BRANCH_SNAPSHOT
  );
  if (persisted?.hasLiveData && Array.isArray(persisted.summaries) && persisted.summaries.length > 0) {
    return persisted;
  }
  const fresh = await computeLiveBranchLedgerSnapshotInternal();
  if (fresh.hasLiveData) {
    await writeCloudSnapshot(CLOUD_SNAPSHOT_KEYS.LIVE_BRANCH_SNAPSHOT, fresh);
  }
  return fresh;
}

const getCachedLiveSnapshotData = unstable_cache(
  async () => loadOrComputeLiveBranchSnapshot(),
  ['psmi-shs-live-branch-snapshot-v3'],
  { revalidate: 120, tags: [SHS_LEDGER_CACHE_TAG] }
);

export async function buildLiveBranchLedgerSnapshot(opts?: {
  forceFresh?: boolean;
}): Promise<LiveBranchLedgerSnapshot> {
  if (!opts?.forceFresh && cachedSnapshot && Date.now() - cachedSnapshot.at < SNAPSHOT_TTL_MS) {
    return cachedSnapshot.data;
  }
  if (!opts?.forceFresh && inflightSnapshot) {
    return inflightSnapshot;
  }
    const runner = opts?.forceFresh
      ? computeLiveBranchLedgerSnapshotInternal().then(async (fresh) => {
        if (fresh.hasLiveData) {
          await writeCloudSnapshot(CLOUD_SNAPSHOT_KEYS.LIVE_BRANCH_SNAPSHOT, fresh);
          clearLiveLedgerSnapshotCache();
        }
        return fresh;
      })
      : getCachedLiveSnapshotData().catch(() => loadOrComputeLiveBranchSnapshot());

  const promise = runner
    .then((data) => {
      cachedSnapshot = { data, at: Date.now() };
      inflightSnapshot = null;
      return data;
    })
    .catch((err) => {
      inflightSnapshot = null;
      throw err;
    });
  inflightSnapshot = promise;
  return promise;
}

async function computeLiveBranchLedgerSnapshotInternal(): Promise<LiveBranchLedgerSnapshot> {
  const admin = createAdminClient();

  // Deterministic primary-key tiebreakers on EVERY paginated query prevent page overlaps/drops!
  const [{ data: gzConfig }, crmLiveCustody, movements, roster, prodsRes, allPaidSales, allAftersales] =
    await Promise.all([
      admin.from('ground_zero_config').select('as_of_date, source_filename, updated_at').eq('id', 'default').maybeSingle(),
      readLiveCrmCustodySnapshot(admin),
      fetchAllParallel(
        (from, to) =>
          admin
            .from('staff_wallet_movements')
            .select('staff_id, staff_name, staff_role, branch, sku, is_serialized, serial_number, qty_delta, event_type, source_ref, event_at')
            .order('event_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        8,
        1000
      ),
      fetchAllParallel(
        (from, to) =>
          admin
            .from('shs_staff_roster')
            .select('id, crm_code, staff_name, branch, role, is_active')
            .order('id', { ascending: true })
            .range(from, to),
        3,
        1000
      ),
      admin.from('products').select('sku, model_name'),
      fetchAllParallel(
        (from, to) =>
          admin
            .from('shs_sales')
            .select('branch, order_date, order_status')
            .gt('amount_paid', 0)
            .order('order_no', { ascending: true })
            .range(from, to),
        10,
        1000
      ),
      fetchAllParallel(
        (from, to) =>
          admin
            .from('shs_aftersales_records')
            .select('aftersales_order_no, sales_order_no, application_date, branch, customer_name, dsa_name, device_sku, old_serial_number, new_serial_number, audit_status, replacement_status')
            .order('id', { ascending: true })
            .range(from, to),
        2,
        1000
      ),
    ]);

  const hasLiveCrmCustody = Boolean(crmLiveCustody && crmLiveCustody.devices.length > 0);

  if (!hasLiveCrmCustody && movements.length === 0) {
    return {
      hasLiveData: false,
      asOfIso: gzConfig ? resolveGroundZeroCutoffIso(gzConfig) : null,
      summaries: [],
      detailsByBranch: {},
      excludedStock: {
        total_excluded_units: 0,
        total_excluded_accessories: 0,
        closed_branches: [],
        inactive_staff: [],
      },
    };
  }

  const productNames = new Map<string, string>();
  for (const p of prodsRes.data || []) {
    if (p.sku && p.model_name) {
      productNames.set(canonicalizeSku(p.sku), p.model_name);
    }
  }

  const rosterById = new Map<string, any>();
  const rosterByNameBranch = new Map<string, any>();
  for (const r of roster) {
    if (r.crm_code) rosterById.set(r.crm_code, r);
    rosterById.set(`ROSTER:${r.id}`, r);
    const nb = `${normStr(r.staff_name)}:::${normStr(normalizeShsBranchName(r.branch))}`;
    if (!rosterByNameBranch.has(nb) || r.is_active !== false) {
      rosterByNameBranch.set(nb, r);
    }
  }

  // Sales aggregation (total + last 30 days) per canonical branch
  const thirtyDaysAgoMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const salesByBranch = new Map<string, { total: number; last30: number }>();
  for (const s of allPaidSales) {
    const st = String(s.order_status || '').trim().toLowerCase();
    if (st.includes('pending') || st.includes('refund') || st.includes('cancel')) continue;
    const bCanon = canonicalizeGroundZeroBranch(s.branch, s.order_date);
    if (bCanon.isUnclaimed || isHqEntity(bCanon.branch)) continue;
    const prev = salesByBranch.get(bCanon.branch) || { total: 0, last30: 0 };
    prev.total += 1;
    const t = new Date(s.order_date).getTime();
    if (!Number.isNaN(t) && t >= thirtyDaysAgoMs) prev.last30 += 1;
    salesByBranch.set(bCanon.branch, prev);
  }

  // Defective devices per canonical branch
  const defectiveByBranch = new Map<string, DefectiveDeviceRecord[]>();
  for (const a of allAftersales) {
    const audit = String(a.audit_status || '').trim().toLowerCase();
    const repl = String(a.replacement_status || '').trim().toLowerCase();
    if (!audit.includes('approv') || !repl.includes('replac')) continue;
    const oldSn = String(a.old_serial_number || '').trim();
    if (!oldSn || oldSn === '--' || oldSn === 'N/A') continue;
    const bCanon = canonicalizeGroundZeroBranch(a.branch, a.application_date);
    if (bCanon.isUnclaimed || isHqEntity(bCanon.branch)) continue;
    const sku = canonicalizeSku(a.device_sku) || 'DEFECTIVE-SHS';
    const list = defectiveByBranch.get(bCanon.branch) || [];
    list.push({
      old_sn: oldSn,
      new_sn: a.new_serial_number || null,
      aftersales_order_no: a.aftersales_order_no,
      sales_order_no: a.sales_order_no || null,
      sku,
      label: getLiveSkuLabel(sku, productNames),
      branch: bCanon.branch,
      dsa_name: a.dsa_name || 'DSA Agent',
      customer_name: a.customer_name || null,
      swap_date: a.application_date || '',
    });
    defectiveByBranch.set(bCanon.branch, list);
  }

  // Aggregate live holdings per (branch, staffId):
  // PRIMARY SOURCE (Phase 2): Authoritative live Bluetti CRM Custody Snapshot (Inventory Management + Staff Inventory Modal + partsPage).
  // FALLBACK: Replayed `staff_wallet_movements` if live CRM custody has not synced yet.
  interface StaffAccState {
    staffId: string;
    name: string;
    role: 'SCR' | 'TSE' | 'DSA' | 'TRANSIT';
    isStore: boolean;
    isActive: boolean;
    serials: Map<string, { qty: number; sku: string; paygoNo: string | null; allotNo: string; receivedDate: string }>;
    accessories: Map<string, number>;
    rawInboundUnits: number;
    deductedSalesCount: number;
  }

  const branchStaffMap = new Map<string, Map<string, StaffAccState>>();

  if (hasLiveCrmCustody && crmLiveCustody) {
    // Count post-cutoff deducted sales per staffId for reference display
    const salesCountByStaff = new Map<string, number>();
    for (const m of movements) {
      if (m.event_type === 'CRM_SALE' || m.event_type === 'CRM_REPLACEMENT') {
        salesCountByStaff.set(
          m.staff_id,
          (salesCountByStaff.get(m.staff_id) || 0) + Math.abs(Number(m.qty_delta || 0))
        );
      }
    }

    const ensureCrmStaffState = (
      branch: string,
      staffId: string,
      name: string,
      role: 'SCR' | 'TSE' | 'DSA',
      isActive: boolean
    ) => {
      let staffMap = branchStaffMap.get(branch);
      if (!staffMap) {
        staffMap = new Map();
        branchStaffMap.set(branch, staffMap);
      }
      let st = staffMap.get(staffId);
      if (!st) {
        st = {
          staffId,
          name,
          role,
          isStore: false,
          isActive,
          serials: new Map(),
          accessories: new Map(),
          rawInboundUnits: 0,
          deductedSalesCount: salesCountByStaff.get(staffId) || 0,
        };
        staffMap.set(staffId, st);
      }
      return st;
    };

    for (const dev of crmLiveCustody.devices) {
      if (!dev.branch || dev.branch === 'Unclaimed' || isHqEntity(dev.branch)) continue;
      const st = ensureCrmStaffState(
        dev.branch,
        dev.holderCode || dev.holderUid,
        dev.holderName,
        dev.holderRole,
        dev.isHolderActive
      );
      const snKey = dev.sn.trim().toUpperCase();
      st.serials.set(snKey, {
        qty: 1,
        sku: canonicalizeSku(dev.sku) || dev.sku,
        paygoNo: dev.paygoNo || null,
        allotNo: dev.crmTypeName || 'CRM Live Custody',
        receivedDate: dev.receivedDate || crmLiveCustody.syncedAt,
      });
      st.rawInboundUnits += 1;
    }

    for (const acc of crmLiveCustody.accessories) {
      if (!acc.branch || acc.branch === 'Unclaimed' || isHqEntity(acc.branch)) continue;
      const st = ensureCrmStaffState(
        acc.branch,
        acc.holderCode || acc.holderUid,
        acc.holderName,
        acc.holderRole,
        acc.isHolderActive
      );
      const sku = canonicalizeSku(acc.sku) || acc.sku;
      st.accessories.set(sku, (st.accessories.get(sku) || 0) + acc.quantity);
    }
  } else {
    for (const m of movements) {
      const bCanon = canonicalizeGroundZeroBranch(m.branch);
      if (bCanon.isUnclaimed || isHqEntity(bCanon.branch)) continue;
      const branch = bCanon.branch;

      let staffMap = branchStaffMap.get(branch);
      if (!staffMap) {
        staffMap = new Map();
        branchStaffMap.set(branch, staffMap);
      }

      let st = staffMap.get(m.staff_id);
      if (!st) {
        const rosterRec =
          rosterById.get(m.staff_id) ||
          rosterByNameBranch.get(`${normStr(m.staff_name)}:::${normStr(branch)}`);
        const isStore = String(m.staff_id || '').startsWith('BRANCH_STORE:') || m.staff_role === 'BRANCH_STORE';
        const isActive = isStore || rosterRec?.is_active !== false;
        st = {
          staffId: m.staff_id,
          name: isStore ? `${branch} — Branch Store` : rosterRec?.staff_name || m.staff_name,
          role: mapCustodianRole(rosterRec?.role || m.staff_role),
          isStore,
          isActive,
          serials: new Map(),
          accessories: new Map(),
          rawInboundUnits: 0,
          deductedSalesCount: 0,
        };
        staffMap.set(m.staff_id, st);
      }

      const sku = canonicalizeSku(m.sku);
      const delta = Number(m.qty_delta || 0);

      if (m.is_serialized && m.serial_number) {
        const sn = String(m.serial_number).trim().toUpperCase();
        const prev = st.serials.get(sn);
        const refMatch = String(m.source_ref || '').split(':')[1] || m.event_type;
        st.serials.set(sn, {
          qty: (prev?.qty || 0) + delta,
          sku: sku || prev?.sku || 'UNKNOWN',
          paygoNo: prev?.paygoNo || null,
          allotNo: delta > 0 ? refMatch : prev?.allotNo || refMatch,
          receivedDate: delta > 0 ? m.event_at : prev?.receivedDate || m.event_at,
        });
        if (delta > 0) st.rawInboundUnits += delta;
        if (m.event_type === 'CRM_SALE' || m.event_type === 'CRM_REPLACEMENT') {
          st.deductedSalesCount += Math.abs(delta);
        }
      } else if (sku) {
        st.accessories.set(sku, (st.accessories.get(sku) || 0) + delta);
      }
    }
  }

  const allBranches = Array.from(
    new Set([...branchStaffMap.keys(), ...salesByBranch.keys()])
  ).filter((b) => b && b !== 'Other' && b !== 'Unclaimed' && !isHqEntity(b));

  const summaries: BranchStockSummary[] = [];
  const detailsByBranch: Record<string, BranchCustodyInspectorData> = {};
  const excludedClosedBranches: ExcludedBranchStockItem[] = [];
  const excludedInactiveStaff: ExcludedInactiveStaffItem[] = [];

  for (const branch of allBranches) {
    const isClosedBranch = isClosedShsBranch(branch);
    const staffMap = branchStaffMap.get(branch) || new Map<string, StaffAccState>();
    const sales = salesByBranch.get(branch) || { total: 0, last30: 0 };
    const defectives = defectiveByBranch.get(branch) || [];

    let scrHolding = 0;
    let tseHolding = 0;
    let dsaHolding = 0;
    let transitHolding = 0;
    let branchExcludedInactiveUnits = 0;

    const unitsBySkuMap = new Map<string, number>();
    const branchNetAccBySku = new Map<string, number>();
    const custodians: BranchCustodianDetail[] = [];
    const closedCustodians: ExcludedBranchStockItem['custodians'] = [];

    for (const st of staffMap.values()) {
      const activeDevices: CustodianDeviceItem[] = [];
      for (const [sn, info] of st.serials.entries()) {
        if (info.qty > 0) {
          activeDevices.push({
            sn,
            paygo_no: info.paygoNo ?? null,
            sku: info.sku,
            label: getLiveSkuLabel(info.sku, productNames),
            allot_no: info.allotNo,
            received_date: info.receivedDate,
          });
        }
      }
      activeDevices.sort((a, b) => b.received_date.localeCompare(a.received_date));

      const activeAccessories: SkuBreakdownItem[] = [];
      let custodianAccTotal = 0;
      for (const [sku, qty] of st.accessories.entries()) {
        if (qty > 0) {
          activeAccessories.push({
            sku,
            label: getLiveSkuLabel(sku, productNames),
            quantity: qty,
          });
          custodianAccTotal += qty;
        }
      }
      activeAccessories.sort((a, b) => b.quantity - a.quantity);

      const uCount = activeDevices.length;

      // Closed branch: collect all remaining holdings into excludedClosedBranches (keep detailsByBranch navigable)
      if (isClosedBranch) {
        for (const dev of activeDevices) {
          unitsBySkuMap.set(dev.sku, (unitsBySkuMap.get(dev.sku) || 0) + 1);
        }
        for (const [sku, qty] of st.accessories.entries()) {
          branchNetAccBySku.set(sku, (branchNetAccBySku.get(sku) || 0) + qty);
        }
        if (st.role === 'SCR') scrHolding += uCount;
        else if (st.role === 'TSE') tseHolding += uCount;
        else if (st.role === 'TRANSIT') transitHolding += uCount;
        else dsaHolding += uCount;

        if (uCount > 0 || custodianAccTotal > 0) {
          closedCustodians.push({
            name: st.name,
            role: st.role,
            units: uCount,
            accessories: custodianAccTotal,
            is_active: st.isActive,
          });
        }
        if (uCount > 0 || custodianAccTotal > 0 || st.deductedSalesCount > 0) {
          custodians.push({
            name: st.name,
            role: st.role,
            is_active: st.isActive,
            units: uCount,
            raw_inbound_units: st.rawInboundUnits,
            deducted_sales_count: st.deductedSalesCount,
            accessories_count: custodianAccTotal,
            devices: activeDevices,
            accessories: activeAccessories,
          });
        }
        continue;
      }

      // Active branch, INACTIVE (Abnormal) staff: exclude from active totals & list in excludedInactiveStaff
      if (!st.isActive) {
        if (uCount > 0 || custodianAccTotal > 0) {
          branchExcludedInactiveUnits += uCount;
          excludedInactiveStaff.push({
            branch,
            staff_id: st.staffId,
            name: st.name,
            role: st.role,
            units: uCount,
            accessories: custodianAccTotal,
          });
        }
        continue;
      }

      // Active branch, ACTIVE staff: include in live active branch counts
      for (const dev of activeDevices) {
        unitsBySkuMap.set(dev.sku, (unitsBySkuMap.get(dev.sku) || 0) + 1);
      }
      for (const [sku, qty] of st.accessories.entries()) {
        branchNetAccBySku.set(sku, (branchNetAccBySku.get(sku) || 0) + qty);
      }

      if (st.role === 'SCR') scrHolding += uCount;
      else if (st.role === 'TSE') tseHolding += uCount;
      else if (st.role === 'TRANSIT') transitHolding += uCount;
      else dsaHolding += uCount;

      if (uCount > 0 || custodianAccTotal > 0 || st.deductedSalesCount > 0) {
        custodians.push({
          name: st.name,
          role: st.role,
          is_active: true,
          units: uCount,
          raw_inbound_units: st.rawInboundUnits,
          deducted_sales_count: st.deductedSalesCount,
          accessories_count: custodianAccTotal,
          devices: activeDevices,
          accessories: activeAccessories,
        });
      }
    }

    const roleOrder = { SCR: 0, TSE: 1, DSA: 2, TRANSIT: 3 };
    custodians.sort(
      (a, b) =>
        roleOrder[a.role] - roleOrder[b.role] ||
        b.units - a.units ||
        b.accessories_count - a.accessories_count ||
        a.name.localeCompare(b.name)
    );

    const unitsBySku: SkuBreakdownItem[] = Array.from(unitsBySkuMap.entries())
      .filter(([, q]) => q > 0)
      .map(([sku, quantity]) => ({
        sku,
        label: getLiveSkuLabel(sku, productNames),
        quantity,
      }))
      .sort((a, b) => b.quantity - a.quantity);

    const accessoriesBySku: SkuBreakdownItem[] = Array.from(branchNetAccBySku.entries())
      .filter(([, q]) => q > 0)
      .map(([sku, quantity]) => ({
        sku,
        label: getLiveSkuLabel(sku, productNames),
        quantity,
      }))
      .sort((a, b) => b.quantity - a.quantity);

    const totalUnits = scrHolding + tseHolding + dsaHolding + transitHolding;
    const totalAccessories = accessoriesBySku.reduce((sum, item) => sum + item.quantity, 0);

    detailsByBranch[branch] = {
      branch,
      total_units: totalUnits,
      scr_holding: scrHolding,
      tse_holding: tseHolding,
      dsa_holding: dsaHolding,
      transit_holding: transitHolding,
      defective_count: defectives.length,
      defective_devices: defectives,
      accessories_count: totalAccessories,
      total_sales: sales.total,
      custodians,
      units_by_sku: unitsBySku,
      accessories_by_sku: accessoriesBySku,
    };

    if (isClosedBranch) {
      if (totalUnits > 0 || totalAccessories > 0) {
        closedCustodians.sort((a, b) => b.units - a.units || a.name.localeCompare(b.name));
        excludedClosedBranches.push({
          branch,
          units: totalUnits,
          accessories: totalAccessories,
          custodians: closedCustodians,
        });
      }
      continue;
    }

    const dailyRate = sales.last30 > 0 ? sales.last30 / 30 : 0.2;
    const daysLeft = totalUnits > 0 ? Math.round(totalUnits / (dailyRate || 1)) : 0;

    let replenishment_status: 'HEALTHY' | 'LOW_STOCK' | 'CRITICAL' = 'HEALTHY';
    if (totalUnits === 0 || daysLeft < 7) replenishment_status = 'CRITICAL';
    else if (daysLeft < 20 || totalUnits < 15) replenishment_status = 'LOW_STOCK';

    const suggested_replenishment_qty =
      replenishment_status === 'CRITICAL'
        ? Math.max(25, Math.round(dailyRate * 30) - totalUnits)
        : replenishment_status === 'LOW_STOCK'
          ? Math.max(10, Math.round(dailyRate * 21) - totalUnits)
          : 0;

    summaries.push({
      branch,
      is_closed_branch: false,
      excluded_inactive_units: branchExcludedInactiveUnits,
      total_units: totalUnits,
      scr_holding: scrHolding,
      tse_holding: tseHolding,
      dsa_holding: dsaHolding,
      transit_holding: transitHolding,
      defective_count: defectives.length,
      accessories_count: totalAccessories,
      total_sales: sales.total,
      sales_rate_30d: sales.last30,
      days_of_stock_left: daysLeft,
      replenishment_status,
      suggested_replenishment_qty,
      staff_breakdown: custodians
        .filter((c) => c.units > 0 || c.accessories_count > 0)
        .map((c) => ({
          name: c.name,
          role: c.role === 'TRANSIT' ? 'DSA' : c.role,
          units: c.units,
          accessories_count: c.accessories_count,
        })),
    });
  }

  summaries.sort((a, b) => {
    if (b.total_units !== a.total_units) return b.total_units - a.total_units;
    return b.total_sales - a.total_sales;
  });

  excludedClosedBranches.sort((a, b) => b.units - a.units || a.branch.localeCompare(b.branch));
  excludedInactiveStaff.sort((a, b) => b.units - a.units || a.branch.localeCompare(b.branch));

  const totalExcludedUnits =
    excludedClosedBranches.reduce((s, b) => s + b.units, 0) +
    excludedInactiveStaff.reduce((s, st) => s + st.units, 0);
  const totalExcludedAccessories =
    excludedClosedBranches.reduce((s, b) => s + b.accessories, 0) +
    excludedInactiveStaff.reduce((s, st) => s + st.accessories, 0);

  return {
    hasLiveData: true,
    asOfIso: gzConfig ? resolveGroundZeroCutoffIso(gzConfig) : null,
    summaries,
    detailsByBranch,
    excludedStock: {
      total_excluded_units: totalExcludedUnits,
      total_excluded_accessories: totalExcludedAccessories,
      closed_branches: excludedClosedBranches,
      inactive_staff: excludedInactiveStaff,
    },
  };
}

// ============================================================
// PART C: LIVE STOCK AUDIT MOVEMENT SHEET (Ground Zero + Live Ledger)
// ============================================================
function formatDdMmYyyyLocal(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const m = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getFullYear()}`;
}

async function fetchAuditRefMapsInternal(): Promise<{
  productNames: Array<[string, string]>;
  rosterRoles: Array<[string, string]>;
}> {
  const admin = createAdminClient();
  const [roster, prodsRes] = await Promise.all([
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_staff_roster')
          .select('id, crm_code, role')
          .order('id', { ascending: true })
          .range(from, to),
      3,
      1000
    ),
    admin.from('products').select('sku, model_name'),
  ]);
  const productNames: Array<[string, string]> = [];
  for (const p of prodsRes.data || []) {
    if (p.sku && p.model_name) productNames.push([canonicalizeSku(p.sku), p.model_name]);
  }
  const rosterRoles: Array<[string, string]> = [];
  for (const r of roster) {
    if (r.crm_code) rosterRoles.push([r.crm_code, r.role]);
    rosterRoles.push([`ROSTER:${r.id}`, r.role]);
  }
  return { productNames, rosterRoles };
}

const getCachedAuditRefMaps = unstable_cache(
  async () => fetchAuditRefMapsInternal(),
  ['psmi-shs-audit-ref-maps-v1'],
  { revalidate: 300, tags: [SHS_LEDGER_CACHE_TAG] }
);

async function fetchBranchWalletMovementsInternal(branchCanon: string): Promise<any[]> {
  const admin = createAdminClient();
  const isAll = branchCanon.toUpperCase() === 'ALL';
  return fetchAllParallel(
    (from, to) => {
      let q = admin
        .from('staff_wallet_movements')
        .select(
          'staff_id, staff_name, staff_role, branch, sku, is_serialized, serial_number, qty_delta, event_type, source_ref, counterparty, event_at'
        )
        .order('event_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      if (!isAll) {
        q = q.ilike('branch', branchCanon);
      }
      return q;
    },
    isAll ? 8 : 2,
    1000
  );
}

const getCachedSingleBranchMovements = unstable_cache(
  async (branchCanon: string) => fetchBranchWalletMovementsInternal(branchCanon),
  ['psmi-shs-audit-branch-moves-v1'],
  { revalidate: 120, tags: [SHS_LEDGER_CACHE_TAG] }
);

export async function buildLiveStockAuditSheet(params: {
  branch?: string;
  mode?: 'DAILY' | 'WEEKLY';
  targetDate?: string;
}): Promise<StockMovementSheetData> {
  const rawBranch = (params.branch || 'Maraba').trim();
  const isAllBranches = rawBranch.toUpperCase() === 'ALL';
  const targetCanon = isAllBranches
    ? 'ALL'
    : canonicalizeGroundZeroBranch(rawBranch).branch || rawBranch;
  const mode = params.mode || 'DAILY';

  // Per-branch Vercel Data Cache (120s TTL, ~80 KB per branch) so switching dates/modes is instant!
  const [movements, refMaps] = await Promise.all([
    isAllBranches
      ? fetchBranchWalletMovementsInternal('ALL')
      : getCachedSingleBranchMovements(targetCanon).catch(() =>
        fetchBranchWalletMovementsInternal(targetCanon)
      ),
    getCachedAuditRefMaps().catch(() => fetchAuditRefMapsInternal()),
  ]);

  const productNames = new Map<string, string>(refMaps.productNames);
  const rosterRoleById = new Map<string, string>(refMaps.rosterRoles);

  // Filter out HQ / Unclaimed if viewing ALL branches
  const scopedMoves = movements.filter((m) => {
    const bCanon = canonicalizeGroundZeroBranch(m.branch);
    if (bCanon.isUnclaimed || isHqEntity(bCanon.branch)) return false;
    if (!isAllBranches && bCanon.branch.toLowerCase() !== targetCanon.toLowerCase()) return false;
    return true;
  });

  // Collect active dates from post-opening events (grouped by transaction ref so counts are distinct orders)
  const dateEventRefs = new Map<string, { transfers: Set<string>; sales: Set<string> }>();
  const getMoveDateOnly = (eventAt?: string | null): string => {
    const raw = String(eventAt || '').trim();
    const m = raw.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
  };
  const extractRefKey = (m: any): { refNo: string; isSale: boolean } => {
    const parts = String(m.source_ref || '').split(':');
    const refNo = parts[1] || m.source_ref || m.event_at;
    const isSale = m.event_type === 'CRM_SALE' || m.event_type === 'CRM_REPLACEMENT';
    return { refNo, isSale };
  };

  let openingDateFallback = new Date().toISOString().slice(0, 10);
  for (const m of scopedMoves) {
    const dOnly = getMoveDateOnly(m.event_at);
    if (m.event_type === 'GROUND_ZERO_OPENING') {
      openingDateFallback = dOnly;
      continue;
    }
    let entry = dateEventRefs.get(dOnly);
    if (!entry) {
      entry = { transfers: new Set(), sales: new Set() };
      dateEventRefs.set(dOnly, entry);
    }
    const { refNo, isSale } = extractRefKey(m);
    if (isSale) entry.sales.add(refNo);
    else entry.transfers.add(refNo);
  }

  const availableDates = Array.from(dateEventRefs.keys()).sort((a, b) => b.localeCompare(a));
  if (availableDates.length === 0) {
    availableDates.push(openingDateFallback);
  }

  const dateActivities: DateActivityItem[] = availableDates.slice(0, 60).map((d) => {
    const c = dateEventRefs.get(d);
    const transfersCount = c?.transfers.size || 0;
    const salesCount = c?.sales.size || 0;
    return {
      date: d,
      transfersCount,
      salesCount,
      totalEvents: transfersCount + salesCount,
    };
  });

  const chosenDate =
    params.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(params.targetDate)
      ? params.targetDate
      : availableDates[0];

  let startDate = chosenDate;
  const endDate = chosenDate;
  if (mode === 'WEEKLY') {
    const dObj = new Date(`${chosenDate}T00:00:00Z`);
    if (!Number.isNaN(dObj.getTime())) {
      startDate = new Date(dObj.getTime() - 6 * 86400 * 1000).toISOString().slice(0, 10);
    }
  }

  // Exact role-aware state matching buildLiveBranchLedgerSnapshot():
  // - Serialized: tracked per (staffId, sn) holding latest sku + role + net qty (guarantees 100% match with Branch Stock Records)
  // - Accessories (non-serialized): tracked per (sku, role) summing exact deltas across branch wallets
  const allSkus = new Set<string>();
  const serialNetByStaffSn = new Map<
    string,
    { role: 'SCR' | 'TSE' | 'DSA'; sku: string; qty: number }
  >();
  const accBySkuRole = new Map<string, { scr: number; tse: number; dsa: number }>();

  const resolveMoveRole = (m: any): 'SCR' | 'TSE' | 'DSA' => {
    const isStore =
      String(m.staff_id || '').startsWith('BRANCH_STORE:') || m.staff_role === 'BRANCH_STORE';
    if (isStore) return 'SCR';
    const mapped = mapCustodianRole(rosterRoleById.get(m.staff_id) || m.staff_role);
    return mapped === 'TRANSIT' ? 'DSA' : mapped;
  };

  const applyMoveToState = (m: any) => {
    const rawSku = canonicalizeSku(m.sku);
    const role = resolveMoveRole(m);
    const delta = Number(m.qty_delta || 0);

    if (m.is_serialized && m.serial_number) {
      const sn = String(m.serial_number).trim().toUpperCase();
      const key = `${m.staff_id}:::${sn}`;
      const prev = serialNetByStaffSn.get(key);
      const effSku = rawSku || prev?.sku || 'UNKNOWN';
      allSkus.add(effSku);
      serialNetByStaffSn.set(key, {
        role,
        sku: effSku,
        qty: (prev?.qty || 0) + delta,
      });
    } else if (rawSku) {
      allSkus.add(rawSku);
      let bal = accBySkuRole.get(rawSku);
      if (!bal) {
        bal = { scr: 0, tse: 0, dsa: 0 };
        accBySkuRole.set(rawSku, bal);
      }
      if (role === 'SCR') bal.scr += delta;
      else if (role === 'TSE') bal.tse += delta;
      else bal.dsa += delta;
    }
  };

  const readCurrentRoleBalances = (): Map<string, { scr: number; tse: number; dsa: number }> => {
    const snap = new Map<string, { scr: number; tse: number; dsa: number }>();
    const addRoleBal = (sku: string, scr: number, tse: number, dsa: number) => {
      const prev = snap.get(sku) || { scr: 0, tse: 0, dsa: 0 };
      snap.set(sku, {
        scr: prev.scr + scr,
        tse: prev.tse + tse,
        dsa: prev.dsa + dsa,
      });
    };

    // 1. Sum serialized holdings (exact parity with buildLiveBranchLedgerSnapshot)
    for (const entry of serialNetByStaffSn.values()) {
      if (entry.qty > 0) {
        if (entry.role === 'SCR') addRoleBal(entry.sku, entry.qty, 0, 0);
        else if (entry.role === 'TSE') addRoleBal(entry.sku, 0, entry.qty, 0);
        else addRoleBal(entry.sku, 0, 0, entry.qty);
      }
    }

    // 2. Sum non-serialized accessory holdings (exact net branch parity with buildLiveBranchLedgerSnapshot)
    for (const [sku, b] of accBySkuRole.entries()) {
      const total = Math.max(0, b.scr + b.tse + b.dsa);
      const scr = Math.max(0, b.scr);
      const tse = Math.max(0, b.tse);
      const dsa = Math.max(0, b.dsa);
      if (scr + tse + dsa === total) {
        addRoleBal(sku, scr, tse, dsa);
      } else {
        const cappedScr = Math.min(scr, total);
        const rem1 = Math.max(0, total - cappedScr);
        const cappedTse = Math.min(tse, rem1);
        const cappedDsa = Math.max(0, rem1 - cappedTse);
        addRoleBal(sku, cappedScr, cappedTse, cappedDsa);
      }
    }

    return snap;
  };

  // Phase 1: Apply Ground Zero Opening + all movements strictly BEFORE startDate
  const windowMoves: any[] = [];
  for (const m of scopedMoves) {
    if (m.event_type === 'GROUND_ZERO_OPENING') {
      applyMoveToState(m);
      continue;
    }
    const dOnly = getMoveDateOnly(m.event_at);
    if (dOnly < startDate) {
      applyMoveToState(m);
    } else if (dOnly >= startDate && dOnly <= endDate) {
      windowMoves.push(m);
    }
  }

  const openingBalances = readCurrentRoleBalances();

  // Phase 2: Group window movements into logical event columns & apply to state
  interface ColumnAccumulator {
    id: string;
    timestamp: string;
    dateOnly: string;
    referenceNo: string;
    eventTypes: Set<string>;
    inStaff: string | null;
    inRole: 'SCR' | 'TSE' | 'DSA' | null;
    outStaff: string | null;
    outRole: 'SCR' | 'TSE' | 'DSA' | null;
    counterparty: string;
    skuQuantities: Map<string, number>;
    hasIn: boolean;
    hasOut: boolean;
  }

  const colMap = new Map<string, ColumnAccumulator>();

  for (const m of windowMoves) {
    applyMoveToState(m);
    const sku = canonicalizeSku(m.sku);
    if (!sku || sku === 'UNKNOWN') continue;

    const dOnly = getMoveDateOnly(m.event_at);
    const { refNo, isSale } = extractRefKey(m);
    const colId = isSale
      ? `SALE_${refNo}`
      : m.event_type.startsWith('CRM_TR')
        ? `TR_${refNo}`
        : `SCAN_${refNo}`;

    let acc = colMap.get(colId);
    if (!acc) {
      acc = {
        id: colId,
        timestamp: m.event_at,
        dateOnly: dOnly,
        referenceNo: refNo,
        eventTypes: new Set(),
        inStaff: null,
        inRole: null,
        outStaff: null,
        outRole: null,
        counterparty: String(m.counterparty || m.staff_name || '').trim(),
        skuQuantities: new Map(),
        hasIn: false,
        hasOut: false,
      };
      colMap.set(colId, acc);
    }

    acc.eventTypes.add(m.event_type);
    const role = resolveMoveRole(m);
    const delta = Number(m.qty_delta || 0);
    if (delta > 0) {
      acc.hasIn = true;
      acc.inStaff = m.staff_name;
      acc.inRole = role;
      acc.skuQuantities.set(sku, (acc.skuQuantities.get(sku) || 0) + delta);
    } else if (delta < 0) {
      acc.hasOut = true;
      acc.outStaff = m.staff_name;
      acc.outRole = role;
      // For internal transfers within the same branch (both hasIn and hasOut), avoid double-counting qty
      if (isSale || !acc.eventTypes.has('CRM_TRANSFER_IN')) {
        acc.skuQuantities.set(sku, (acc.skuQuantities.get(sku) || 0) + Math.abs(delta));
      }
    }
  }

  // Recompute clean per-SKU positive event qty for columns that had BOTH CRM_TRANSFER_IN & CRM_TRANSFER_OUT
  const colInSkuQty = new Map<string, Map<string, number>>();
  for (const m of windowMoves) {
    const sku = canonicalizeSku(m.sku);
    if (!sku || sku === 'UNKNOWN') continue;
    const { refNo, isSale } = extractRefKey(m);
    const colId = isSale
      ? `SALE_${refNo}`
      : m.event_type.startsWith('CRM_TR')
        ? `TR_${refNo}`
        : `SCAN_${refNo}`;
    const delta = Number(m.qty_delta || 0);
    if (delta > 0) {
      let sm = colInSkuQty.get(colId);
      if (!sm) {
        sm = new Map();
        colInSkuQty.set(colId, sm);
      }
      sm.set(sku, (sm.get(sku) || 0) + delta);
    }
  }

  const closingBalances = readCurrentRoleBalances();

  const columns: StockMovementColumn[] = [];
  const columnQuantitiesBySku = new Map<string, Map<string, number>>();

  const sortedCols = Array.from(colMap.values()).sort((a, b) =>
    a.timestamp.localeCompare(b.timestamp)
  );

  for (const c of sortedCols) {
    // If a transfer had both debit & credit inside the same branch, use the inbound side qty cleanly
    const effectiveSkuMap =
      c.hasIn && c.hasOut && colInSkuQty.has(c.id) ? colInSkuQty.get(c.id)! : c.skuQuantities;

    let colType: MovementEventType = 'INTERNAL_TRANSFER';
    let headerLabel = c.referenceNo;
    let subLabel = `${c.referenceNo} • ${formatDdMmYyyyLocal(c.dateOnly)}`;

    if (c.eventTypes.has('CRM_SALE') || c.eventTypes.has('CRM_REPLACEMENT')) {
      colType = 'SALE';
      headerLabel = c.eventTypes.has('CRM_REPLACEMENT')
        ? `Repl_${c.referenceNo}`
        : `Sold_${c.referenceNo}`;
      subLabel = `${c.outStaff || c.counterparty} • ${formatDdMmYyyyLocal(c.dateOnly)}`;
    } else if (c.hasIn && !c.hasOut) {
      colType = 'HQ_INBOUND';
      headerLabel = `Inbound; ${c.referenceNo}`;
      subLabel = `From ${c.counterparty || 'HQ'} → ${c.inStaff || 'Store'}`;
    } else if (c.hasOut && !c.hasIn) {
      colType = 'INTERNAL_TRANSFER';
      headerLabel = `Sent Out; ${c.counterparty || c.referenceNo}`;
      subLabel = `${c.referenceNo} • ${formatDdMmYyyyLocal(c.dateOnly)}`;
    } else {
      // Internal same-branch transfer
      if (c.inRole === 'DSA') {
        colType = 'SENT_TO_DSA';
        headerLabel = `Sent to DSA; ${c.inStaff || ''}`;
        subLabel = `From ${c.outRole || 'SCR'}: ${c.outStaff || ''} (${c.referenceNo})`;
      } else if (c.inRole === 'TSE') {
        colType = 'SENT_TO_TSE';
        headerLabel = `Sent to TSE; ${c.inStaff || ''}`;
        subLabel = `From ${c.outRole || 'SCR'}: ${c.outStaff || ''} (${c.referenceNo})`;
      } else {
        colType = 'RETURNED_TO_SCR';
        headerLabel = `Returned to SCR; ${c.outStaff || ''}`;
        subLabel = `To SCR: ${c.inStaff || 'Store'} (${c.referenceNo})`;
      }
    }

    const quantitiesObj: Record<string, number> = {};
    for (const [sku, q] of effectiveSkuMap.entries()) {
      if (q <= 0) continue;
      quantitiesObj[sku] = q;
      if (!columnQuantitiesBySku.has(sku)) columnQuantitiesBySku.set(sku, new Map());
      columnQuantitiesBySku.get(sku)!.set(c.id, q);
    }

    columns.push({
      id: c.id,
      timestamp: c.timestamp,
      dateOnly: c.dateOnly,
      type: colType,
      headerLabel,
      subLabel,
      referenceNo: c.referenceNo,
      counterparty: c.inStaff || c.outStaff || c.counterparty,
      quantitiesBySku: quantitiesObj,
    });
  }

  const rows: StockMovementRow[] = [];
  for (const sku of allSkus) {
    const open = openingBalances.get(sku) || { scr: 0, tse: 0, dsa: 0 };
    const close = closingBalances.get(sku) || { scr: 0, tse: 0, dsa: 0 };

    const scrOpen = open.scr;
    const tseOpen = open.tse;
    const dsaOpen = open.dsa;
    const fieldOpen = tseOpen + dsaOpen;
    const branchOpen = scrOpen + fieldOpen;

    const scrClose = close.scr;
    const tseClose = close.tse;
    const dsaClose = close.dsa;
    const fieldClose = tseClose + dsaClose;
    const branchClose = scrClose + fieldClose;

    const evMap = columnQuantitiesBySku.get(sku);
    const eventQuantities: Record<string, number> = {};
    let hasMovementInWindow = false;
    if (evMap) {
      for (const [colId, q] of evMap.entries()) {
        eventQuantities[colId] = q;
        if (q > 0) hasMovementInWindow = true;
      }
    }

    if (branchOpen === 0 && branchClose === 0 && !hasMovementInWindow) continue;

    rows.push({
      sku,
      label: getLiveSkuLabel(sku, productNames),
      category: isAccessorySku(sku) ? 'ACCESSORY' : 'SHS',
      hasMovementInWindow,
      branch_opening_total: branchOpen,
      scr_opening: scrOpen,
      tse_opening: tseOpen,
      dsa_opening: dsaOpen,
      field_opening: fieldOpen,
      eventQuantities,
      scr_closing: scrClose,
      tse_closing: tseClose,
      dsa_closing: dsaClose,
      field_closing: fieldClose,
      branch_closing_total: branchClose,
    });
  }

  rows.sort((a, b) => {
    if (a.category !== b.category) return a.category === 'SHS' ? -1 : 1;
    if (a.hasMovementInWindow !== b.hasMovementInWindow) return a.hasMovementInWindow ? -1 : 1;
    if (b.branch_closing_total !== a.branch_closing_total) {
      return b.branch_closing_total - a.branch_closing_total;
    }
    return b.branch_opening_total - a.branch_opening_total;
  });

  const shsRows = rows.filter((r) => r.category === 'SHS');
  const accRows = rows.filter((r) => r.category === 'ACCESSORY');
  const sumBy = (list: StockMovementRow[], fn: (r: StockMovementRow) => number) =>
    list.reduce((acc, r) => acc + fn(r), 0);

  return {
    branch: targetCanon,
    mode,
    startDate,
    endDate,
    availableDates: availableDates.slice(0, 90),
    dateActivities,
    columns,
    rows,
    totals: {
      branch_opening_shs: sumBy(shsRows, (r) => r.branch_opening_total),
      scr_opening_shs: sumBy(shsRows, (r) => r.scr_opening),
      field_opening_shs: sumBy(shsRows, (r) => r.field_opening),
      scr_closing_shs: sumBy(shsRows, (r) => r.scr_closing),
      tse_closing_shs: sumBy(shsRows, (r) => r.tse_closing),
      dsa_closing_shs: sumBy(shsRows, (r) => r.dsa_closing),
      field_closing_shs: sumBy(shsRows, (r) => r.field_closing),
      branch_closing_shs: sumBy(shsRows, (r) => r.branch_closing_total),
      branch_opening_acc: sumBy(accRows, (r) => r.branch_opening_total),
      scr_opening_acc: sumBy(accRows, (r) => r.scr_opening),
      field_opening_acc: sumBy(accRows, (r) => r.field_opening),
      scr_closing_acc: sumBy(accRows, (r) => r.scr_closing),
      field_closing_acc: sumBy(accRows, (r) => r.field_closing),
      branch_closing_acc: sumBy(accRows, (r) => r.branch_closing_total),
    },
  };
}

// ============================================================
// PART D: FAST CACHED HQ OUTBOUNDS LOG (Replaces post_cutoff_orders.json & 140-query index)
// ============================================================
async function computeHqOutboundsLogInternal(): Promise<{
  recordedOutbounds: BranchOutboundRecord[];
  pendingOrIssueOutbounds: BranchOutboundRecord[];
  branchLastSent: BranchLastOutboundSummary[];
}> {
  const admin = createAdminClient();
  const [hqTransfers, roster, psmiTxnsRes] = await Promise.all([
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_transfers')
          .select('allot_no, allot_time, allot_status, sender, receiver, to_branch, is_from_hq, psmi_sync_status')
          .eq('is_from_hq', true)
          .order('allot_time', { ascending: false })
          .order('allot_no', { ascending: true })
          .range(from, to),
      2,
      1000
    ),
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_staff_roster')
          .select('staff_name, branch, is_active')
          .order('id', { ascending: true })
          .range(from, to),
      3,
      1000
    ),
    admin.from('transactions').select('notes').eq('type', 'OUTBOUND'),
  ]);

  const validHq = hqTransfers.filter((t) => {
    const st = String(t.allot_status || '').trim().toLowerCase();
    return st === 'inbound completed';
  });

  // Paginate items per chunk of 30 orders in 1 parallel wave (cannot hit PostgREST 1,000-row cap)
  const itemsByAllot = new Map<
    string,
    { units: number; parts: number; skuCounts: Map<string, number>; seenSns: Set<string> }
  >();
  const allotNos = validHq.map((t) => String(t.allot_no).trim()).filter(Boolean);
  const chunks: string[][] = [];
  for (let i = 0; i < allotNos.length; i += 30) {
    chunks.push(allotNos.slice(i, i + 30));
  }
  for (let i = 0; i < chunks.length; i += 8) {
    const group = chunks.slice(i, i + 8);
    const results = await Promise.all(
      group.map((chunk) =>
        fetchAllParallel(
          (from, to) =>
            admin
              .from('shs_transfer_items')
              .select('allot_no, is_serialized, serial_number, sku, quantity, status')
              .in('allot_no', chunk)
              .order('id', { ascending: true })
              .range(from, to),
          1,
          1000
        )
      )
    );
    for (const rows of results) {
      for (const it of rows) {
        const st = String(it.status || '').trim().toLowerCase();
        if (st === 'draft' || st === 'reject inventory entry' || st === 'rejected') continue;
        const aNo = String(it.allot_no || '').trim();
        let b = itemsByAllot.get(aNo);
        if (!b) {
          b = { units: 0, parts: 0, skuCounts: new Map(), seenSns: new Set() };
          itemsByAllot.set(aNo, b);
        }
        const sku = canonicalizeSku(it.sku);
        const qty = Math.max(1, Number(it.quantity) || 1);
        if (it.is_serialized) {
          const snKey = String(it.serial_number || '').trim().toUpperCase();
          if (snKey && b.seenSns.has(snKey)) continue;
          if (snKey) b.seenSns.add(snKey);
          b.units += 1;
          if (sku) b.skuCounts.set(sku, (b.skuCounts.get(sku) || 0) + 1);
        } else {
          b.parts += qty;
          if (sku) b.skuCounts.set(sku, (b.skuCounts.get(sku) || 0) + qty);
        }
      }
    }
  }

  const staffBranch = new Map<string, string>();
  for (const r of roster) {
    const nk = normStr(r.staff_name);
    if (!nk) continue;
    const c = canonicalizeGroundZeroBranch(r.branch);
    if (!c.isUnclaimed && (!staffBranch.has(nk) || r.is_active)) {
      staffBranch.set(nk, c.branch);
    }
  }

  const txnNotes = (psmiTxnsRes.data || []).map((t: any) => String(t.notes || ''));
  const allHqOutbounds: BranchOutboundRecord[] = [];
  const branchSummaryMap = new Map<string, BranchLastOutboundSummary>();

  for (const o of validHq) {
    const allotNo = String(o.allot_no || '').trim();
    const allotTime = String(o.allot_time || '').trim();
    const senderRaw = String(o.sender || 'Central Warehouse').trim();
    const receiverRaw = String(o.receiver || '').trim();
    // Show ALL transfers from HQ to any branch — INCLUDING Lagos HQ recipients (skip only Central Warehouse self-transfers)
    if (normStr(receiverRaw).includes('central warehouse')) continue;

    const rawToLower = normStr(o.to_branch);
    let toBranch: string;
    if (rawToLower === 'lagos hq' || rawToLower.includes('lagos hq')) {
      toBranch = 'Lagos HQ';
    } else {
      const toCanon = canonicalizeGroundZeroBranch(o.to_branch, allotTime);
      toBranch = !toCanon.isUnclaimed
        ? toCanon.branch
        : staffBranch.get(normStr(receiverRaw)) || 'Other';
    }

    const itemStats = itemsByAllot.get(allotNo);
    // Filter out legacy-only HQ dispatches (e.g. single P-100 / P-200 / E-60 with zero New SHS, AC180, or accessories)
    if (itemStats && itemStats.skuCounts.size > 0 && !isEligibleHqOutboundTransfer(itemStats.skuCounts.keys())) {
      continue;
    }

    const unitsCount = itemStats?.units || 0;
    const partsCount = itemStats?.parts || 0;
    const skuSummary = itemStats
      ? Array.from(itemStats.skuCounts.entries())
        .slice(0, 3)
        .map(([sku, q]) => `${sku} (×${q})`)
        .join(', ')
      : '';

    const isPostCutoff = allotTime >= '2026-09-29';
    const syncStatus = String(o.psmi_sync_status || '').trim().toUpperCase();
    const alreadyDispatched =
      txnNotes.some((n) => n.includes(allotNo)) ||
      syncStatus === 'SYNCED' ||
      syncStatus === 'ALREADY_DISPATCHED' ||
      syncStatus === 'PASSTHROUGH_SKIPPED';
    const isUnmappedBranch = !toBranch || toBranch === 'Other';
    const isEmptyOrder = unitsCount === 0 && partsCount === 0;
    const hasIssue = isUnmappedBranch || isEmptyOrder;

    let issueReason: string | null = null;
    if (isUnmappedBranch) {
      issueReason = `Recipient "${receiverRaw}" is not mapped to a branch in the staff roster`;
    } else if (isEmptyOrder) {
      issueReason = 'Allotment order contains 0 units and 0 accessories';
    }

    let status: BranchOutboundRecord['status'] = 'RECORDED_HISTORICAL';
    if (hasIssue && isPostCutoff) status = 'ISSUE_NEEDS_REVIEW';
    else if (alreadyDispatched) status = 'RECORDED_SYNCED';
    else if (isPostCutoff) status = 'PENDING_PROCESS';

    const formattedDate = formatDdMmYyyyLocal(allotTime);
    allHqOutbounds.push({
      allot_no: allotNo,
      allot_time: allotTime,
      formatted_date: formattedDate,
      sender: senderRaw,
      receiver: receiverRaw,
      to_branch: toBranch,
      units_count: unitsCount,
      parts_count: partsCount,
      sku_summary: skuSummary || 'Standard SHS Shipment',
      is_post_cutoff: isPostCutoff,
      alreadyDispatched,
      hasIssue,
      issueReason,
      status,
    });

    if (toBranch && toBranch !== 'Other') {
      const existing = branchSummaryMap.get(toBranch);
      if (!existing) {
        branchSummaryMap.set(toBranch, {
          branch: toBranch,
          last_allot_no: allotNo,
          last_allot_time: allotTime,
          last_formatted_date: formattedDate,
          last_receiver: receiverRaw,
          last_units: unitsCount,
          last_parts: partsCount,
          total_shipments: 1,
          total_units_sent: unitsCount,
          total_parts_sent: partsCount,
        });
      } else {
        existing.total_shipments += 1;
        existing.total_units_sent += unitsCount;
        existing.total_parts_sent += partsCount;
      }
    }
  }

  return {
    recordedOutbounds: allHqOutbounds.filter((o) => !o.hasIssue),
    pendingOrIssueOutbounds: allHqOutbounds.filter(
      (o) => (o.is_post_cutoff && !o.alreadyDispatched) || (o.hasIssue && o.is_post_cutoff)
    ),
    branchLastSent: Array.from(branchSummaryMap.values()).sort((a, b) =>
      b.last_allot_time.localeCompare(a.last_allot_time)
    ),
  };
}

async function loadOrComputeHqOutboundsLog() {
  const persisted = await readCloudSnapshot<{
    recordedOutbounds: BranchOutboundRecord[];
    pendingOrIssueOutbounds: BranchOutboundRecord[];
    branchLastSent: BranchLastOutboundSummary[];
  }>(CLOUD_SNAPSHOT_KEYS.HQ_OUTBOUNDS_LOG);
  if (persisted && Array.isArray(persisted.recordedOutbounds)) {
    return persisted;
  }
  const fresh = await computeHqOutboundsLogInternal();
  await writeCloudSnapshot(CLOUD_SNAPSHOT_KEYS.HQ_OUTBOUNDS_LOG, fresh);
  return fresh;
}

const getCachedHqOutboundsLogInternal = unstable_cache(
  async () => loadOrComputeHqOutboundsLog(),
  ['psmi-shs-hq-outbounds-log-v2'],
  { revalidate: 120, tags: [SHS_LEDGER_CACHE_TAG] }
);

export async function getCachedHqOutboundsLog(opts?: { forceFresh?: boolean }) {
  if (opts?.forceFresh) {
    const fresh = await computeHqOutboundsLogInternal();
    await writeCloudSnapshot(CLOUD_SNAPSHOT_KEYS.HQ_OUTBOUNDS_LOG, fresh);
    return fresh;
  }
  return getCachedHqOutboundsLogInternal().catch(() => loadOrComputeHqOutboundsLog());
}

// ============================================================
// PART E: FAST CACHED ANALYTICS AGGREGATES (Compact < 80 KB payload!)
// ============================================================
export interface CachedAnalyticsAggregates {
  /** Weekly buckets keyed by `${branch}|||${weekMonday}` */
  weeklyByBranch: Array<{
    branch: string;
    week: string;
    hqInboundUnits: number;
    dispatchedToDsaUnits: number;
    verifiedSalesCount: number;
  }>;
  /** Sold SKU counts keyed by `${branch}|||${sku}` */
  soldSkuByBranch: Array<{
    branch: string;
    sku: string;
    category: 'SHS' | 'ACCESSORY';
    soldCount: number;
  }>;
  /** Paid sales count per `${branch}|||${agentNorm}` */
  salesByBranchAgent: Array<{
    branch: string;
    agentNorm: string;
    count: number;
  }>;
}

async function computeAnalyticsAggregatesInternal(): Promise<CachedAnalyticsAggregates> {
  const admin = createAdminClient();
  const seventyDaysAgoIso = new Date(Date.now() - 75 * 86400 * 1000).toISOString();

  // Embed PostgREST SQL count of serialized items directly on `shs_transfers` (3 queries vs 240+!)
  const [recentTransfers, allPaidSales, roster] = await Promise.all([
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_transfers')
          .select(
            'allot_no, allot_time, allot_status, sender, receiver, from_branch, to_branch, is_from_hq, shs_transfer_items(count)'
          )
          .gte('allot_time', seventyDaysAgoIso)
          .eq('shs_transfer_items.is_serialized', true)
          .order('allot_no', { ascending: true })
          .range(from, to),
      5,
      1000
    ),
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_sales')
          .select('order_date, branch, dsa_name, commission_name, product_detail, order_status')
          .gt('amount_paid', 0)
          .order('order_no', { ascending: true })
          .range(from, to),
      10,
      1000
    ),
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_staff_roster')
          .select('staff_name, branch, role, is_active')
          .order('id', { ascending: true })
          .range(from, to),
      3,
      1000
    ),
  ]);

  const staffBranch = new Map<string, string>();
  const staffRole = new Map<string, string>();
  for (const r of roster) {
    const nk = normStr(r.staff_name);
    if (!nk) continue;
    const c = canonicalizeGroundZeroBranch(r.branch);
    if (!c.isUnclaimed && (!staffBranch.has(nk) || r.is_active)) {
      staffBranch.set(nk, c.branch);
      staffRole.set(nk, String(r.role || 'DSA').toUpperCase());
    }
  }

  const validRecentTransfers = recentTransfers.filter((t) => {
    const st = String(t.allot_status || '').trim().toLowerCase();
    return st !== 'draft' && st !== 'reject inventory entry' && st !== 'rejected';
  });

  const toWeekKey = (dateStr: string): string | null => {
    const dOnly = String(dateStr || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dOnly)) return null;
    const d = new Date(`${dOnly}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return null;
    const day = d.getUTCDay();
    const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff));
    return monday.toISOString().slice(0, 10);
  };

  const weekMap = new Map<
    string,
    { branch: string; week: string; hqInboundUnits: number; dispatchedToDsaUnits: number; verifiedSalesCount: number }
  >();
  const bumpWeek = (branch: string, week: string) => {
    const k = `${branch}|||${week}`;
    let entry = weekMap.get(k);
    if (!entry) {
      entry = { branch, week, hqInboundUnits: 0, dispatchedToDsaUnits: 0, verifiedSalesCount: 0 };
      weekMap.set(k, entry);
    }
    return entry;
  };

  for (const tr of validRecentTransfers) {
    const uCount = Number(tr.shs_transfer_items?.[0]?.count || 0);
    if (uCount === 0) continue;
    const wk = toWeekKey(tr.allot_time);
    if (!wk) continue;

    const sIsHq = Boolean(tr.is_from_hq) || isHqEntity(tr.sender) || isHqEntity(tr.from_branch);
    const rIsHq = isHqEntity(tr.receiver) || isHqEntity(tr.to_branch);
    if (rIsHq) continue;

    const toCanon = canonicalizeGroundZeroBranch(tr.to_branch, tr.allot_time);
    const rBranch = !toCanon.isUnclaimed
      ? toCanon.branch
      : staffBranch.get(normStr(tr.receiver)) || '';
    if (!rBranch || isHqEntity(rBranch)) continue;

    if (sIsHq) {
      bumpWeek(rBranch, wk).hqInboundUnits += uCount;
    } else {
      const rRole = staffRole.get(normStr(tr.receiver)) || 'DSA';
      if (rRole.includes('DSA') || rRole.includes('TSE')) {
        bumpWeek(rBranch, wk).dispatchedToDsaUnits += uCount;
      }
    }
  }

  const skuSoldMap = new Map<
    string,
    { branch: string; sku: string; category: 'SHS' | 'ACCESSORY'; soldCount: number }
  >();
  const agentSalesMap = new Map<string, { branch: string; agentNorm: string; count: number }>();

  for (const s of allPaidSales) {
    const st = String(s.order_status || '').trim().toLowerCase();
    if (st.includes('pending') || st.includes('refund') || st.includes('cancel')) continue;

    const bCanon = canonicalizeGroundZeroBranch(s.branch, s.order_date);
    const agentNorm = normStr(s.commission_name || s.dsa_name);
    const branch = !bCanon.isUnclaimed
      ? bCanon.branch
      : staffBranch.get(agentNorm) || '';
    if (!branch || isHqEntity(branch)) continue;

    if (s.order_date && s.order_date >= seventyDaysAgoIso) {
      const wk = toWeekKey(s.order_date);
      if (wk) bumpWeek(branch, wk).verifiedSalesCount += 1;
    }

    if (agentNorm && agentNorm !== 'direct / branch sale') {
      const ak = `${branch}|||${agentNorm}`;
      const prevA = agentSalesMap.get(ak);
      if (prevA) prevA.count += 1;
      else agentSalesMap.set(ak, { branch, agentNorm, count: 1 });
    }

    if (s.product_detail) {
      const parsed = parseSaleProductDetail(s.product_detail);
      if (parsed.primaryUnitSku) {
        const sk = `${branch}|||${parsed.primaryUnitSku}`;
        const prev = skuSoldMap.get(sk);
        if (prev) prev.soldCount += 1;
        else
          skuSoldMap.set(sk, {
            branch,
            sku: parsed.primaryUnitSku,
            category: 'SHS',
            soldCount: 1,
          });
      }
      for (const acc of parsed.accessories) {
        const sk = `${branch}|||${acc.sku}`;
        const prev = skuSoldMap.get(sk);
        if (prev) prev.soldCount += acc.qty;
        else
          skuSoldMap.set(sk, {
            branch,
            sku: acc.sku,
            category: 'ACCESSORY',
            soldCount: acc.qty,
          });
      }
    }
  }

  return {
    weeklyByBranch: Array.from(weekMap.values()),
    soldSkuByBranch: Array.from(skuSoldMap.values()),
    salesByBranchAgent: Array.from(agentSalesMap.values()),
  };
}

async function loadOrComputeAnalyticsAggregates(): Promise<CachedAnalyticsAggregates> {
  const persisted = await readCloudSnapshot<CachedAnalyticsAggregates>(
    CLOUD_SNAPSHOT_KEYS.ANALYTICS_AGGREGATES
  );
  if (persisted && Array.isArray(persisted.weeklyByBranch)) {
    return persisted;
  }
  const fresh = await computeAnalyticsAggregatesInternal();
  await writeCloudSnapshot(CLOUD_SNAPSHOT_KEYS.ANALYTICS_AGGREGATES, fresh);
  return fresh;
}

const getCachedAnalyticsAggregatesInternal = unstable_cache(
  async () => loadOrComputeAnalyticsAggregates(),
  ['psmi-shs-analytics-aggregates-v2'],
  { revalidate: 120, tags: [SHS_LEDGER_CACHE_TAG] }
);

export async function getCachedAnalyticsAggregates(opts?: {
  forceFresh?: boolean;
}): Promise<CachedAnalyticsAggregates> {
  if (opts?.forceFresh) {
    const fresh = await computeAnalyticsAggregatesInternal();
    await writeCloudSnapshot(CLOUD_SNAPSHOT_KEYS.ANALYTICS_AGGREGATES, fresh);
    return fresh;
  }
  return getCachedAnalyticsAggregatesInternal().catch(() => loadOrComputeAnalyticsAggregates());
}

// ============================================================
// PART F: COMPACT DAILY SALES ROLLUP (Powers Daily/Weekly/Monthly/Quarterly/Yearly/Custom)
// ============================================================
export type SalesDailyTuple = [
  branchIdx: number,
  date: string,
  paidUnits: number,
  paidAmount: number,
  pendingUnits: number,
  fullyPaidUnits: number,
  normalUnits: number,
  overdueUnits: number,
  recoveredUnits: number,
];

export interface CachedSalesDailyRollup {
  branches: string[];
  daily: SalesDailyTuple[];
  earliestDate: string;
  latestDate: string;
  totalPaidOrders: number;
  totalPendingOrders: number;
}

async function computeSalesDailyRollupInternal(): Promise<CachedSalesDailyRollup> {
  const admin = createAdminClient();

  const [allSales, roster] = await Promise.all([
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_sales')
          .select('order_date, branch, dsa_name, commission_name, order_status, amount_paid')
          .order('order_no', { ascending: true })
          .range(from, to),
      10,
      1000
    ),
    fetchAllParallel(
      (from, to) =>
        admin
          .from('shs_staff_roster')
          .select('staff_name, branch, is_active')
          .order('id', { ascending: true })
          .range(from, to),
      3,
      1000
    ),
  ]);

  const staffBranch = new Map<string, string>();
  for (const r of roster) {
    const nk = normStr(r.staff_name);
    if (!nk) continue;
    const c = canonicalizeGroundZeroBranch(r.branch);
    if (!c.isUnclaimed && (!staffBranch.has(nk) || r.is_active)) {
      staffBranch.set(nk, c.branch);
    }
  }

  const branchIdxMap = new Map<string, number>();
  const branches: string[] = [];
  const getBranchIdx = (branch: string): number => {
    const existing = branchIdxMap.get(branch);
    if (existing !== undefined) return existing;
    const idx = branches.length;
    branches.push(branch);
    branchIdxMap.set(branch, idx);
    return idx;
  };

  const bucketMap = new Map<string, SalesDailyTuple>();
  let earliestDate = '';
  let latestDate = '';
  let totalPaidOrders = 0;
  let totalPendingOrders = 0;

  for (const s of allSales) {
    const rawDate = String(s.order_date || '').trim();
    let dateOnly = rawDate.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
      const parsed = new Date(rawDate);
      if (Number.isNaN(parsed.getTime())) continue;
      dateOnly = parsed.toISOString().slice(0, 10);
    }

    const st = String(s.order_status || '').trim().toLowerCase();
    if (st.includes('refund') || st.includes('cancel')) continue;

    const bCanon = canonicalizeGroundZeroBranch(s.branch, rawDate);
    const agentNorm = normStr(s.commission_name || s.dsa_name);
    const branch = !bCanon.isUnclaimed ? bCanon.branch : staffBranch.get(agentNorm) || '';
    if (!branch || isHqEntity(branch)) continue;

    const bIdx = getBranchIdx(branch);
    const key = `${bIdx}|${dateOnly}`;
    let tuple = bucketMap.get(key);
    if (!tuple) {
      tuple = [bIdx, dateOnly, 0, 0, 0, 0, 0, 0, 0];
      bucketMap.set(key, tuple);
    }

    const amt = Number(s.amount_paid || 0);
    const isPending = amt <= 0 || st.includes('pending');

    if (isPending) {
      tuple[4] += 1;
      totalPendingOrders += 1;
    } else {
      tuple[2] += 1;
      tuple[3] += Math.round(amt);
      totalPaidOrders += 1;
      if (st.includes('fully paid')) {
        tuple[5] += 1;
      } else if (st.includes('recover')) {
        tuple[8] += 1;
      } else if (st.includes('overdue') && !st.includes('previously')) {
        tuple[7] += 1;
      } else {
        tuple[6] += 1;
      }
    }

    if (!earliestDate || dateOnly < earliestDate) earliestDate = dateOnly;
    if (!latestDate || dateOnly > latestDate) latestDate = dateOnly;
  }

  const daily = Array.from(bucketMap.values()).sort((a, b) =>
    a[1] !== b[1] ? a[1].localeCompare(b[1]) : a[0] - b[0]
  );

  // Re-index branches alphabetically so dropdown/order is always deterministic
  const sortedBranches = [...branches].sort((a, b) => a.localeCompare(b));
  const remap = new Map<number, number>();
  branches.forEach((b, oldIdx) => remap.set(oldIdx, sortedBranches.indexOf(b)));
  for (const t of daily) {
    t[0] = remap.get(t[0]) ?? t[0];
  }

  const fallbackToday = new Date().toISOString().slice(0, 10);
  return {
    branches: sortedBranches,
    daily,
    earliestDate: earliestDate || fallbackToday,
    latestDate: latestDate || fallbackToday,
    totalPaidOrders,
    totalPendingOrders,
  };
}

async function loadOrComputeSalesDailyRollup(): Promise<CachedSalesDailyRollup> {
  const persisted = await readCloudSnapshot<CachedSalesDailyRollup>(
    CLOUD_SNAPSHOT_KEYS.SALES_DAILY_ROLLUP
  );
  if (persisted && Array.isArray(persisted.daily) && Array.isArray(persisted.branches)) {
    return persisted;
  }
  const fresh = await computeSalesDailyRollupInternal();
  await writeCloudSnapshot(CLOUD_SNAPSHOT_KEYS.SALES_DAILY_ROLLUP, fresh);
  return fresh;
}

const getCachedSalesDailyRollupInternal = unstable_cache(
  async () => loadOrComputeSalesDailyRollup(),
  ['psmi-shs-sales-daily-rollup-v1'],
  { revalidate: 120, tags: [SHS_LEDGER_CACHE_TAG] }
);

export async function getCachedSalesDailyRollup(opts?: {
  forceFresh?: boolean;
}): Promise<CachedSalesDailyRollup> {
  if (opts?.forceFresh) {
    const fresh = await computeSalesDailyRollupInternal();
    await writeCloudSnapshot(CLOUD_SNAPSHOT_KEYS.SALES_DAILY_ROLLUP, fresh);
    return fresh;
  }
  return getCachedSalesDailyRollupInternal().catch(() => loadOrComputeSalesDailyRollup());
}
