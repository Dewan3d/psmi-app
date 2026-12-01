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

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

async function fetchAllRoster(admin: ReturnType<typeof createAdminClient>) {
  const all: Array<{
    id: string;
    crm_code: string | null;
    staff_name: string;
    branch: string;
    role: string;
    is_active: boolean;
  }> = [];

  const pageSize = 1000;
  let from = 0;
  while (true) {
    const { data, error } = await admin
      .from('shs_staff_roster')
      .select('id, crm_code, staff_name, branch, role, is_active')
      .range(from, from + pageSize - 1);
    if (error || !data || data.length === 0) break;
    all.push(...(data as any));
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

async function fetchAllWalletMovements(
  admin: ReturnType<typeof createAdminClient>,
  branchFilter?: string | null
): Promise<{ rows: StaffWalletMovementRow[]; migrationNeeded: boolean }> {
  const all: StaffWalletMovementRow[] = [];
  const pageSize = 1000;
  let from = 0;

  while (true) {
    let q = admin
      .from('staff_wallet_movements')
      .select('*')
      .order('event_at', { ascending: false })
      .range(from, from + pageSize - 1);

    if (branchFilter) {
      q = q.ilike('branch', branchFilter);
    }

    const { data, error } = await q;
    if (error) {
      const msg = error.message || '';
      if (msg.includes('does not exist') || msg.includes('schema cache')) {
        return { rows: [], migrationNeeded: true };
      }
      break;
    }
    if (!data || data.length === 0) break;
    all.push(...(data as StaffWalletMovementRow[]));
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return { rows: all, migrationNeeded: false };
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

  const [{ data: gzConfig }, { data: baselineRows }, roster] = await Promise.all([
    admin.from('ground_zero_config').select('*').eq('id', 'default').maybeSingle(),
    admin.from('ground_zero_baseline').select('*'),
    fetchAllRoster(admin),
  ]);

  // Build canonical staff lookup (prefer active crm_code by name+branch, then name alone)
  const byNameBranch = new Map<string, (typeof roster)[number]>();
  const byNameOnly = new Map<string, (typeof roster)[number]>();
  for (const r of roster) {
    const nbKey = `${normalizeName(r.staff_name)}||${normalizeName(r.branch || '')}`;
    const nKey = normalizeName(r.staff_name);
    if (!byNameBranch.has(nbKey) || r.is_active) byNameBranch.set(nbKey, r);
    if (!byNameOnly.has(nKey) || r.is_active) byNameOnly.set(nKey, r);
  }

  const isBranchStorePlaceholder = (rawName: string, branch: string): boolean => {
    const clean = normalizeName(rawName);
    const b = normalizeName(branch);
    if (!clean) return true;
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
      'branch scr',
      'branch store',
    ]);
    return storeVariants.has(clean);
  };

  const makeBranchStoreWallet = (branch: string) => {
    const cleanBranch = (branch || 'Unassigned').trim();
    return {
      staffId: `BRANCH_STORE:${normalizeName(cleanBranch)}`,
      staffName: `${cleanBranch} — Branch Store`,
      staffRole: 'BRANCH_STORE',
      branch: cleanBranch,
    };
  };

  const resolveStaff = (name: string, branch: string, fallbackRole = 'DSA') => {
    const cleanName = (name || '').trim();
    if (isBranchStorePlaceholder(cleanName, branch)) {
      return makeBranchStoreWallet(branch);
    }
    const nbKey = `${normalizeName(cleanName)}||${normalizeName(branch || '')}`;
    const match = byNameBranch.get(nbKey) || byNameOnly.get(normalizeName(cleanName));
    if (match) {
      return {
        staffId: match.crm_code || `ROSTER:${match.id}`,
        staffName: match.staff_name,
        staffRole: match.role || fallbackRole,
        branch: match.branch || branch || 'Unassigned',
      };
    }
    return {
      staffId: `STAFF:${normalizeName(branch || 'hq')}:${normalizeName(cleanName)}`,
      staffName: cleanName,
      staffRole: fallbackRole,
      branch: branch || 'Unassigned',
    };
  };

  // Remove any legacy duplicate synthetic opening rows before re-seeding canonical Branch Store wallets
  await admin
    .from('staff_wallet_movements')
    .delete()
    .eq('event_type', 'GROUND_ZERO_OPENING')
    .like('staff_id', 'STAFF:%');

  const asOfIso: string =
    gzConfig?.as_of_date || gzConfig?.updated_at || new Date().toISOString();

  const openingBatch: Array<Record<string, any>> = [];
  const heldSerialOwner = new Map<string, string>(); // sn -> staffId

  // Stage A: Opening Balances from Ground Zero Baseline (never modifies baseline!)
  for (const row of baselineRows || []) {
    const branch = String(row.branch || 'Unknown');
    const sku = String(row.sku || '');
    if (row.is_serialized) {
      const serials = Array.isArray(row.confirmed_serials) ? row.confirmed_serials : [];
      for (const item of serials) {
        const sn = String(item?.sn || '').trim().toUpperCase();
        if (!sn) continue;
        const staff = resolveStaff(item?.holder || '', branch, item?.role || 'DSA');
        heldSerialOwner.set(sn, staff.staffId);
        openingBatch.push({
          staff_id: staff.staffId,
          staff_name: staff.staffName,
          staff_role: staff.staffRole,
          branch: staff.branch,
          sku,
          is_serialized: true,
          serial_number: sn,
          qty_delta: 1,
          event_type: 'GROUND_ZERO_OPENING',
          source_ref: `GZ:${branch}:${sku}:${sn}`,
          counterparty: 'Ground Zero Baseline',
          notes: `Opening balance (${item?.source || 'CRM'})`,
          event_at: asOfIso,
        });
      }
    } else if (Number(row.physical_qty || 0) > 0) {
      const store = makeBranchStoreWallet(branch);
      openingBatch.push({
        staff_id: store.staffId,
        staff_name: store.staffName,
        staff_role: store.staffRole,
        branch: store.branch,
        sku,
        is_serialized: false,
        serial_number: null,
        qty_delta: Number(row.physical_qty),
        event_type: 'GROUND_ZERO_OPENING',
        source_ref: `GZ_ACC:${branch}:${sku}`,
        counterparty: 'Ground Zero Baseline',
        notes: 'Opening physical accessory count',
        event_at: asOfIso,
      });
    }
  }

  // Upsert opening chunks in parallel batches of 5 for fast sync
  let insertedOpening = 0;
  const openingChunks: Array<Array<Record<string, any>>> = [];
  for (let i = 0; i < openingBatch.length; i += 400) {
    openingChunks.push(openingBatch.slice(i, i + 400));
  }
  for (let i = 0; i < openingChunks.length; i += 5) {
    const group = openingChunks.slice(i, i + 5);
    const results = await Promise.all(
      group.map((chunk) =>
        admin
          .from('staff_wallet_movements')
          .upsert(chunk, { onConflict: 'staff_id,source_ref', ignoreDuplicates: true })
          .then((r) => (r.error ? 0 : chunk.length))
      )
    );
    insertedOpening += results.reduce((s, n) => s + n, 0);
  }

  // Stage B: Post-Cutoff CRM Transfers (Newton's Law: debit sender, credit receiver)
  const postCutoffBatch: Array<Record<string, any>> = [];
  let serialGuardAlerts = 0;

  const { data: postTransfers } = await admin
    .from('shs_transfers')
    .select('id, transfer_no, from_person, to_person, branch, transfer_time')
    .gt('transfer_time', asOfIso)
    .order('transfer_time', { ascending: true })
    .limit(500);

  if (postTransfers && postTransfers.length > 0) {
    const transferNos = postTransfers.map((t) => t.transfer_no).filter(Boolean);
    const { data: transferItems } = await admin
      .from('shs_transfer_items')
      .select('transfer_no, sku, serial_number, quantity')
      .in('transfer_no', transferNos);

    const itemsByNo = new Map<string, any[]>();
    for (const it of transferItems || []) {
      const list = itemsByNo.get(it.transfer_no) || [];
      list.push(it);
      itemsByNo.set(it.transfer_no, list);
    }

    for (const tr of postTransfers) {
      const items = itemsByNo.get(tr.transfer_no) || [];
      const sender = tr.from_person ? resolveStaff(tr.from_person, tr.branch || '', 'TSE') : null;
      const receiver = tr.to_person ? resolveStaff(tr.to_person, tr.branch || '', 'DSA') : null;

      for (const it of items) {
        const sn = it.serial_number ? String(it.serial_number).trim().toUpperCase() : null;
        const qty = Math.max(1, Number(it.quantity || 1));
        const isSer = Boolean(sn);
        const itemKey = sn || `${it.sku}:${qty}`;

        if (sender) {
          postCutoffBatch.push({
            staff_id: sender.staffId,
            staff_name: sender.staffName,
            staff_role: sender.staffRole,
            branch: sender.branch,
            sku: it.sku || 'UNKNOWN',
            is_serialized: isSer,
            serial_number: sn,
            qty_delta: isSer ? -1 : -qty,
            event_type: 'CRM_TRANSFER_OUT',
            source_ref: `CRM_TR_OUT:${tr.transfer_no}:${itemKey}`,
            counterparty: receiver?.staffName || tr.to_person || 'Branch',
            notes: `CRM Transfer ${tr.transfer_no}`,
            event_at: tr.transfer_time,
          });
        }
        if (receiver) {
          if (sn) heldSerialOwner.set(sn, receiver.staffId);
          postCutoffBatch.push({
            staff_id: receiver.staffId,
            staff_name: receiver.staffName,
            staff_role: receiver.staffRole,
            branch: receiver.branch,
            sku: it.sku || 'UNKNOWN',
            is_serialized: isSer,
            serial_number: sn,
            qty_delta: isSer ? 1 : qty,
            event_type: 'CRM_TRANSFER_IN',
            source_ref: `CRM_TR_IN:${tr.transfer_no}:${itemKey}`,
            counterparty: sender?.staffName || tr.from_person || 'HQ',
            notes: `CRM Transfer ${tr.transfer_no}`,
            event_at: tr.transfer_time,
          });
        }
      }
    }
  }

  // Stage C: Post-Cutoff CRM Sales (amount_paid > 0 only; Pending Down Payment excluded)
  const { data: postSales } = await admin
    .from('shs_sales')
    .select('order_no, sn, sku, dsa_name, branch, order_date, amount_paid')
    .gt('order_date', asOfIso)
    .gt('amount_paid', 0)
    .order('order_date', { ascending: true })
    .limit(500);

  const alertBatch: Array<Record<string, any>> = [];
  for (const sale of postSales || []) {
    const sn = String(sale.sn || '').trim().toUpperCase();
    if (!sn) continue;
    const seller = resolveStaff(sale.dsa_name || '', sale.branch || '', 'DSA');

    // Newton's Law Serial Guard check: if SN is not in this wallet, queue a Serial Guard alert
    const recordedOwner = heldSerialOwner.get(sn);
    if (!recordedOwner || recordedOwner !== seller.staffId) {
      serialGuardAlerts += 1;
      alertBatch.push({
        serial_number: sn,
        sku: sale.sku || 'UNKNOWN',
        branch: seller.branch,
        event_type: 'WALLET_UNMATCHED_SALE',
        details: `Order ${sale.order_no}: ${seller.staffName} sold ${sn}, which was not held in their wallet (current holder: ${recordedOwner || 'UNMAPPED'}).`,
        status: 'OPEN',
      });
    }

    heldSerialOwner.delete(sn);
    postCutoffBatch.push({
      staff_id: seller.staffId,
      staff_name: seller.staffName,
      staff_role: seller.staffRole,
      branch: seller.branch,
      sku: sale.sku || 'UNKNOWN',
      is_serialized: true,
      serial_number: sn,
      qty_delta: -1,
      event_type: 'CRM_SALE',
      source_ref: `CRM_SALE:${sale.order_no}:${sn}`,
      counterparty: `Order ${sale.order_no}`,
      notes: 'Verified CRM Sale',
      event_at: sale.order_date,
    });
  }

  if (alertBatch.length > 0) {
    await admin.from('ground_zero_serial_alerts').insert(alertBatch);
  }

  let insertedPostCutoff = 0;
  for (let i = 0; i < postCutoffBatch.length; i += 400) {
    const chunk = postCutoffBatch.slice(i, i + 400);
    const { error } = await admin
      .from('staff_wallet_movements')
      .upsert(chunk, { onConflict: 'staff_id,source_ref', ignoreDuplicates: true });
    if (!error) insertedPostCutoff += chunk.length;
  }

  revalidatePath('/shs/wallets');
  return {
    success: true,
    message: `Staff wallets synced (as-of ${new Date(asOfIso).toLocaleDateString('en-GB')}): ${insertedOpening} opening balance entries, ${insertedPostCutoff} post-cutoff movements${serialGuardAlerts > 0 ? `, ${serialGuardAlerts} Serial Guard alert(s)` : ''}.`,
    insertedOpening,
    insertedPostCutoff,
    serialGuardAlerts,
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
    const staffId = `PROFILE:${input.actorUserId}`;
    const nowIso = new Date().toISOString();

    const rows: Array<Record<string, any>> = [];
    for (const s of input.serials) {
      rows.push({
        staff_id: staffId,
        staff_name: input.actorName,
        staff_role: input.actorRole,
        branch: input.branchName,
        sku: s.sku || 'UNKNOWN',
        is_serialized: true,
        serial_number: s.serialNumber,
        qty_delta: sign,
        event_type: input.eventType,
        source_ref: `${input.eventType}:${input.trackingNumber}:${s.serialNumber}`,
        counterparty: input.counterparty,
        notes: input.notes || null,
        event_at: nowIso,
      });
    }
    for (const a of input.accessories) {
      if (a.qty <= 0) continue;
      rows.push({
        staff_id: staffId,
        staff_name: input.actorName,
        staff_role: input.actorRole,
        branch: input.branchName,
        sku: a.sku,
        is_serialized: false,
        serial_number: null,
        qty_delta: sign * a.qty,
        event_type: input.eventType,
        source_ref: `${input.eventType}:${input.trackingNumber}:ACC:${a.sku}`,
        counterparty: input.counterparty,
        notes: input.notes || null,
        event_at: nowIso,
      });
    }

    if (rows.length > 0) {
      await admin
        .from('staff_wallet_movements')
        .upsert(rows, { onConflict: 'staff_id,source_ref', ignoreDuplicates: true });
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
    admin.from('ground_zero_config').select('is_locked, as_of_date').eq('id', 'default').maybeSingle(),
    fetchAllRoster(admin),
    fetchAllWalletMovements(admin, isScr ? myBranch : null),
  ]);

  if (migrationNeeded) {
    return {
      ok: true,
      migrationNeeded: true,
      isScr,
      myBranch,
      asOfDate: gzConfig?.as_of_date || null,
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
      entry = {
        staffId: m.staff_id,
        staffName: rosterRec?.staff_name || m.staff_name,
        currentRole: rosterRec?.role || m.staff_role,
        rolesSet: new Set<string>(),
        branch: rosterRec?.branch || m.branch,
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
    asOfDate: gzConfig?.as_of_date || null,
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
  const { data: rows, error } = await admin
    .from('staff_wallet_movements')
    .select('*')
    .eq('staff_id', staffId)
    .order('event_at', { ascending: false })
    .limit(500);

  if (error) {
    return { ok: false, error: error.message, summary: null, heldSerials: [], accessoryBalances: [], movements: [] };
  }

  const movements = (rows || []) as StaffWalletMovementRow[];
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
