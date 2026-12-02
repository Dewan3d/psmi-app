'use server';

// ============================================================
// PSMI System — Phase 5: Unified Personal Staff Wallets
// ("Newton's Law" — Keyed by immutable staff_id)
// ============================================================
// - Purely additive: reads Ground Zero baseline & post-cutoff
//   events into staff_wallet_movements without altering
//   inventory_units or ground_zero_baseline counts.
// - Promotions (DSA -> TSE -> SCR) keep the exact same staff_id
//   (crm_code e.g. BGO...) so all holdings & history stay unified.
// ============================================================

import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { canonicalizeGroundZeroBranch, canonicalizeSku } from '@/lib/shs/ground-zero-engine';
import {
  clearLiveLedgerSnapshotCache,
  fetchAllParallel,
  invalidateShsCloudSnapshots,
  makeBranchStoreWallet,
  replayLiveShsLedger,
  resolveGroundZeroCutoffIso,
} from '@/lib/shs/live-ledger-engine';

export interface StaffWalletSummary {
  staffId: string;
  staffName: string;
  currentRole: string;
  rolesSeen: string[];
  isPromoted: boolean;
  branch: string;
  isActive: boolean;
  serializedCount: number;
  accessoryUnits: number;
  movementCount: number;
  lastEventAt: string | null;
}

export interface StaffWalletMovementRow {
  id: string;
  staff_id: string;
  staff_name: string;
  staff_role: string;
  branch: string;
  sku: string;
  is_serialized: boolean;
  serial_number: string | null;
  qty_delta: number;
  event_type: string;
  source_ref: string;
  counterparty: string | null;
  notes: string | null;
  event_at: string;
}

export interface StaffWalletDetail {
  ok: boolean;
  error?: string;
  summary: StaffWalletSummary | null;
  heldSerials: Array<{ serialNumber: string; sku: string; since: string; source: string }>;
  accessoryBalances: Array<{ sku: string; qty: number }>;
  movements: StaffWalletMovementRow[];
}

export interface StaffWalletsOverviewResult {
  ok: boolean;
  migrationNeeded?: boolean;
  error?: string;
  isScr: boolean;
  myBranch: string | null;
  asOfDate: string | null;
  isGroundZeroLocked: boolean;
  branches: string[];
  wallets: StaffWalletSummary[];
  totals: {
    staffCount: number;
    promotedCount: number;
    totalSerializedHeld: number;
    totalAccessoryUnits: number;
    totalMovements: number;
  };
}

async function fetchAllRoster(admin: ReturnType<typeof createAdminClient>) {
  return fetchAllParallel<{
    id: string;
    crm_code: string | null;
    staff_name: string;
    branch: string;
    role: string;
    is_active: boolean;
  }>(
    (from, to) =>
      admin
        .from('shs_staff_roster')
        .select('id, crm_code, staff_name, branch, role, is_active')
        .order('id', { ascending: true })
        .range(from, to),
    3,
    1000
  );
}

async function fetchAllWalletMovements(
  admin: ReturnType<typeof createAdminClient>,
  branchFilter?: string | null
): Promise<{ rows: StaffWalletMovementRow[]; migrationNeeded: boolean }> {
  const pageSize = 1000;
  const buildPage = (from: number, to: number) => {
    let q = admin
      .from('staff_wallet_movements')
      .select('*')
      .order('event_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to);
    if (branchFilter) {
      q = q.ilike('branch', branchFilter);
    }
    return q;
  };

  // Fetch page 0 first: handles migration probe + 1-query fast path for single-branch SCR views
  const first = await buildPage(0, pageSize - 1);
  if (first.error) {
    const msg = first.error.message || '';
    if (msg.includes('does not exist') || msg.includes('schema cache')) {
      return { rows: [], migrationNeeded: true };
    }
    console.error('[fetchAllWalletMovements] Supabase error:', first.error);
    return { rows: [], migrationNeeded: false };
  }

  const firstRows = (first.data || []) as StaffWalletMovementRow[];
  if (firstRows.length < pageSize) {
    return { rows: firstRows, migrationNeeded: false };
  }

  // Remaining pages in parallel waves of 6
  const rest = await fetchAllParallel<StaffWalletMovementRow>(
    (from, to) => buildPage(from + pageSize, to + pageSize),
    6,
    pageSize
  );

  return { rows: [...firstRows, ...rest], migrationNeeded: false };
}

// ── 1. SYNC / REPLAY STAFF WALLETS (IDEMPOTENT, POST-CUTOFF) ───
export async function syncStaffWalletsAction(): Promise<{
  success: boolean;
  message: string;
  insertedOpening: number;
  insertedPostCutoff: number;
  serialGuardAlerts: number;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'syncStaffWallets',
    resourceTable: 'staff_wallet_movements',
    logSuccess: true,
  });
  if (!auth.ok) {
    return {
      success: false,
      message: auth.error,
      insertedOpening: 0,
      insertedPostCutoff: 0,
      serialGuardAlerts: 0,
    };
  }

  const admin = createAdminClient();

  // Check table exists
  const probe = await admin.from('staff_wallet_movements').select('id').limit(1);
  if (probe.error && probe.error.message.includes('does not exist')) {
    return {
      success: false,
      message:
        'Please run supabase/migrations/20261130_phase5_staff_wallets.sql in Supabase SQL Editor first.',
      insertedOpening: 0,
      insertedPostCutoff: 0,
      serialGuardAlerts: 0,
    };
  }

  const res = await replayLiveShsLedger({ syncInventoryUnits: true });

  revalidatePath('/shs/wallets');
  revalidatePath('/shs/records');
  revalidatePath('/scan');
  return {
    success: res.success,
    message: res.message,
    insertedOpening: res.openingRows,
    insertedPostCutoff: res.postCutoffTransfers + res.postCutoffSales + res.postCutoffAftersales,
    serialGuardAlerts: res.serialGuardAlerts,
  };
}

// ── 2. NON-BLOCKING HOOK FOR /scan MOVEMENTS ───────────────────
export async function recordBranchScanWalletEvent(input: {
  actorUserId: string;
  actorName: string;
  actorRole: string;
  branchName: string;
  eventType: 'BRANCH_SCAN_OUT' | 'BRANCH_SCAN_IN' | 'CLAIM_OUT' | 'CLAIM_IN';
  trackingNumber: string;
  counterparty: string;
  serials: Array<{ serialNumber: string; sku: string }>;
  accessories: Array<{ sku: string; qty: number }>;
  notes?: string;
}): Promise<void> {
  try {
    const admin = createAdminClient();
    const isDebit = input.eventType === 'BRANCH_SCAN_OUT' || input.eventType === 'CLAIM_OUT';
    const sign = isDebit ? -1 : 1;
    const nowIso = new Date().toISOString();

    const store = makeBranchStoreWallet(input.branchName);
    const branchClean = store.branch;

    // For outgoing serialized units, look up the current holder wallet in staff_wallet_movements
    // so we debit whoever currently holds the SN (preserving Newton's Law conservation).
    const holderBySn = new Map<
      string,
      { staffId: string; staffName: string; staffRole: string; branch: string }
    >();
    if (isDebit && input.serials.length > 0) {
      const snList = input.serials.map((s) => s.serialNumber.trim().toUpperCase()).filter(Boolean);
      const { data: snMoves } = await admin
        .from('staff_wallet_movements')
        .select('staff_id, staff_name, staff_role, branch, serial_number, qty_delta, event_at')
        .in('serial_number', snList)
        .order('event_at', { ascending: true });

      const netBySnStaff = new Map<string, Map<string, { qty: number; meta: any }>>();
      for (const m of snMoves || []) {
        const sn = String(m.serial_number || '').trim().toUpperCase();
        if (!sn) continue;
        let sm = netBySnStaff.get(sn);
        if (!sm) {
          sm = new Map();
          netBySnStaff.set(sn, sm);
        }
        const prev = sm.get(m.staff_id);
        sm.set(m.staff_id, {
          qty: (prev?.qty || 0) + Number(m.qty_delta || 0),
          meta: m,
        });
      }
      for (const [sn, sm] of netBySnStaff.entries()) {
        for (const [staffId, info] of sm.entries()) {
          if (info.qty > 0) {
            holderBySn.set(sn, {
              staffId,
              staffName: info.meta.staff_name,
              staffRole: info.meta.staff_role,
              branch: info.meta.branch,
            });
            break;
          }
        }
      }
    }

    const rows: Array<Record<string, any>> = [];
    for (const s of input.serials) {
      const sn = s.serialNumber.trim().toUpperCase();
      if (!sn) continue;
      const targetWallet = (isDebit && holderBySn.get(sn)) || store;
      rows.push({
        staff_id: targetWallet.staffId,
        staff_name: targetWallet.staffName,
        staff_role: targetWallet.staffRole,
        branch: isDebit ? targetWallet.branch : branchClean,
        sku: canonicalizeSku(s.sku) || 'UNKNOWN',
        is_serialized: true,
        serial_number: sn,
        qty_delta: sign,
        event_type: input.eventType,
        source_ref: `${input.eventType}:${input.trackingNumber}:${sn}`,
        counterparty: input.counterparty,
        notes: input.notes
          ? `${input.notes} (by ${input.actorName})`
          : `Scanned by ${input.actorName}`,
        event_at: nowIso,
      });
    }
    for (const a of input.accessories) {
      if (a.qty <= 0) continue;
      const sku = canonicalizeSku(a.sku);
      if (!sku) continue;
      rows.push({
        staff_id: store.staffId,
        staff_name: store.staffName,
        staff_role: store.staffRole,
        branch: branchClean,
        sku,
        is_serialized: false,
        serial_number: null,
        qty_delta: sign * a.qty,
        event_type: input.eventType,
        source_ref: `${input.eventType}:${input.trackingNumber}:ACC:${sku}`,
        counterparty: input.counterparty,
        notes: input.notes
          ? `${input.notes} (by ${input.actorName})`
          : `Scanned by ${input.actorName}`,
        event_at: nowIso,
      });
    }

    if (rows.length > 0) {
      await admin
        .from('staff_wallet_movements')
        .upsert(rows, { onConflict: 'staff_id,source_ref', ignoreDuplicates: true });
      await invalidateShsCloudSnapshots(['live_branch_snapshot_v1']);
      clearLiveLedgerSnapshotCache();
    }
  } catch {
    // Non-blocking: never fail /scan if Phase 5 SQL migration hasn't been run yet
  }
}

// ── 3. READ WALLETS OVERVIEW (BRANCH-SCOPED FOR SCR) ───────────
export async function getStaffWalletsOverviewAction(): Promise<StaffWalletsOverviewResult> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'getStaffWalletsOverview',
    resourceTable: 'staff_wallet_movements',
  });

  if (!auth.ok) {
    return {
      ok: false,
      error: auth.error,
      isScr: false,
      myBranch: null,
      asOfDate: null,
      isGroundZeroLocked: false,
      branches: [],
      wallets: [],
      totals: {
        staffCount: 0,
        promotedCount: 0,
        totalSerializedHeld: 0,
        totalAccessoryUnits: 0,
        totalMovements: 0,
      },
    };
  }

  const isScr = auth.user.role === 'SCR';
  const admin = createAdminClient();

  let myBranch: string | null = null;
  if (isScr && auth.user.locationId) {
    const { data: loc } = await admin
      .from('locations')
      .select('name')
      .eq('id', auth.user.locationId)
      .maybeSingle();
    myBranch = loc?.name || null;
  }

  const [{ data: gzConfig }, roster, { rows: movements, migrationNeeded }] = await Promise.all([
    admin
      .from('ground_zero_config')
      .select('is_locked, as_of_date, source_filename, updated_at')
      .eq('id', 'default')
      .maybeSingle(),
    fetchAllRoster(admin),
    fetchAllWalletMovements(admin, isScr ? myBranch : null),
  ]);

  const effectiveAsOfIso = gzConfig ? resolveGroundZeroCutoffIso(gzConfig) : null;

  if (migrationNeeded) {
    return {
      ok: true,
      migrationNeeded: true,
      isScr,
      myBranch,
      asOfDate: effectiveAsOfIso,
      isGroundZeroLocked: Boolean(gzConfig?.is_locked),
      branches: [],
      wallets: [],
      totals: {
        staffCount: 0,
        promotedCount: 0,
        totalSerializedHeld: 0,
        totalAccessoryUnits: 0,
        totalMovements: 0,
      },
    };
  }

  const rosterByCode = new Map<string, (typeof roster)[number]>();
  for (const r of roster) {
    if (r.crm_code) rosterByCode.set(r.crm_code, r);
    rosterByCode.set(`ROSTER:${r.id}`, r);
  }

  // Group movements by staff_id
  const grouped = new Map<
    string,
    {
      staffId: string;
      staffName: string;
      currentRole: string;
      rolesSet: Set<string>;
      branch: string;
      isActive: boolean;
      serialBalances: Map<string, number>;
      accessoryBalances: Map<string, number>;
      movementCount: number;
      lastEventAt: string | null;
    }
  >();

  for (const m of movements) {
    let entry = grouped.get(m.staff_id);
    if (!entry) {
      const rosterRec = rosterByCode.get(m.staff_id);
      const rawBr = rosterRec?.branch || m.branch;
      const canonBr = canonicalizeGroundZeroBranch(rawBr);
      entry = {
        staffId: m.staff_id,
        staffName: rosterRec?.staff_name || m.staff_name,
        currentRole: rosterRec?.role || m.staff_role,
        rolesSet: new Set<string>(),
        branch: !canonBr.isUnclaimed ? canonBr.branch : rawBr,
        isActive: rosterRec ? rosterRec.is_active : true,
        serialBalances: new Map(),
        accessoryBalances: new Map(),
        movementCount: 0,
        lastEventAt: m.event_at,
      };
      grouped.set(m.staff_id, entry);
    }

    if (m.staff_role) entry.rolesSet.add(m.staff_role);
    if (entry.currentRole) entry.rolesSet.add(entry.currentRole);
    entry.movementCount += 1;
    if (!entry.lastEventAt || m.event_at > entry.lastEventAt) {
      entry.lastEventAt = m.event_at;
    }

    if (m.is_serialized && m.serial_number) {
      entry.serialBalances.set(
        m.serial_number,
        (entry.serialBalances.get(m.serial_number) || 0) + m.qty_delta
      );
    } else {
      entry.accessoryBalances.set(
        m.sku,
        (entry.accessoryBalances.get(m.sku) || 0) + m.qty_delta
      );
    }
  }

  const wallets: StaffWalletSummary[] = [];
  const branchSet = new Set<string>();
  let totalSerializedHeld = 0;
  let totalAccessoryUnits = 0;
  let promotedCount = 0;

  for (const g of grouped.values()) {
    let serializedCount = 0;
    for (const qty of g.serialBalances.values()) {
      if (qty > 0) serializedCount += qty;
    }
    let accessoryUnits = 0;
    for (const qty of g.accessoryBalances.values()) {
      if (qty > 0) accessoryUnits += qty;
    }

    const rolesSeen = Array.from(g.rolesSet);
    const isPromoted = rolesSeen.length > 1;
    if (isPromoted) promotedCount += 1;

    totalSerializedHeld += serializedCount;
    totalAccessoryUnits += accessoryUnits;
    if (g.branch) branchSet.add(g.branch);

    wallets.push({
      staffId: g.staffId,
      staffName: g.staffName,
      currentRole: g.currentRole,
      rolesSeen,
      isPromoted,
      branch: g.branch,
      isActive: g.isActive,
      serializedCount,
      accessoryUnits,
      movementCount: g.movementCount,
      lastEventAt: g.lastEventAt,
    });
  }

  wallets.sort(
    (a, b) =>
      b.serializedCount + b.accessoryUnits - (a.serializedCount + a.accessoryUnits) ||
      a.staffName.localeCompare(b.staffName)
  );

  return {
    ok: true,
    isScr,
    myBranch,
    asOfDate: effectiveAsOfIso,
    isGroundZeroLocked: Boolean(gzConfig?.is_locked),
    branches: Array.from(branchSet).sort(),
    wallets,
    totals: {
      staffCount: wallets.length,
      promotedCount,
      totalSerializedHeld,
      totalAccessoryUnits,
      totalMovements: movements.length,
    },
  };
}

// ── 4. SINGLE STAFF WALLET DRILL-DOWN ──────────────────────────
export async function getStaffWalletDetailAction(staffId: string): Promise<StaffWalletDetail> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'getStaffWalletDetail',
    resourceTable: 'staff_wallet_movements',
    resourceId: staffId,
  });

  if (!auth.ok) {
    return { ok: false, error: auth.error, summary: null, heldSerials: [], accessoryBalances: [], movements: [] };
  }

  const admin = createAdminClient();
  const movements: StaffWalletMovementRow[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data: rows, error } = await admin
      .from('staff_wallet_movements')
      .select('*')
      .eq('staff_id', staffId)
      .order('event_at', { ascending: false })
      .range(from, from + pageSize - 1);

    if (error) {
      return { ok: false, error: error.message, summary: null, heldSerials: [], accessoryBalances: [], movements: [] };
    }
    if (!rows || rows.length === 0) break;
    movements.push(...(rows as StaffWalletMovementRow[]));
    if (rows.length < pageSize) break;
  }

  if (movements.length === 0) {
    return { ok: true, summary: null, heldSerials: [], accessoryBalances: [], movements: [] };
  }

  // Enforce SCR branch isolation
  if (auth.user.role === 'SCR' && auth.user.locationId) {
    const { data: loc } = await admin
      .from('locations')
      .select('name')
      .eq('id', auth.user.locationId)
      .maybeSingle();
    const myBranch = (loc?.name || '').trim().toLowerCase();
    const belongsToBranch = movements.some((m) => m.branch.trim().toLowerCase() === myBranch);
    if (!belongsToBranch) {
      return {
        ok: false,
        error: 'Forbidden: This staff wallet belongs to another branch.',
        summary: null,
        heldSerials: [],
        accessoryBalances: [],
        movements: [],
      };
    }
  }

  // Compute current held serials & accessory balances
  const serialNet = new Map<string, { qty: number; sku: string; since: string; source: string }>();
  const accNet = new Map<string, number>();
  const rolesSet = new Set<string>();

  for (const m of [...movements].reverse()) {
    if (m.staff_role) rolesSet.add(m.staff_role);
    if (m.is_serialized && m.serial_number) {
      const prev = serialNet.get(m.serial_number);
      serialNet.set(m.serial_number, {
        qty: (prev?.qty || 0) + m.qty_delta,
        sku: m.sku,
        since: m.event_at,
        source: m.event_type,
      });
    } else {
      accNet.set(m.sku, (accNet.get(m.sku) || 0) + m.qty_delta);
    }
  }

  const heldSerials = Array.from(serialNet.entries())
    .filter(([, v]) => v.qty > 0)
    .map(([serialNumber, v]) => ({ serialNumber, sku: v.sku, since: v.since, source: v.source }))
    .sort((a, b) => a.sku.localeCompare(b.sku) || a.serialNumber.localeCompare(b.serialNumber));

  const accessoryBalances = Array.from(accNet.entries())
    .filter(([, qty]) => qty > 0)
    .map(([sku, qty]) => ({ sku, qty }))
    .sort((a, b) => b.qty - a.qty);

  const latest = movements[0];
  const rolesSeen = Array.from(rolesSet);

  return {
    ok: true,
    summary: {
      staffId,
      staffName: latest.staff_name,
      currentRole: latest.staff_role,
      rolesSeen,
      isPromoted: rolesSeen.length > 1,
      branch: latest.branch,
      isActive: true,
      serializedCount: heldSerials.length,
      accessoryUnits: accessoryBalances.reduce((s, a) => s + a.qty, 0),
      movementCount: movements.length,
      lastEventAt: latest.event_at,
    },
    heldSerials,
    accessoryBalances,
    movements,
  };
}
