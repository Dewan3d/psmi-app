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

import { createAdminClient } from '@/lib/supabase/admin';
import {
  canonicalizeGroundZeroBranch,
  canonicalizeSku,
  isAccessorySku,
} from '@/lib/shs/ground-zero-engine';
import { normalizeShsBranchName } from '@/lib/shs/branch-aliases';
import type {
  BranchCustodianDetail,
  BranchCustodyInspectorData,
  BranchStockSummary,
  CustodianDeviceItem,
  DefectiveDeviceRecord,
  SkuBreakdownItem,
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

async function fetchAllParallel<T = any>(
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

function parseSaleProductDetail(detailStr?: string | null): {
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
  const syncInventoryUnits = opts?.syncInventoryUnits !== false;
  const admin = createAdminClient();

  const { data: gzConfig } = await admin
    .from('ground_zero_config')
    .select('*')
    .eq('id', 'default')
    .maybeSingle();

  const asOfIso = resolveGroundZeroCutoffIso(gzConfig);
  const isGroundZeroLocked = Boolean(gzConfig?.is_locked);

  // Check required tables
  const [baselineRows, roster, locsRes, prodsRes] = await Promise.all([
    fetchAllParallel((from, to) =>
      admin.from('ground_zero_baseline').select('*').range(from, to)
    ),
    fetchAllParallel((from, to) =>
      admin
        .from('shs_staff_roster')
        .select('id, crm_code, staff_name, branch, role, is_active')
        .range(from, to)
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
      status: 'IN_BRANCH' | 'IN_WAREHOUSE' | 'SOLD' | 'DAMAGED_REPAIR';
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
        if (!sn) continue;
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

  // ── Load ALL Post-Cutoff Events in Parallel ──────────────────
  const [postTransfers, postSales, postAftersales, scanMovements] = await Promise.all([
    fetchAllParallel((from, to) =>
      admin
        .from('shs_transfers')
        .select('allot_no, allot_time, sender, receiver, from_branch, to_branch, allot_status, is_from_hq')
        .gt('allot_time', asOfIso)
        .order('allot_time', { ascending: true })
        .range(from, to)
    ),
    fetchAllParallel((from, to) =>
      admin
        .from('shs_sales')
        .select('order_no, order_date, customer_name, dsa_name, branch, sn, product_name, product_detail, order_status, amount_paid')
        .gt('order_date', asOfIso)
        .gt('amount_paid', 0)
        .order('order_date', { ascending: true })
        .range(from, to)
    ),
    fetchAllParallel((from, to) =>
      admin
        .from('shs_aftersales_records')
        .select('aftersales_order_no, sales_order_no, application_date, branch, customer_name, dsa_name, product_name, device_sku, old_serial_number, new_serial_number, work_order_type, audit_status, replacement_status')
        .gt('application_date', asOfIso)
        .order('application_date', { ascending: true })
        .range(from, to)
    ),
    fetchAllParallel((from, to) =>
      admin
        .from('staff_wallet_movements')
        .select('*')
        .in('event_type', ['BRANCH_SCAN_OUT', 'BRANCH_SCAN_IN', 'CLAIM_OUT', 'CLAIM_IN', 'MANUAL_ADJUSTMENT'])
        .gt('event_at', asOfIso)
        .order('event_at', { ascending: true })
        .range(from, to)
    ),
  ]);

  // Filter valid CRM transfers (exclude Draft & Reject Inventory Entry)
  const validTransfers = postTransfers.filter((t) => {
    const st = String(t.allot_status || '').trim().toLowerCase();
    return st !== 'draft' && st !== 'reject inventory entry' && st !== 'rejected';
  });

  // Fetch shs_transfer_items for valid post-cutoff transfers in chunks of 150
  const itemsByAllotNo = new Map<string, any[]>();
  const validAllotNos = validTransfers.map((t) => t.allot_no).filter(Boolean);
  for (let i = 0; i < validAllotNos.length; i += 150) {
    const chunk = validAllotNos.slice(i, i + 150);
    const { data: items } = await admin
      .from('shs_transfer_items')
      .select('allot_no, sku, serial_number, is_serialized, quantity, status')
      .in('allot_no', chunk);
    for (const it of items || []) {
      const ist = String(it.status || '').trim().toLowerCase();
      if (ist === 'draft' || ist === 'reject inventory entry' || ist === 'rejected') continue;
      const list = itemsByAllotNo.get(it.allot_no) || [];
      list.push(it);
      itemsByAllotNo.set(it.allot_no, list);
    }
  }

  // Filter valid verified paid CRM sales (exclude Pending Down Payment, Refunded, Cancelled)
  const validSales = postSales.filter((s) => {
    if (Number(s.amount_paid || 0) <= 0) return false;
    const st = String(s.order_status || '').trim().toLowerCase();
    if (st.includes('pending') || st.includes('refund') || st.includes('cancel')) return false;
    return true;
  });

  // Filter valid approved aftersales replacements
  const validAftersales = postAftersales.filter((a) => {
    const audit = String(a.audit_status || '').trim().toLowerCase();
    const repl = String(a.replacement_status || '').trim().toLowerCase();
    const wt = String(a.work_order_type || '').trim().toLowerCase();
    if (audit.includes('reject') || repl.includes('reject')) return false;
    return (
      (audit.includes('approv') && repl.includes('replac')) ||
      (Boolean(a.new_serial_number) && wt.includes('replace') && audit.includes('approv'))
    );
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
      const seller = resolveStaff(sale.dsa_name || '', saleBranch, 'DSA');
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

      const newSn = String(asRec.new_serial_number || '').trim().toUpperCase();
      const oldSn = String(asRec.old_serial_number || '').trim().toUpperCase();
      const sku = canonicalizeSku(asRec.device_sku);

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
  const existingDerived = await fetchAllParallel((from, to) =>
    admin
      .from('staff_wallet_movements')
      .select('id, staff_id, source_ref, qty_delta, branch, sku, event_at')
      .in('event_type', derivedEventTypes)
      .range(from, to)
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

  clearLiveLedgerSnapshotCache();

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
}

const SNAPSHOT_TTL_MS = 10_000;
let cachedSnapshot: { data: LiveBranchLedgerSnapshot; at: number } | null = null;
let inflightSnapshot: Promise<LiveBranchLedgerSnapshot> | null = null;

export function clearLiveLedgerSnapshotCache() {
  cachedSnapshot = null;
}

function mapCustodianRole(rawRole?: string | null): 'SCR' | 'TSE' | 'DSA' | 'TRANSIT' {
  const r = String(rawRole || '').trim().toUpperCase();
  if (r === 'BRANCH_STORE' || r.includes('SCR')) return 'SCR';
  if (r.includes('TSE') || r.includes('SUPERVISOR') || r.includes('MANAGER')) return 'TSE';
  if (r === 'TRANSIT') return 'TRANSIT';
  return 'DSA';
}

export async function buildLiveBranchLedgerSnapshot(opts?: {
  forceFresh?: boolean;
}): Promise<LiveBranchLedgerSnapshot> {
  if (!opts?.forceFresh && cachedSnapshot && Date.now() - cachedSnapshot.at < SNAPSHOT_TTL_MS) {
    return cachedSnapshot.data;
  }
  if (!opts?.forceFresh && inflightSnapshot) {
    return inflightSnapshot;
  }
  const promise = computeLiveBranchLedgerSnapshotInternal().then((data) => {
    cachedSnapshot = { data, at: Date.now() };
    inflightSnapshot = null;
    return data;
  }).catch((err) => {
    inflightSnapshot = null;
    throw err;
  });
  inflightSnapshot = promise;
  return promise;
}

async function computeLiveBranchLedgerSnapshotInternal(): Promise<LiveBranchLedgerSnapshot> {
  const admin = createAdminClient();

  const [{ data: gzConfig }, movements, roster, prodsRes, allPaidSales, allAftersales] =
    await Promise.all([
      admin.from('ground_zero_config').select('as_of_date, source_filename, updated_at').eq('id', 'default').maybeSingle(),
      fetchAllParallel((from, to) =>
        admin
          .from('staff_wallet_movements')
          .select('staff_id, staff_name, staff_role, branch, sku, is_serialized, serial_number, qty_delta, event_type, source_ref, event_at')
          .order('event_at', { ascending: true })
          .range(from, to)
      ),
      fetchAllParallel((from, to) =>
        admin
          .from('shs_staff_roster')
          .select('id, crm_code, staff_name, branch, role, is_active')
          .range(from, to)
      ),
      admin.from('products').select('sku, model_name'),
      fetchAllParallel((from, to) =>
        admin
          .from('shs_sales')
          .select('branch, order_date, amount_paid, order_status')
          .gt('amount_paid', 0)
          .range(from, to)
      ),
      fetchAllParallel((from, to) =>
        admin
          .from('shs_aftersales_records')
          .select('aftersales_order_no, sales_order_no, application_date, branch, customer_name, dsa_name, device_sku, old_serial_number, new_serial_number, audit_status, replacement_status')
          .range(from, to)
      ),
    ]);

  if (movements.length === 0) {
    return {
      hasLiveData: false,
      asOfIso: gzConfig ? resolveGroundZeroCutoffIso(gzConfig) : null,
      summaries: [],
      detailsByBranch: {},
    };
  }

  const productNames = new Map<string, string>();
  for (const p of prodsRes.data || []) {
    if (p.sku && p.model_name) {
      productNames.set(canonicalizeSku(p.sku), p.model_name);
    }
  }

  const rosterById = new Map<string, any>();
  for (const r of roster) {
    if (r.crm_code) rosterById.set(r.crm_code, r);
    rosterById.set(`ROSTER:${r.id}`, r);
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

  // Aggregate live holdings per (branch, staffId) from staff_wallet_movements
  interface StaffAccState {
    staffId: string;
    name: string;
    role: 'SCR' | 'TSE' | 'DSA' | 'TRANSIT';
    isStore: boolean;
    serials: Map<string, { qty: number; sku: string; allotNo: string; receivedDate: string }>;
    accessories: Map<string, number>;
    rawInboundUnits: number;
    deductedSalesCount: number;
  }

  const branchStaffMap = new Map<string, Map<string, StaffAccState>>();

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
      const rosterRec = rosterById.get(m.staff_id);
      const isStore = String(m.staff_id || '').startsWith('BRANCH_STORE:') || m.staff_role === 'BRANCH_STORE';
      st = {
        staffId: m.staff_id,
        name: isStore ? `${branch} — Branch Store` : rosterRec?.staff_name || m.staff_name,
        role: mapCustodianRole(rosterRec?.role || m.staff_role),
        isStore,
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

  const allBranches = Array.from(
    new Set([...branchStaffMap.keys(), ...salesByBranch.keys()])
  ).filter((b) => b && b !== 'Other' && b !== 'Unclaimed' && !isHqEntity(b));

  const summaries: BranchStockSummary[] = [];
  const detailsByBranch: Record<string, BranchCustodyInspectorData> = {};

  for (const branch of allBranches) {
    const staffMap = branchStaffMap.get(branch) || new Map<string, StaffAccState>();
    const sales = salesByBranch.get(branch) || { total: 0, last30: 0 };
    const defectives = defectiveByBranch.get(branch) || [];

    let scrHolding = 0;
    let tseHolding = 0;
    let dsaHolding = 0;
    let transitHolding = 0;

    const unitsBySkuMap = new Map<string, number>();
    const branchNetAccBySku = new Map<string, number>();
    const custodians: BranchCustodianDetail[] = [];

    for (const st of staffMap.values()) {
      const activeDevices: CustodianDeviceItem[] = [];
      for (const [sn, info] of st.serials.entries()) {
        if (info.qty > 0) {
          activeDevices.push({
            sn,
            paygo_no: null,
            sku: info.sku,
            label: getLiveSkuLabel(info.sku, productNames),
            allot_no: info.allotNo,
            received_date: info.receivedDate,
          });
          unitsBySkuMap.set(info.sku, (unitsBySkuMap.get(info.sku) || 0) + 1);
        }
      }
      activeDevices.sort((a, b) => b.received_date.localeCompare(a.received_date));

      const activeAccessories: SkuBreakdownItem[] = [];
      let custodianAccTotal = 0;
      for (const [sku, qty] of st.accessories.entries()) {
        // Track TRUE net branch accessory balance across all wallets (so store debits & credits sum accurately)
        branchNetAccBySku.set(sku, (branchNetAccBySku.get(sku) || 0) + qty);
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
      if (st.role === 'SCR') scrHolding += uCount;
      else if (st.role === 'TSE') tseHolding += uCount;
      else if (st.role === 'TRANSIT') transitHolding += uCount;
      else dsaHolding += uCount;

      if (uCount > 0 || custodianAccTotal > 0 || st.deductedSalesCount > 0) {
        custodians.push({
          name: st.name,
          role: st.role,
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
  }

  summaries.sort((a, b) => {
    if (b.total_units !== a.total_units) return b.total_units - a.total_units;
    return b.total_sales - a.total_sales;
  });

  return {
    hasLiveData: true,
    asOfIso: gzConfig ? resolveGroundZeroCutoffIso(gzConfig) : null,
    summaries,
    detailsByBranch,
  };
}
