'use server';

// ============================================================
// PSMI System — CRM Sync Records & Verification Actions
// ============================================================
// Paginated, searchable server actions to inspect every table
// synced from Bluetti CRM (Transfers, Details, Sales, After-Sales,
// and Staff Roster) so Admins can cross-check 1-to-1 with CRM.
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { fetchAllParallel } from '@/lib/shs/live-ledger-engine';

async function requireCrmRecordsAdmin(actionName: string) {
  return requireAccess({
    roles: ['ADMIN'],
    actionName,
    resourceTable: 'shs_transfers',
  });
}

export interface CrmRecordsOverview {
  counts: {
    transfers: number;
    hqTransfers: number;
    transferItems: number;
    sales: number;
    aftersales: number;
    staffTotal: number;
    staffActive: number;
  };
  syncStates: Array<{
    sync_type: string;
    last_synced_at: string | null;
    last_run_status: string | null;
    last_run_message: string | null;
    records_processed: number;
  }>;
}

export async function getCrmRecordsOverviewAction(): Promise<CrmRecordsOverview> {
  const auth = await requireCrmRecordsAdmin('getCrmRecordsOverview');
  if (!auth.ok) {
    return {
      counts: {
        transfers: 0,
        hqTransfers: 0,
        transferItems: 0,
        sales: 0,
        aftersales: 0,
        staffTotal: 0,
        staffActive: 0,
      },
      syncStates: [],
    };
  }

  const admin = createAdminClient();

  const [
    transfersRes,
    hqTransfersRes,
    itemsRes,
    salesRes,
    aftersalesRes,
    staffTotalRes,
    staffActiveRes,
    syncStatesRes,
  ] = await Promise.all([
    admin.from('shs_transfers').select('*', { count: 'exact', head: true }),
    admin.from('shs_transfers').select('*', { count: 'exact', head: true }).eq('is_from_hq', true),
    admin.from('shs_transfer_items').select('*', { count: 'exact', head: true }),
    admin.from('shs_sales').select('*', { count: 'exact', head: true }),
    admin.from('shs_aftersales_records').select('*', { count: 'exact', head: true }),
    admin.from('shs_staff_roster').select('*', { count: 'exact', head: true }),
    admin.from('shs_staff_roster').select('*', { count: 'exact', head: true }).eq('is_active', true),
    admin
      .from('shs_sync_state')
      .select('sync_type, last_synced_at, last_run_status, last_run_message, records_processed')
      .order('sync_type', { ascending: true }),
  ]);

  return {
    counts: {
      transfers: transfersRes.count ?? 0,
      hqTransfers: hqTransfersRes.count ?? 0,
      transferItems: itemsRes.count ?? 0,
      sales: salesRes.count ?? 0,
      aftersales: aftersalesRes.count ?? 0,
      staffTotal: staffTotalRes.count ?? 0,
      staffActive: staffActiveRes.count ?? 0,
    },
    syncStates: (syncStatesRes.data || []) as CrmRecordsOverview['syncStates'],
  };
}

// ── 1. Transfers Page ────────────────────────────────────────
export interface CrmTransferRow {
  allot_no: string;
  allot_time: string | null;
  allot_status: string | null;
  sender: string | null;
  receiver: string | null;
  from_branch: string | null;
  to_branch: string | null;
  is_from_hq: boolean;
  psmi_sync_status: string | null;
  scraped_at: string | null;
  serialized_count: number;
  parts_qty: number;
}

export async function getCrmTransfersPageAction(opts: {
  page?: number;
  pageSize?: number;
  search?: string;
  onlyHq?: boolean;
}): Promise<{ rows: CrmTransferRow[]; total: number }> {
  const auth = await requireCrmRecordsAdmin('getCrmTransfersPage');
  if (!auth.ok) return { rows: [], total: 0 };

  const admin = createAdminClient();
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 10), 100);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const q = (opts.search || '').trim();

  let query = admin
    .from('shs_transfers')
    .select(
      'allot_no, allot_time, allot_status, sender, receiver, from_branch, to_branch, is_from_hq, psmi_sync_status, scraped_at',
      { count: 'exact' }
    );

  if (opts.onlyHq) {
    query = query.eq('is_from_hq', true);
  }
  if (q) {
    const safe = q.replace(/[,%()]/g, '');
    query = query.or(
      `allot_no.ilike.%${safe}%,sender.ilike.%${safe}%,receiver.ilike.%${safe}%,from_branch.ilike.%${safe}%,to_branch.ilike.%${safe}%`
    );
  }

  const { data, count } = await query
    .order('allot_time', { ascending: false })
    .order('allot_no', { ascending: false })
    .range(from, to);

  const baseRows = data || [];
  const allotNos = baseRows.map((r) => r.allot_no).filter(Boolean);

  const countMap = new Map<string, { sn: number; parts: number }>();
  if (allotNos.length > 0) {
    const items = await fetchAllParallel(
      (iFrom, iTo) =>
        admin
          .from('shs_transfer_items')
          .select('allot_no, is_serialized, quantity')
          .in('allot_no', allotNos)
          .order('id', { ascending: true })
          .range(iFrom, iTo),
      2,
      1000
    );

    for (const it of items) {
      const cur = countMap.get(it.allot_no) || { sn: 0, parts: 0 };
      if (it.is_serialized) {
        cur.sn += 1;
      } else {
        cur.parts += Number(it.quantity || 0);
      }
      countMap.set(it.allot_no, cur);
    }
  }

  return {
    rows: baseRows.map((r) => {
      const counts = countMap.get(r.allot_no) || { sn: 0, parts: 0 };
      return {
        ...r,
        is_from_hq: Boolean(r.is_from_hq),
        serialized_count: counts.sn,
        parts_qty: counts.parts,
      };
    }),
    total: count ?? 0,
  };
}

export interface CrmTransferItemRow {
  is_serialized: boolean;
  serial_number: string | null;
  paygo_no: string | null;
  sku: string | null;
  quantity: number;
  status: string | null;
}

export async function getCrmTransferItemsAction(
  allotNo: string
): Promise<{
  serialized: CrmTransferItemRow[];
  parts: CrmTransferItemRow[];
}> {
  const auth = await requireCrmRecordsAdmin('getCrmTransferItems');
  if (!auth.ok) return { serialized: [], parts: [] };

  const admin = createAdminClient();
  const { data } = await admin
    .from('shs_transfer_items')
    .select('is_serialized, serial_number, paygo_no, sku, quantity, status')
    .eq('allot_no', allotNo.trim())
    .order('is_serialized', { ascending: false })
    .order('sku', { ascending: true });

  const rows = (data || []) as CrmTransferItemRow[];
  return {
    serialized: rows.filter((r) => r.is_serialized),
    parts: rows.filter((r) => !r.is_serialized),
  };
}

// ── 2. Sales Page ────────────────────────────────────────────
export interface CrmSaleRow {
  order_no: string;
  order_date: string | null;
  branch: string | null;
  customer_name: string | null;
  dsa_name: string | null;
  commission_name: string | null;
  sn: string | null;
  product_name: string | null;
  product_detail: string | null;
  order_status: string | null;
  amount_paid: number | null;
}

export async function getCrmSalesPageAction(opts: {
  page?: number;
  pageSize?: number;
  search?: string;
}): Promise<{ rows: CrmSaleRow[]; total: number }> {
  const auth = await requireCrmRecordsAdmin('getCrmSalesPage');
  if (!auth.ok) return { rows: [], total: 0 };

  const admin = createAdminClient();
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 10), 100);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const q = (opts.search || '').trim();

  let query = admin
    .from('shs_sales')
    .select(
      'order_no, order_date, branch, customer_name, dsa_name, commission_name, sn, product_name, product_detail, order_status, amount_paid',
      { count: 'exact' }
    );

  if (q) {
    const safe = q.replace(/[,%()]/g, '');
    query = query.or(
      `order_no.ilike.%${safe}%,sn.ilike.%${safe}%,customer_name.ilike.%${safe}%,dsa_name.ilike.%${safe}%,commission_name.ilike.%${safe}%,branch.ilike.%${safe}%`
    );
  }

  const { data, count } = await query
    .order('order_date', { ascending: false })
    .order('order_no', { ascending: false })
    .range(from, to);

  return {
    rows: (data || []) as CrmSaleRow[],
    total: count ?? 0,
  };
}

// ── 3. After-Sales Page ──────────────────────────────────────
export interface CrmAftersalesRow {
  aftersales_order_no: string;
  sales_order_no: string | null;
  application_date: string | null;
  branch: string | null;
  customer_name: string | null;
  dsa_name: string | null;
  product_name: string | null;
  device_sku: string | null;
  old_serial_number: string | null;
  new_serial_number: string | null;
  work_order_type: string | null;
  audit_status: string | null;
  replacement_status: string | null;
  reopened_order_no?: string | null;
  original_accessories?: string | null;
}

export async function getCrmAftersalesPageAction(opts: {
  page?: number;
  pageSize?: number;
  search?: string;
}): Promise<{ rows: CrmAftersalesRow[]; total: number }> {
  const auth = await requireCrmRecordsAdmin('getCrmAftersalesPage');
  if (!auth.ok) return { rows: [], total: 0 };

  const admin = createAdminClient();
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 10), 100);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const q = (opts.search || '').trim();

  let query = admin
    .from('shs_aftersales_records')
    .select(
      'aftersales_order_no, sales_order_no, application_date, branch, customer_name, dsa_name, product_name, device_sku, old_serial_number, new_serial_number, work_order_type, audit_status, replacement_status',
      { count: 'exact' }
    );

  if (q) {
    const safe = q.replace(/[,%()]/g, '');
    query = query.or(
      `aftersales_order_no.ilike.%${safe}%,sales_order_no.ilike.%${safe}%,old_serial_number.ilike.%${safe}%,new_serial_number.ilike.%${safe}%,customer_name.ilike.%${safe}%,branch.ilike.%${safe}%,work_order_type.ilike.%${safe}%`
    );
  }

  const { data, count } = await query
    .order('application_date', { ascending: false })
    .order('aftersales_order_no', { ascending: false })
    .range(from, to);

  const rows = (data || []) as CrmAftersalesRow[];

  // Cross-check shs_sales for Return & Refund SNs (detect if a new order was opened) + original order accessories
  const refundSns = Array.from(
    new Set(
      rows
        .filter((r) => String(r.work_order_type || '').toLowerCase().includes('return'))
        .map((r) => r.old_serial_number)
        .filter((s): s is string => Boolean(s))
    )
  );
  const origOrderNos = Array.from(
    new Set(rows.map((r) => r.sales_order_no).filter((s): s is string => Boolean(s)))
  );

  const [sameSnSalesRes, origSalesRes] = await Promise.all([
    refundSns.length > 0
      ? admin
          .from('shs_sales')
          .select('order_no, sn, order_date')
          .in('sn', refundSns)
          .order('order_date', { ascending: false })
      : Promise.resolve({ data: [] as any[] }),
    origOrderNos.length > 0
      ? admin
          .from('shs_sales')
          .select('order_no, product_detail')
          .in('order_no', origOrderNos)
      : Promise.resolve({ data: [] as any[] }),
  ]);

  const origAccMap = new Map<string, string>();
  for (const s of origSalesRes.data || []) {
    if (s.order_no && s.product_detail) origAccMap.set(s.order_no, s.product_detail);
  }

  const salesBySn = new Map<string, Array<{ order_no: string; order_date: string }>>();
  for (const s of sameSnSalesRes.data || []) {
    if (!s.sn) continue;
    const arr = salesBySn.get(s.sn) || [];
    arr.push({ order_no: s.order_no, order_date: s.order_date });
    salesBySn.set(s.sn, arr);
  }

  const enriched = rows.map((r) => {
    const isReturn = String(r.work_order_type || '').toLowerCase().includes('return');
    let reopened: string | null = null;
    if (isReturn && r.old_serial_number) {
      const matches = (salesBySn.get(r.old_serial_number) || []).filter(
        (m) => m.order_no !== r.sales_order_no
      );
      if (matches.length > 0) reopened = matches[0].order_no;
    }
    return {
      ...r,
      reopened_order_no: reopened,
      original_accessories: r.sales_order_no ? origAccMap.get(r.sales_order_no) || null : null,
    };
  });

  return {
    rows: enriched,
    total: count ?? 0,
  };
}

// ── 4. Staff Roster Page ─────────────────────────────────────
export interface CrmStaffRow {
  id: string;
  crm_code: string | null;
  staff_name: string;
  branch: string;
  role: string;
  crm_role: string | null;
  role_locked: boolean;
  role_review_status: string | null;
  is_active: boolean;
  telephone: string | null;
  updated_at: string | null;
}

export async function getCrmStaffPageAction(opts: {
  page?: number;
  pageSize?: number;
  search?: string;
  roleFilter?: 'ALL' | 'SCR' | 'TSE' | 'DSA';
  activeOnly?: boolean;
}): Promise<{ rows: CrmStaffRow[]; total: number }> {
  const auth = await requireCrmRecordsAdmin('getCrmStaffPage');
  if (!auth.ok) return { rows: [], total: 0 };

  const admin = createAdminClient();
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(Math.max(opts.pageSize ?? 50, 10), 100);
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const q = (opts.search || '').trim();

  let query = admin
    .from('shs_staff_roster')
    .select(
      'id, crm_code, staff_name, branch, role, crm_role, role_locked, role_review_status, is_active, telephone, updated_at',
      { count: 'exact' }
    );

  if (opts.activeOnly) {
    query = query.eq('is_active', true);
  }
  if (opts.roleFilter && opts.roleFilter !== 'ALL') {
    query = query.eq('role', opts.roleFilter);
  }
  if (q) {
    const safe = q.replace(/[,%()]/g, '');
    query = query.or(
      `staff_name.ilike.%${safe}%,branch.ilike.%${safe}%,telephone.ilike.%${safe}%,crm_code.ilike.%${safe}%`
    );
  }

  const { data, count } = await query
    .order('branch', { ascending: true })
    .order('staff_name', { ascending: true })
    .order('id', { ascending: true })
    .range(from, to);

  return {
    rows: (data || []).map((r) => ({
      ...r,
      role_locked: Boolean(r.role_locked),
      is_active: r.is_active !== false,
    })) as CrmStaffRow[],
    total: count ?? 0,
  };
}
