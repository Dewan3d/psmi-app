'use server';

// ============================================================
// PSMI System — Phase 1: Ground Zero Baseline Server Actions
// ============================================================

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess, getScrAssignedBranch, logAuditEvent } from '@/lib/auth/require-access';
import {
  canonicalizeGroundZeroBranch,
  canonicalizeSku,
  isAccessorySku,
  isNonPaygoPowerStationSku,
  parseBranchSummaryExcel,
} from '@/lib/shs/ground-zero-engine';
import { isClosedShsBranch } from '@/lib/shs/branch-aliases';
import { readLiveCrmCustodySnapshot } from '@/lib/shs/live-crm-custody';
import { replayLiveShsLedger } from '@/lib/shs/live-ledger-engine';

async function verifyAdminUser(actionName = 'groundZeroAdminAction'): Promise<{ ok: boolean; email?: string; error?: string }> {
  const res = await requireAccess({
    roles: ['ADMIN'],
    actionName,
    resourceTable: 'ground_zero_baseline',
    logSuccess: true,
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, email: res.user.email };
}

export interface NumberedSerialEntry {
  num: number;
  sn: string;
  holder: string;
  role: 'SCR' | 'TSE' | 'DSA' | 'BRANCH';
  source: string;
}

export interface GroundZeroBaselineRow {
  id: string;
  branch: string;
  sku: string;
  is_serialized: boolean;
  physical_qty: number;
  system_qty: number;
  variance: number;
  status: string;
  confirmed_serials: NumberedSerialEntry[];
  as_of_date: string | null;
  updated_at: string;
}

export interface GroundZeroConfigRow {
  id: string;
  is_locked: boolean;
  as_of_date: string | null;
  source_filename: string | null;
  locked_by: string | null;
  locked_at: string | null;
  notes: string | null;
}

export interface GroundZeroOverview {
  migrationNeeded: boolean;
  config: GroundZeroConfigRow | null;
  rows: GroundZeroBaselineRow[];
  counts: {
    branches: number;
    matched: number;
    shortfalls: number;
    surpluses: number;
    verified: number;
    accessories: number;
    unclaimed: number;
    pendingVerifications: number;
    openAlerts: number;
  };
}

function normName(s?: string | null): string {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function roleRank(role: string): number {
  const r = role.toUpperCase();
  if (r.includes('SCR')) return 1;
  if (r.includes('TSE')) return 2;
  if (r.includes('DSA')) return 3;
  return 4;
}

/**
 * Computes active unsold serial numbers per (canonicalBranch, canonicalSku)
 * from Supabase live CRM tables + inventory_units, ordered SCR -> TSE -> DSA.
 * Non-branch / sample / unmapped serials go into `unclaimedSerials`.
 */
async function computeLiveSerialsSnapshot(admin: ReturnType<typeof createAdminClient>) {
  // PRIMARY SOURCE (Phase 2): Authoritative live Bluetti CRM Custody Snapshot
  // (Active staff in active branches only; Inactive staff & Closed branches -> unclaimedList)
  const crmLive = await readLiveCrmCustodySnapshot(admin);
  if (crmLive && crmLive.devices.length > 0) {
    const branchSkuMap = new Map<string, NumberedSerialEntry[]>();
    const branchAccMap = new Map<string, number>();
    const unclaimedList: Array<{
      serial_number: string;
      sku: string;
      source_holder: string;
      source_branch: string;
      reason: string;
    }> = [];

    for (const dev of crmLive.devices) {
      const sku = canonicalizeSku(dev.sku) || dev.sku;
      const isHq = dev.branch.toLowerCase().includes('lagos hq') || dev.branch.toLowerCase() === 'hq';
      if (isHq) continue;

      if (dev.isClosedBranch || dev.branch === 'Unclaimed') {
        unclaimedList.push({
          serial_number: dev.sn,
          sku,
          source_holder: dev.holderName,
          source_branch: dev.branch,
          reason: `Closed / unallocated branch (${dev.branch}) in Bluetti CRM`,
        });
        continue;
      }

      if (!dev.isHolderActive) {
        unclaimedList.push({
          serial_number: dev.sn,
          sku,
          source_holder: dev.holderName,
          source_branch: dev.branch,
          reason: `Inactive (Abnormal) staff wallet in Bluetti CRM (${dev.branch})`,
        });
        continue;
      }

      const key = `${dev.branch}:::${sku}`;
      const list = branchSkuMap.get(key) || [];
      list.push({
        num: 0,
        sn: dev.sn,
        holder: dev.holderName,
        role: dev.holderRole,
        source: dev.crmTypeName || 'CRM Live Custody',
      });
      branchSkuMap.set(key, list);
    }

    for (const [, list] of branchSkuMap.entries()) {
      list.sort(
        (a, b) =>
          roleRank(a.role) - roleRank(b.role) ||
          a.holder.localeCompare(b.holder) ||
          a.sn.localeCompare(b.sn)
      );
      list.forEach((entry, idx) => {
        entry.num = idx + 1;
      });
    }

    for (const acc of crmLive.accessories) {
      const isHq = acc.branch.toLowerCase().includes('lagos hq') || acc.branch.toLowerCase() === 'hq';
      if (isHq || acc.isClosedBranch || !acc.isHolderActive || acc.branch === 'Unclaimed') continue;
      const sku = canonicalizeSku(acc.sku) || acc.sku;
      const key = `${acc.branch}:::${sku}`;
      branchAccMap.set(key, (branchAccMap.get(key) || 0) + acc.quantity);
    }

    return { branchSkuMap, branchAccMap, unclaimedList, usedLiveCrm: true };
  }

  // FALLBACK: Historical transfer replay if live CRM custody has not synced yet
  // 1. Load staff roster (prefer active)
  const staffInfo = new Map<string, { branch: string; isUnclaimed: boolean; role: 'SCR' | 'TSE' | 'DSA' }>();
  for (let off = 0; ; off += 1000) {
    const { data } = await admin
      .from('shs_staff_roster')
      .select('staff_name, branch, role, is_active')
      .range(off, off + 999);
    if (!data || data.length === 0) break;
    for (const r of data) {
      const nk = normName(r.staff_name);
      if (!nk) continue;
      if (r.is_active === false && staffInfo.has(nk)) continue;
      const { branch, isUnclaimed } = canonicalizeGroundZeroBranch(r.branch);
      const rUp = String(r.role || 'DSA').toUpperCase();
      const role: 'SCR' | 'TSE' | 'DSA' = rUp.includes('SCR')
        ? 'SCR'
        : rUp.includes('TSE')
          ? 'TSE'
          : 'DSA';
      staffInfo.set(nk, { branch, isUnclaimed, role });
    }
    if (data.length < 1000) break;
  }

  // 2. Load paid sales SNs (unsold filter) + aftersales replacement new SNs
  const soldSnSet = new Set<string>();
  const refundedSnSet = new Set<string>();
  for (let off = 0; ; off += 1000) {
    const { data } = await admin
      .from('shs_sales')
      .select('sn, amount_paid, order_status')
      .range(off, off + 999);
    if (!data || data.length === 0) break;
    for (const s of data) {
      const sn = String(s.sn || '').trim().toUpperCase();
      if (!sn) continue;
      const st = String(s.order_status || '').toLowerCase();
      if (st.includes('refund')) {
        refundedSnSet.add(sn);
        continue;
      }
      if (Number(s.amount_paid || 0) > 0 && !st.includes('pending')) {
        soldSnSet.add(sn);
      }
    }
    if (data.length < 1000) break;
  }

  for (let off = 0; ; off += 1000) {
    const { data } = await admin
      .from('shs_aftersales_records')
      .select('work_order_type, new_serial_number, old_serial_number')
      .range(off, off + 999);
    if (!data || data.length === 0) break;
    for (const a of data) {
      const wt = String(a.work_order_type || '').toLowerCase();
      const newSn = String(a.new_serial_number || '').trim().toUpperCase();
      if (newSn && wt.includes('replace')) {
        soldSnSet.add(newSn);
      }
    }
    if (data.length < 1000) break;
  }

  // 3. Walk shs_transfer_items joined with shs_transfers (latest custody per SN)
  // Helper to fetch large tables in parallel waves of 8 x 1,000-row pages
  const fetchAllParallel = async (
    buildQuery: (from: number, to: number) => PromiseLike<{ data: any[] | null }>
  ): Promise<any[]> => {
    const all: any[] = [];
    const pageSize = 1000;
    const waveSize = 8;
    for (let waveStart = 0; ; waveStart += waveSize) {
      const promises = [];
      for (let w = 0; w < waveSize; w++) {
        const from = (waveStart + w) * pageSize;
        promises.push(buildQuery(from, from + pageSize - 1));
      }
      const results = await Promise.all(promises);
      let reachedEnd = false;
      for (const res of results) {
        const rows = res.data || [];
        if (rows.length > 0) all.push(...rows);
        if (rows.length < pageSize) reachedEnd = true;
      }
      if (reachedEnd) break;
    }
    return all;
  };

  // Load transfer headers map first (allot_no -> { allot_time, receiver, to_branch, allot_status })
  const transferMap = new Map<
    string,
    { allotTime: string; receiver: string; toBranch: string; status: string }
  >();
  const allTransfers = await fetchAllParallel((from, to) =>
    admin
      .from('shs_transfers')
      .select('allot_no, allot_time, receiver, to_branch, allot_status')
      .range(from, to)
  );
  for (const t of allTransfers) {
    const st = String(t.allot_status || '').trim();
    if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
    transferMap.set(t.allot_no, {
      allotTime: String(t.allot_time || ''),
      receiver: String(t.receiver || '').trim(),
      toBranch: String(t.to_branch || '').trim(),
      status: st,
    });
  }

  // Track latest holder per SN
  const latestCustody = new Map<
    string,
    {
      sn: string;
      sku: string;
      allotTime: string;
      holder: string;
      branch: string;
      isUnclaimed: boolean;
      role: 'SCR' | 'TSE' | 'DSA' | 'BRANCH';
      source: string;
    }
  >();

  const allSerializedItems = await fetchAllParallel((from, to) =>
    admin
      .from('shs_transfer_items')
      .select('allot_no, serial_number, sku, is_serialized, status')
      .eq('is_serialized', true)
      .range(from, to)
  );
  for (const it of allSerializedItems) {
      const sn = String(it.serial_number || '').trim().toUpperCase();
      if (!sn) continue;
      const st = String(it.status || '').trim();
      if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
      const tr = transferMap.get(it.allot_no);
      if (!tr) continue;

      const prev = latestCustody.get(sn);
      if (prev && prev.allotTime > tr.allotTime) continue;

      const sku = canonicalizeSku(it.sku);
      const rNorm = normName(tr.receiver);
      const staff = staffInfo.get(rNorm);
      const brCheck = canonicalizeGroundZeroBranch(
        staff && !staff.isUnclaimed ? staff.branch : tr.toBranch,
        tr.allotTime
      );
      const isHqReturn =
        rNorm.includes('central warehouse') ||
        rNorm === 'hq' ||
        rNorm.includes('main warehouse');

      if (isHqReturn) {
        // Returned to HQ -> not at any branch
        latestCustody.delete(sn);
        continue;
      }

      latestCustody.set(sn, {
        sn,
        sku,
        allotTime: tr.allotTime,
        holder: tr.receiver || 'Unknown',
        branch: brCheck.branch,
        isUnclaimed: brCheck.isUnclaimed,
        role: staff?.role || 'DSA',
        source: `CRM:${it.allot_no}`,
      });
  }

  // 4. Also merge PSMI inventory_units currently IN_BRANCH (deduplicated by SN)
  const { data: locRows } = await admin.from('locations').select('id, name, type');
  const locMap = new Map<string, { name: string; type: string }>();
  for (const l of locRows || []) locMap.set(l.id, { name: l.name, type: l.type });

  for (let off = 0; ; off += 1000) {
    const { data } = await admin
      .from('inventory_units')
      .select('serial_number, sku, status, location_id')
      .eq('status', 'IN_BRANCH')
      .range(off, off + 999);
    if (!data || data.length === 0) break;
    for (const u of data) {
      const sn = String(u.serial_number || '').trim().toUpperCase();
      if (!sn || sn.startsWith('PENDING-') || latestCustody.has(sn)) continue;
      const loc = locMap.get(u.location_id);
      if (!loc || loc.type === 'WAREHOUSE') continue;
      const brCheck = canonicalizeGroundZeroBranch(loc.name);
      latestCustody.set(sn, {
        sn,
        sku: canonicalizeSku(u.sku),
        allotTime: '2026-01-01',
        holder: `${brCheck.branch} Branch`,
        branch: brCheck.branch,
        isUnclaimed: brCheck.isUnclaimed,
        role: 'BRANCH',
        source: 'PSMI:inventory_units',
      });
    }
    if (data.length < 1000) break;
  }

  // 5. Partition unsold serials into branchSkuMap vs unclaimedList
  const branchSkuMap = new Map<string, NumberedSerialEntry[]>();
  const unclaimedList: Array<{
    serial_number: string;
    sku: string;
    source_branch: string;
    source_holder: string;
    reason: string;
  }> = [];

  for (const entry of latestCustody.values()) {
    if (soldSnSet.has(entry.sn)) continue;

    if (entry.isUnclaimed || entry.branch === 'Unclaimed') {
      unclaimedList.push({
        serial_number: entry.sn,
        sku: entry.sku || 'UNKNOWN',
        source_branch: entry.branch,
        source_holder: entry.holder,
        reason: 'NON_BRANCH_OR_SAMPLE',
      });
      continue;
    }

    const key = `${entry.branch}:::${entry.sku}`;
    const arr = branchSkuMap.get(key) || [];
    arr.push({
      num: 0,
      sn: entry.sn,
      holder: entry.holder,
      role: entry.role,
      source: entry.source,
    });
    branchSkuMap.set(key, arr);
  }

  // Sort each branch x SKU list by SCR -> TSE -> DSA -> holder -> SN and number 1..N
  for (const [k, list] of branchSkuMap.entries()) {
    list.sort((a, b) => {
      const rDiff = roleRank(a.role) - roleRank(b.role);
      if (rDiff !== 0) return rDiff;
      if (a.holder !== b.holder) return a.holder.localeCompare(b.holder);
      return a.sn.localeCompare(b.sn);
    });
    list.forEach((item, idx) => {
      item.num = idx + 1;
    });
    branchSkuMap.set(k, list);
  }

  return {
    branchSkuMap,
    branchAccMap: undefined as Map<string, number> | undefined,
    unclaimedList,
    usedLiveCrm: false,
  };
}

export async function getGroundZeroOverviewAction(): Promise<GroundZeroOverview> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    actionName: 'getGroundZeroOverview',
    resourceTable: 'ground_zero_baseline',
  });
  if (!auth.ok) {
    return {
      migrationNeeded: false,
      config: null,
      rows: [],
      counts: {
        branches: 0,
        matched: 0,
        shortfalls: 0,
        surpluses: 0,
        verified: 0,
        accessories: 0,
        unclaimed: 0,
        pendingVerifications: 0,
        openAlerts: 0,
      },
    };
  }

  const admin = createAdminClient();

  const cfgRes = await admin
    .from('ground_zero_config')
    .select('*')
    .eq('id', 'default')
    .maybeSingle();

  if (cfgRes.error && cfgRes.error.code === '42P01') {
    return {
      migrationNeeded: true,
      config: null,
      rows: [],
      counts: {
        branches: 0,
        matched: 0,
        shortfalls: 0,
        surpluses: 0,
        verified: 0,
        accessories: 0,
        unclaimed: 0,
        pendingVerifications: 0,
        openAlerts: 0,
      },
    };
  }

  const [baseRes, uncRes, verRes, alertRes] = await Promise.all([
    admin
      .from('ground_zero_baseline')
      .select('*')
      .order('branch', { ascending: true })
      .order('is_serialized', { ascending: false })
      .order('sku', { ascending: true }),
    admin
      .from('ground_zero_unclaimed')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'UNCLAIMED'),
    admin
      .from('ground_zero_verifications')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'PENDING_REVIEW'),
    admin
      .from('ground_zero_serial_alerts')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'OPEN'),
  ]);

  const rows = ((baseRes.data || []) as any[]).map((r) => ({
    ...r,
    confirmed_serials: Array.isArray(r.confirmed_serials) ? r.confirmed_serials : [],
  })) as GroundZeroBaselineRow[];

  // Scope strictly to assigned branch if the signed-in user is an SCR
  const scrBranch = await getScrAssignedBranch();
  const scopedRows = scrBranch
    ? rows.filter((r) => {
        if (!scrBranch.locationName) return false;
        const scrCanon = canonicalizeGroundZeroBranch(scrBranch.locationName).branch.toLowerCase();
        const rowCanon = canonicalizeGroundZeroBranch(r.branch).branch.toLowerCase();
        return rowCanon === scrCanon;
      })
    : rows;

  const branches = new Set(scopedRows.map((r) => r.branch)).size;

  return {
    migrationNeeded: false,
    config: (cfgRes.data || null) as GroundZeroConfigRow | null,
    rows: scopedRows,
    counts: {
      branches,
      matched: scopedRows.filter((r) => r.is_serialized && r.status === 'MATCHED').length,
      shortfalls: scopedRows.filter((r) => r.is_serialized && r.status === 'SHORTFALL').length,
      surpluses: scopedRows.filter((r) => r.is_serialized && r.status === 'SURPLUS').length,
      verified: scopedRows.filter((r) => r.status === 'VERIFIED' || r.status === 'LOCKED').length,
      accessories: scopedRows.filter((r) => !r.is_serialized).length,
      unclaimed: scrBranch ? 0 : (uncRes.count ?? 0),
      pendingVerifications: verRes.count ?? 0,
      openAlerts: scrBranch ? 0 : (alertRes.count ?? 0),
    },
  };
}

export async function importGroundZeroExcelAction(formData: FormData): Promise<{
  success: boolean;
  message: string;
  stats?: {
    sheetName: string;
    snapshotDateLabel: string;
    branches: number;
    skus: number;
    matched: number;
    shortfalls: number;
    surpluses: number;
    accessories: number;
    unclaimed: number;
  };
}> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const file = formData.get('file') as File | null;
  if (!file) return { success: false, message: 'Please upload an Excel (.xlsx) file.' };

  try {
    const buffer = await file.arrayBuffer();
    const parsed = parseBranchSummaryExcel(buffer);
    const admin = createAdminClient();

    // Check if already locked
    const { data: cfg } = await admin
      .from('ground_zero_config')
      .select('is_locked')
      .eq('id', 'default')
      .maybeSingle();

    if (cfg?.is_locked) {
      return {
        success: false,
        message: 'Ground Zero Baseline is already LOCKED. Unlock it first before re-importing.',
      };
    }

    const { branchSkuMap, branchAccMap, unclaimedList } = await computeLiveSerialsSnapshot(admin);

    const nowIso = new Date().toISOString();
    const baselineRows: any[] = [];
    const seenKeys = new Set<string>();
    let matched = 0;
    let shortfalls = 0;
    let surpluses = 0;
    let accessories = 0;

    // 1. Process all Excel physical rows
    for (const item of parsed.items) {
      if (isClosedShsBranch(item.branch) && item.physicalQty === 0) continue;
      const key = `${item.branch}:::${item.sku}`;
      seenKeys.add(key);

      if (!item.isSerialized) {
        accessories += 1;
        const liveAccQty = branchAccMap ? (branchAccMap.get(key) ?? 0) : item.physicalQty;
        const accVar = liveAccQty - item.physicalQty;
        baselineRows.push({
          branch: item.branch,
          sku: item.sku,
          is_serialized: false,
          physical_qty: item.physicalQty,
          system_qty: liveAccQty,
          variance: accVar,
          status: accVar === 0 ? 'MATCHED' : accVar < 0 ? 'SHORTFALL' : 'SURPLUS',
          confirmed_serials: [],
          updated_at: nowIso,
        });
        continue;
      }

      const serials = branchSkuMap.get(key) || [];
      const sysQty = serials.length;
      const physQty = item.physicalQty;

      // Separate Non-PAYGO retail Power Stations (manually tracked in PSMI /sales) when 0 PAYGO CRM serials exist
      if (sysQty === 0 && isNonPaygoPowerStationSku(item.sku)) {
        baselineRows.push({
          branch: item.branch,
          sku: item.sku,
          is_serialized: false,
          physical_qty: physQty,
          system_qty: 0,
          variance: 0,
          status: 'NON_PAYGO',
          confirmed_serials: [],
          updated_at: nowIso,
        });
        continue;
      }

      const variance = sysQty - physQty;
      const status = variance === 0 ? 'MATCHED' : variance < 0 ? 'SHORTFALL' : 'SURPLUS';

      if (status === 'MATCHED') matched += 1;
      else if (status === 'SHORTFALL') shortfalls += 1;
      else surpluses += 1;

      baselineRows.push({
        branch: item.branch,
        sku: item.sku,
        is_serialized: true,
        physical_qty: physQty,
        system_qty: sysQty,
        variance,
        status,
        confirmed_serials: serials,
        updated_at: nowIso,
      });
    }

    // 2. Also include any Active Branch x SKU where Active CRM has unsold serials (N > 0) but Excel physical count is 0 (SURPLUS)
    for (const [key, serials] of branchSkuMap.entries()) {
      if (seenKeys.has(key) || serials.length === 0) continue;
      const [branch, sku] = key.split(':::');
      if (isAccessorySku(sku) || isClosedShsBranch(branch)) continue;
      surpluses += 1;
      baselineRows.push({
        branch,
        sku,
        is_serialized: true,
        physical_qty: 0,
        system_qty: serials.length,
        variance: serials.length,
        status: 'SURPLUS',
        confirmed_serials: serials,
        updated_at: nowIso,
      });
    }

    // Replace previous draft baseline cleanly
    await admin.from('ground_zero_baseline').delete().neq('id', '00000000-0000-0000-0000-000000000000');
    for (let i = 0; i < baselineRows.length; i += 200) {
      await admin
        .from('ground_zero_baseline')
        .upsert(baselineRows.slice(i, i + 200), { onConflict: 'branch,sku' });
    }

    // Upsert Unclaimed pool
    if (unclaimedList.length > 0) {
      const unclaimedPayloads = unclaimedList.map((u) => ({
        ...u,
        status: 'UNCLAIMED',
        updated_at: nowIso,
      }));
      for (let i = 0; i < unclaimedPayloads.length; i += 200) {
        await admin
          .from('ground_zero_unclaimed')
          .upsert(unclaimedPayloads.slice(i, i + 200), { onConflict: 'serial_number' });
      }
    }

    await admin
      .from('ground_zero_config')
      .upsert(
        {
          id: 'default',
          source_filename: `${file.name} (${parsed.sheetName} — ${parsed.snapshotDateLabel})`,
          updated_at: nowIso,
        },
        { onConflict: 'id' }
      );

    revalidatePath('/shs/ground-zero');
    return {
      success: true,
      message: `Imported "${parsed.sheetName}" (${parsed.snapshotDateLabel}): ${parsed.branchCount} branches, ${matched} matched (N=P), ${shortfalls} shortfalls (N<P), ${surpluses} surpluses (N>P), ${accessories} accessory lines, ${unclaimedList.length} Unclaimed serials.`,
      stats: {
        sheetName: parsed.sheetName,
        snapshotDateLabel: parsed.snapshotDateLabel,
        branches: parsed.branchCount,
        skus: parsed.skuCount,
        matched,
        shortfalls,
        surpluses,
        accessories,
        unclaimed: unclaimedList.length,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Failed to parse and import Ground Zero Excel.',
    };
  }
}

export interface VerifyClassificationResult {
  branch: string;
  sku: string;
  expectedCount: number;
  physicalTarget: number;
  scannedCount: number;
  matched: string[];
  foundInUnclaimed: string[];
  foundInOtherBranch: Array<{ sn: string; otherBranch: string; otherHolder: string }>;
  soldRecently: Array<{ sn: string; orderNo: string; orderDate: string }>;
  unknown: string[];
  notFound: NumberedSerialEntry[];
}

export async function runVerifyModeScanAction(input: {
  branch: string;
  sku: string;
  scannedSerials: string[];
}): Promise<{ success: boolean; result?: VerifyClassificationResult; message?: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    actionName: 'runVerifyModeScan',
    resourceTable: 'ground_zero_verifications',
    resourceId: `${input.branch}:${input.sku}`,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  const admin = createAdminClient();
  const branch = input.branch.trim();

  if (auth.user.role === 'SCR') {
    const scrBranch = await getScrAssignedBranch();
    const scrCanon = scrBranch?.locationName
      ? canonicalizeGroundZeroBranch(scrBranch.locationName).branch.toLowerCase()
      : '';
    const reqCanon = canonicalizeGroundZeroBranch(branch).branch.toLowerCase();
    if (!scrCanon || scrCanon !== reqCanon) {
      await logAuditEvent({
        tableName: 'ground_zero_verifications',
        recordId: `${branch}:${input.sku}`,
        action: 'ACCESS_DENIED',
        userId: auth.user.userId,
        newData: { reason: 'SCR_CROSS_BRANCH_VERIFY', assigned: scrBranch?.locationName, requested: branch },
      });
      return { success: false, message: 'Forbidden: SCR can only run Verify Mode for their assigned branch.' };
    }
  }

  const sku = canonicalizeSku(input.sku);
  const uniqueScanned = Array.from(
    new Set(
      input.scannedSerials
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length >= 4)
    )
  );

  // Load all baseline rows (to check current branch AND other branches)
  const { data: allBase } = await admin
    .from('ground_zero_baseline')
    .select('branch, sku, physical_qty, confirmed_serials')
    .eq('is_serialized', true);

  const currentRow = (allBase || []).find((r) => r.branch === branch && r.sku === sku);
  const expectedList: NumberedSerialEntry[] = Array.isArray(currentRow?.confirmed_serials)
    ? (currentRow!.confirmed_serials as NumberedSerialEntry[])
    : [];
  const expectedSet = new Set(expectedList.map((e) => e.sn.toUpperCase()));

  // Map SN -> { branch, holder } across all OTHER branches
  const otherBranchMap = new Map<string, { otherBranch: string; otherHolder: string }>();
  for (const r of allBase || []) {
    if (r.branch === branch && r.sku === sku) continue;
    for (const e of (r.confirmed_serials || []) as NumberedSerialEntry[]) {
      otherBranchMap.set(e.sn.toUpperCase(), {
        otherBranch: r.branch,
        otherHolder: e.holder,
      });
    }
  }

  // Check unclaimed pool + shs_sales for the scanned SNs
  const [uncRes, salesRes] = await Promise.all([
    uniqueScanned.length > 0
      ? admin
          .from('ground_zero_unclaimed')
          .select('serial_number')
          .in('serial_number', uniqueScanned)
      : Promise.resolve({ data: [] as any[] }),
    uniqueScanned.length > 0
      ? admin
          .from('shs_sales')
          .select('sn, order_no, order_date, amount_paid, order_status')
          .in('sn', uniqueScanned)
          .order('order_date', { ascending: false })
      : Promise.resolve({ data: [] as any[] }),
  ]);

  const unclaimedSet = new Set(
    (uncRes.data || []).map((u) => String(u.serial_number).toUpperCase())
  );
  const salesMap = new Map<string, { orderNo: string; orderDate: string }>();
  for (const s of salesRes.data || []) {
    const sn = String(s.sn || '').toUpperCase();
    if (!sn || salesMap.has(sn)) continue;
    if (Number(s.amount_paid || 0) > 0 && !String(s.order_status || '').toLowerCase().includes('pending')) {
      salesMap.set(sn, { orderNo: s.order_no, orderDate: s.order_date });
    }
  }

  const matched: string[] = [];
  const foundInUnclaimed: string[] = [];
  const foundInOtherBranch: Array<{ sn: string; otherBranch: string; otherHolder: string }> = [];
  const soldRecently: Array<{ sn: string; orderNo: string; orderDate: string }> = [];
  const unknown: string[] = [];

  for (const sn of uniqueScanned) {
    if (expectedSet.has(sn)) {
      matched.push(sn);
    } else if (unclaimedSet.has(sn)) {
      foundInUnclaimed.push(sn);
    } else if (otherBranchMap.has(sn)) {
      const info = otherBranchMap.get(sn)!;
      foundInOtherBranch.push({ sn, ...info });
    } else if (salesMap.has(sn)) {
      const sInfo = salesMap.get(sn)!;
      soldRecently.push({ sn, ...sInfo });
    } else {
      unknown.push(sn);
    }
  }

  const scannedSet = new Set(uniqueScanned);
  const notFound = expectedList.filter((e) => !scannedSet.has(e.sn.toUpperCase()));

  return {
    success: true,
    result: {
      branch,
      sku,
      expectedCount: expectedList.length,
      physicalTarget: currentRow?.physical_qty ?? 0,
      scannedCount: uniqueScanned.length,
      matched,
      foundInUnclaimed,
      foundInOtherBranch,
      soldRecently,
      unknown,
      notFound,
    },
  };
}

export async function saveVerifyModeSessionAction(input: {
  result: VerifyClassificationResult;
  notes?: string;
}): Promise<{ success: boolean; message: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    actionName: 'saveVerifyModeSession',
    resourceTable: 'ground_zero_verifications',
    resourceId: `${input.result.branch}:${input.result.sku}`,
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  if (auth.user.role === 'SCR') {
    const scrBranch = await getScrAssignedBranch();
    const scrCanon = scrBranch?.locationName
      ? canonicalizeGroundZeroBranch(scrBranch.locationName).branch.toLowerCase()
      : '';
    const reqCanon = canonicalizeGroundZeroBranch(input.result.branch).branch.toLowerCase();
    if (!scrCanon || scrCanon !== reqCanon) {
      await logAuditEvent({
        tableName: 'ground_zero_verifications',
        recordId: `${input.result.branch}:${input.result.sku}`,
        action: 'ACCESS_DENIED',
        userId: auth.user.userId,
        newData: { reason: 'SCR_CROSS_BRANCH_SAVE_VERIFY', assigned: scrBranch?.locationName, requested: input.result.branch },
      });
      return { success: false, message: 'Forbidden: SCR can only save Verify Mode sessions for their assigned branch.' };
    }
  }

  const admin = createAdminClient();
  const { result, notes } = input;
  const { error } = await admin.from('ground_zero_verifications').insert({
    branch: result.branch,
    sku: result.sku,
    scanned_by: auth.user.email,
    scanned_serials: [
      ...result.matched,
      ...result.foundInUnclaimed,
      ...result.foundInOtherBranch.map((x) => x.sn),
      ...result.soldRecently.map((x) => x.sn),
      ...result.unknown,
    ],
    matched_serials: result.matched,
    found_in_unclaimed: result.foundInUnclaimed,
    found_in_other_branch: result.foundInOtherBranch,
    unknown_serials: result.unknown,
    not_found_serials: result.notFound.map((x) => x.sn),
    sold_recently: result.soldRecently,
    status: 'PENDING_REVIEW',
    notes: notes || null,
  });

  if (error) return { success: false, message: `Failed to save session: ${error.message}` };
  revalidatePath('/shs/ground-zero');
  return {
    success: true,
    message: `Saved Verify Mode session for ${result.branch} (${result.sku}) for Admin review.`,
  };
}

export async function getVerifyModeSessionsAction() {
  const auth = await requireAccess({
    roles: ['ADMIN', 'SCR'],
    actionName: 'getVerifyModeSessions',
    resourceTable: 'ground_zero_verifications',
  });
  if (!auth.ok) return [];

  const admin = createAdminClient();
  const { data } = await admin
    .from('ground_zero_verifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(50);
  return data || [];
}

export async function approveVerifyModeSessionAction(
  sessionId: string
): Promise<{ success: boolean; message: string }> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const admin = createAdminClient();
  const { data: session } = await admin
    .from('ground_zero_verifications')
    .select('*')
    .eq('id', sessionId)
    .single();

  if (!session) return { success: false, message: 'Verification session not found.' };
  const nowIso = new Date().toISOString();

  // Build final verified serial list for this branch x SKU
  const matched: string[] = session.matched_serials || [];
  const fromUnclaimed: string[] = session.found_in_unclaimed || [];
  const fromOther: Array<{ sn: string; otherBranch: string; otherHolder: string }> =
    session.found_in_other_branch || [];
  const unknown: string[] = session.unknown_serials || [];
  const notFound: string[] = session.not_found_serials || [];

  const finalSerials: NumberedSerialEntry[] = [
    ...matched.map((sn) => ({
      num: 0,
      sn,
      holder: `${session.branch} Verified`,
      role: 'SCR' as const,
      source: 'VERIFY_MATCHED',
    })),
    ...fromUnclaimed.map((sn) => ({
      num: 0,
      sn,
      holder: `${session.branch} Verified`,
      role: 'SCR' as const,
      source: 'VERIFY_FROM_UNCLAIMED',
    })),
    ...fromOther.map((o) => ({
      num: 0,
      sn: o.sn,
      holder: `${session.branch} Verified`,
      role: 'SCR' as const,
      source: `VERIFY_MOVED_FROM_${o.otherBranch}`,
    })),
    ...unknown.map((sn) => ({
      num: 0,
      sn,
      holder: `${session.branch} Verified`,
      role: 'SCR' as const,
      source: 'VERIFY_UNKNOWN_ASSIGNED',
    })),
  ];
  finalSerials.forEach((item, idx) => {
    item.num = idx + 1;
  });

  // 1. Update this branch x SKU baseline row
  await admin.from('ground_zero_baseline').upsert(
    {
      branch: session.branch,
      sku: session.sku,
      is_serialized: true,
      physical_qty: finalSerials.length,
      system_qty: finalSerials.length,
      variance: 0,
      status: 'VERIFIED',
      confirmed_serials: finalSerials,
      updated_at: nowIso,
    },
    { onConflict: 'branch,sku' }
  );

  // 2. Mark claimed Unclaimed serials as ASSIGNED
  if (fromUnclaimed.length > 0) {
    await admin
      .from('ground_zero_unclaimed')
      .update({ status: 'ASSIGNED', assigned_branch: session.branch, updated_at: nowIso })
      .in('serial_number', fromUnclaimed);
  }

  // 3. Remove moved serials from their old branches
  for (const moved of fromOther) {
    const { data: oldRow } = await admin
      .from('ground_zero_baseline')
      .select('id, physical_qty, confirmed_serials')
      .eq('branch', moved.otherBranch)
      .eq('sku', session.sku)
      .maybeSingle();

    if (oldRow && Array.isArray(oldRow.confirmed_serials)) {
      const remaining = (oldRow.confirmed_serials as NumberedSerialEntry[])
        .filter((e) => e.sn.toUpperCase() !== moved.sn.toUpperCase())
        .map((e, idx) => ({ ...e, num: idx + 1 }));
      const variance = remaining.length - (oldRow.physical_qty ?? 0);
      await admin
        .from('ground_zero_baseline')
        .update({
          confirmed_serials: remaining,
          system_qty: remaining.length,
          variance,
          status: variance === 0 ? 'MATCHED' : variance < 0 ? 'SHORTFALL' : 'SURPLUS',
          updated_at: nowIso,
        })
        .eq('id', oldRow.id);
    }
  }

  // 4. Move unverified Not Found surplus serials to Unclaimed pool
  if (notFound.length > 0) {
    await admin.from('ground_zero_unclaimed').upsert(
      notFound.map((sn) => ({
        serial_number: sn,
        sku: session.sku,
        source_branch: session.branch,
        source_holder: 'Verify Mode Surplus',
        reason: 'SURPLUS_NOT_FOUND_IN_SCAN',
        status: 'UNCLAIMED',
        updated_at: nowIso,
      })),
      { onConflict: 'serial_number' }
    );
  }

  // 5. Mark verification session APPROVED
  await admin
    .from('ground_zero_verifications')
    .update({
      status: 'APPROVED',
      reviewed_by: auth.email,
      reviewed_at: nowIso,
    })
    .eq('id', sessionId);

  try {
    await replayLiveShsLedger({ syncInventoryUnits: true });
  } catch {
    // non-fatal
  }

  revalidatePath('/shs/ground-zero');
  revalidatePath('/shs/records');
  revalidatePath('/shs/wallets');
  revalidatePath('/scan');
  return {
    success: true,
    message: `Approved ${session.branch} (${session.sku}): ${finalSerials.length} verified serials locked, ${notFound.length} missing moved to Unclaimed.`,
  };
}

export async function getUnclaimedPoolAction(opts?: { search?: string; page?: number }) {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'getUnclaimedPool',
    resourceTable: 'ground_zero_unclaimed',
  });
  if (!auth.ok) return { rows: [], total: 0 };

  const admin = createAdminClient();
  const page = Math.max(1, opts?.page ?? 1);
  const pageSize = 50;
  const from = (page - 1) * pageSize;
  const q = (opts?.search || '').trim();

  let query = admin
    .from('ground_zero_unclaimed')
    .select('*', { count: 'exact' })
    .eq('status', 'UNCLAIMED');

  if (q) {
    const safe = q.replace(/[,%()]/g, '');
    query = query.or(
      `serial_number.ilike.%${safe}%,sku.ilike.%${safe}%,source_branch.ilike.%${safe}%,source_holder.ilike.%${safe}%`
    );
  }

  const { data, count } = await query
    .order('updated_at', { ascending: false })
    .range(from, from + pageSize - 1);

  return { rows: data || [], total: count ?? 0 };
}

export async function assignUnclaimedSerialAction(
  serialNumber: string,
  targetBranch: string
): Promise<{ success: boolean; message: string }> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const { data: unc } = await admin
    .from('ground_zero_unclaimed')
    .select('*')
    .eq('serial_number', serialNumber)
    .single();
  if (!unc) return { success: false, message: 'Serial not found in Unclaimed pool.' };

  // Add to target branch baseline row
  const { data: baseRow } = await admin
    .from('ground_zero_baseline')
    .select('*')
    .eq('branch', targetBranch)
    .eq('sku', unc.sku)
    .maybeSingle();

  const existingSerials: NumberedSerialEntry[] = Array.isArray(baseRow?.confirmed_serials)
    ? (baseRow!.confirmed_serials as NumberedSerialEntry[])
    : [];

  if (!existingSerials.some((e) => e.sn.toUpperCase() === serialNumber.toUpperCase())) {
    existingSerials.push({
      num: existingSerials.length + 1,
      sn: serialNumber,
      holder: `${targetBranch} Assigned`,
      role: 'SCR',
      source: 'ASSIGNED_FROM_UNCLAIMED',
    });
  }

  const physQty = baseRow?.physical_qty ?? existingSerials.length;
  const variance = existingSerials.length - physQty;
  await admin.from('ground_zero_baseline').upsert(
    {
      branch: targetBranch,
      sku: unc.sku,
      is_serialized: true,
      physical_qty: physQty,
      system_qty: existingSerials.length,
      variance,
      status: variance === 0 ? 'MATCHED' : variance < 0 ? 'SHORTFALL' : 'SURPLUS',
      confirmed_serials: existingSerials,
      updated_at: nowIso,
    },
    { onConflict: 'branch,sku' }
  );

  await admin
    .from('ground_zero_unclaimed')
    .update({ status: 'ASSIGNED', assigned_branch: targetBranch, updated_at: nowIso })
    .eq('serial_number', serialNumber);

  revalidatePath('/shs/ground-zero');
  return { success: true, message: `Assigned ${serialNumber} to ${targetBranch}.` };
}

export async function lockGroundZeroBaselineAction(input: {
  asOfDate: string;
  notes?: string;
}): Promise<{ success: boolean; message: string }> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const parsedDate = new Date(input.asOfDate);
  if (Number.isNaN(parsedDate.getTime())) {
    return { success: false, message: 'Please provide a valid Ground Zero As-Of Date & Time.' };
  }

  const admin = createAdminClient();
  const asOfIso = parsedDate.toISOString();
  const nowIso = new Date().toISOString();

  await admin
    .from('ground_zero_baseline')
    .update({ as_of_date: asOfIso, status: 'LOCKED', updated_at: nowIso })
    .neq('id', '00000000-0000-0000-0000-000000000000');

  await admin.from('ground_zero_config').upsert(
    {
      id: 'default',
      is_locked: true,
      as_of_date: asOfIso,
      locked_by: auth.email,
      locked_at: nowIso,
      notes: input.notes || null,
      updated_at: nowIso,
    },
    { onConflict: 'id' }
  );

  try {
    await replayLiveShsLedger({ syncInventoryUnits: true });
  } catch {
    // non-fatal
  }

  revalidatePath('/shs/ground-zero');
  revalidatePath('/shs/records');
  revalidatePath('/shs/wallets');
  revalidatePath('/scan');
  return {
    success: true,
    message: `Ground Zero Baseline LOCKED as of ${parsedDate.toLocaleString()}. Only movements after this timestamp will update balances.`,
  };
}

export async function unlockGroundZeroBaselineAction(): Promise<{
  success: boolean;
  message: string;
}> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const admin = createAdminClient();
  await admin
    .from('ground_zero_config')
    .update({ is_locked: false, updated_at: new Date().toISOString() })
    .eq('id', 'default');

  revalidatePath('/shs/ground-zero');
  return { success: true, message: 'Ground Zero Baseline unlocked for edits.' };
}

export async function runOngoingSerialGuardAction(): Promise<{
  success: boolean;
  message: string;
  newAlerts: number;
}> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized', newAlerts: 0 };

  const admin = createAdminClient();
  const { data: cfg } = await admin
    .from('ground_zero_config')
    .select('as_of_date')
    .eq('id', 'default')
    .maybeSingle();

  const cutoff = cfg?.as_of_date || new Date(Date.now() - 7 * 86400_000).toISOString();

  // Build known SN -> branch map from ground_zero_baseline
  const { data: baseRows } = await admin
    .from('ground_zero_baseline')
    .select('branch, sku, confirmed_serials')
    .eq('is_serialized', true);

  const snBranchMap = new Map<string, { branch: string; sku: string }>();
  for (const r of baseRows || []) {
    for (const e of (r.confirmed_serials || []) as NumberedSerialEntry[]) {
      snBranchMap.set(e.sn.toUpperCase(), { branch: r.branch, sku: r.sku });
    }
  }

  // Check post-cutoff paid sales
  const { data: recentSales } = await admin
    .from('shs_sales')
    .select('order_no, sn, branch, amount_paid, order_status')
    .gte('order_date', cutoff)
    .limit(1000);

  const alerts: any[] = [];
  for (const s of recentSales || []) {
    const sn = String(s.sn || '').trim().toUpperCase();
    if (!sn) continue;
    if (Number(s.amount_paid || 0) <= 0 || String(s.order_status || '').toLowerCase().includes('pending')) {
      continue;
    }
    const { branch: saleBranch } = canonicalizeGroundZeroBranch(s.branch);
    const known = snBranchMap.get(sn);
    if (!known) {
      alerts.push({
        serial_number: sn,
        sku: null,
        event_type: 'SALE',
        reference_no: s.order_no,
        event_branch: saleBranch,
        recorded_branch: null,
        alert_type: 'NOT_IN_ANY_WALLET',
        status: 'OPEN',
      });
    } else if (saleBranch !== 'Unclaimed' && known.branch.toLowerCase() !== saleBranch.toLowerCase()) {
      alerts.push({
        serial_number: sn,
        sku: known.sku,
        event_type: 'SALE',
        reference_no: s.order_no,
        event_branch: saleBranch,
        recorded_branch: known.branch,
        alert_type: 'CROSS_BRANCH_MISMATCH',
        status: 'OPEN',
      });
    }
  }

  if (alerts.length > 0) {
    await admin
      .from('ground_zero_serial_alerts')
      .upsert(alerts, { onConflict: 'serial_number,event_type,reference_no', ignoreDuplicates: true });
  }

  revalidatePath('/shs/ground-zero');
  return {
    success: true,
    message: `Ongoing Serial Guard checked ${(recentSales || []).length} post-cutoff sales and logged ${alerts.length} alert(s).`,
    newAlerts: alerts.length,
  };
}

export async function getSerialGuardAlertsAction() {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'getSerialGuardAlerts',
    resourceTable: 'ground_zero_serial_alerts',
  });
  if (!auth.ok) return [];

  const admin = createAdminClient();
  const { data } = await admin
    .from('ground_zero_serial_alerts')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100);
  return data || [];
}

export async function resolveSerialGuardAlertAction(
  alertId: string,
  status: 'RESOLVED' | 'DISMISSED'
): Promise<{ success: boolean; message: string }> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const admin = createAdminClient();
  await admin
    .from('ground_zero_serial_alerts')
    .update({ status, resolved_by: auth.email, resolved_at: new Date().toISOString() })
    .eq('id', alertId);

  revalidatePath('/shs/ground-zero');
  return { success: true, message: `Alert marked as ${status}.` };
}

/**
 * Re-reconciles the existing physical stock rows in `ground_zero_baseline`
 * against the latest live Active Bluetti CRM custody snapshot (excluding
 * Inactive/Abnormal staff, Closed Branches, and Non-PAYGO retail Power Stations).
 */
export async function refreshGroundZeroLiveCrmAction(): Promise<{
  success: boolean;
  message: string;
}> {
  const auth = await verifyAdminUser('refreshGroundZeroLiveCrm');
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const admin = createAdminClient();
  const { data: cfg } = await admin
    .from('ground_zero_config')
    .select('is_locked')
    .eq('id', 'default')
    .maybeSingle();

  if (cfg?.is_locked) {
    return {
      success: false,
      message: 'Ground Zero Baseline is LOCKED. Unlock it first to refresh against live CRM.',
    };
  }

  const { branchSkuMap, branchAccMap, unclaimedList, usedLiveCrm } =
    await computeLiveSerialsSnapshot(admin);

  if (!usedLiveCrm) {
    return {
      success: false,
      message: 'Live Bluetti CRM custody snapshot has not synced yet. Run Auto-Sync first.',
    };
  }

  // Load current physical baseline rows
  const existingRows: any[] = [];
  for (let off = 0; ; off += 1000) {
    const { data } = await admin
      .from('ground_zero_baseline')
      .select('branch, sku, is_serialized, physical_qty')
      .range(off, off + 999);
    if (!data || data.length === 0) break;
    existingRows.push(...data);
    if (data.length < 1000) break;
  }

  const nowIso = new Date().toISOString();
  const updatedRows: any[] = [];
  const seenKeys = new Set<string>();
  let matched = 0;
  let shortfalls = 0;
  let surpluses = 0;
  let nonPaygo = 0;

  for (const r of existingRows) {
    const canon = canonicalizeGroundZeroBranch(r.branch);
    const branch = !canon.isUnclaimed ? canon.branch : String(r.branch || '').trim();
    const sku = canonicalizeSku(r.sku);
    if (!branch || !sku) continue;
    if (isClosedShsBranch(branch) && Number(r.physical_qty || 0) === 0) continue;

    const key = `${branch}:::${sku}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const physQty = Number(r.physical_qty || 0);
    if (isAccessorySku(sku)) {
      const liveAccQty = branchAccMap ? (branchAccMap.get(key) ?? 0) : physQty;
      const variance = liveAccQty - physQty;
      updatedRows.push({
        branch,
        sku,
        is_serialized: false,
        physical_qty: physQty,
        system_qty: liveAccQty,
        variance,
        status: variance === 0 ? 'MATCHED' : variance < 0 ? 'SHORTFALL' : 'SURPLUS',
        confirmed_serials: [],
        updated_at: nowIso,
      });
      continue;
    }

    const serials = branchSkuMap.get(key) || [];
    const sysQty = serials.length;

    if (sysQty === 0 && isNonPaygoPowerStationSku(sku)) {
      nonPaygo += 1;
      updatedRows.push({
        branch,
        sku,
        is_serialized: false,
        physical_qty: physQty,
        system_qty: 0,
        variance: 0,
        status: 'NON_PAYGO',
        confirmed_serials: [],
        updated_at: nowIso,
      });
      continue;
    }

    const variance = sysQty - physQty;
    const status = variance === 0 ? 'MATCHED' : variance < 0 ? 'SHORTFALL' : 'SURPLUS';
    if (status === 'MATCHED') matched += 1;
    else if (status === 'SHORTFALL') shortfalls += 1;
    else surpluses += 1;

    updatedRows.push({
      branch,
      sku,
      is_serialized: true,
      physical_qty: physQty,
      system_qty: sysQty,
      variance,
      status,
      confirmed_serials: serials,
      updated_at: nowIso,
    });
  }

  // Add any Active Branch x SKU holding serials in live CRM that had 0 physical rows
  for (const [key, serials] of branchSkuMap.entries()) {
    if (seenKeys.has(key) || serials.length === 0) continue;
    const [branch, sku] = key.split(':::');
    if (isAccessorySku(sku) || isClosedShsBranch(branch)) continue;
    surpluses += 1;
    updatedRows.push({
      branch,
      sku,
      is_serialized: true,
      physical_qty: 0,
      system_qty: serials.length,
      variance: serials.length,
      status: 'SURPLUS',
      confirmed_serials: serials,
      updated_at: nowIso,
    });
  }

  await admin.from('ground_zero_baseline').delete().neq('id', '00000000-0000-0000-0000-000000000000');
  for (let i = 0; i < updatedRows.length; i += 200) {
    await admin
      .from('ground_zero_baseline')
      .upsert(updatedRows.slice(i, i + 200), { onConflict: 'branch,sku' });
  }

  // Refresh unclaimed pool with inactive-staff & closed-branch serials
  if (unclaimedList.length > 0) {
    const payloads = unclaimedList.map((u) => ({
      ...u,
      status: 'UNCLAIMED',
      updated_at: nowIso,
    }));
    for (let i = 0; i < payloads.length; i += 200) {
      await admin
        .from('ground_zero_unclaimed')
        .upsert(payloads.slice(i, i + 200), { onConflict: 'serial_number' });
    }
  }

  revalidatePath('/shs/ground-zero');
  return {
    success: true,
    message: `Reconciled against Live Active Bluetti CRM: ${matched} matched, ${surpluses} surpluses, ${shortfalls} shortfalls, ${nonPaygo} non-PAYGO power stations separated, ${unclaimedList.length} inactive/closed-branch serials isolated.`,
  };
}
