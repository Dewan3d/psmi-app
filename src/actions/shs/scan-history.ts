'use server';

// ============================================================
// PSMI System — Phase 4: Branch Scan History Server Action
// ============================================================
// Permanent, filterable record of every branch scan:
// - Send Out / Receive Incoming (TXN-*)
// - Pending / Approved / Rejected Claims (branch_pending_claims)
// Strictly scoped to the SCR's assigned branch for SCR users;
// company-wide for HQ / Admin users.
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';

export interface ScanHistoryAccessory {
  sku: string;
  sent_qty: number;
  received_qty: number | null;
  discrepancy_qty: number;
}

export interface ScanHistoryEntry {
  id: string;
  entryType: 'SHIPMENT' | 'CLAIM';
  trackingNumber: string;
  timestamp: string;
  receivedAt: string | null;
  fromLocationId: string | null;
  fromLocationName: string;
  toLocationId: string | null;
  toLocationName: string;
  scrName: string;
  receivedByName: string | null;
  reason: string;
  status: 'IN_TRANSIT' | 'RECEIVED' | 'DISCREPANCY' | 'PENDING_CLAIM' | 'APPROVED' | 'REJECTED';
  customerName: string | null;
  linkedOrderNo: string | null;
  notes: string | null;
  serials: string[];
  accessories: ScanHistoryAccessory[];
}

export interface ScanHistoryBootstrap {
  ok: boolean;
  error?: string;
  isScr: boolean;
  myLocationId: string | null;
  myLocationName: string | null;
  locations: Array<{ id: string; name: string; type: string }>;
  entries: ScanHistoryEntry[];
}

export async function getBranchScanHistoryAction(): Promise<ScanHistoryBootstrap> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'getBranchScanHistory',
    resourceTable: 'transactions',
  });

  if (!auth.ok) {
    return {
      ok: false,
      error: auth.error,
      isScr: false,
      myLocationId: null,
      myLocationName: null,
      locations: [],
      entries: [],
    };
  }

  const isScr = auth.user.role === 'SCR';
  const myLocationId = auth.user.locationId;

  const admin = createAdminClient();

  // 1. Fetch locations & profiles for readable names
  const [{ data: locs }, { data: profiles }] = await Promise.all([
    admin.from('locations').select('id, name, type').order('name'),
    admin.from('profiles').select('id, full_name, email'),
  ]);

  const locMap = new Map<string, string>();
  for (const l of locs || []) locMap.set(l.id, l.name);

  const profileMap = new Map<string, string>();
  for (const p of profiles || []) {
    profileMap.set(p.id, p.full_name || p.email || 'Unknown Staff');
  }

  const myLocationName = myLocationId ? locMap.get(myLocationId) || null : null;

  // 2. Fetch Branch Scan Transactions (return_reason set OR BRN-/CLM- tracking numbers)
  let txnQuery = admin
    .from('transactions')
    .select(`
      id,
      tracking_number,
      type,
      from_location_id,
      to_location_id,
      created_by,
      received_by,
      received_at,
      created_at,
      return_reason,
      return_notes,
      notes,
      customer_name,
      linked_order_no,
      shipment_status,
      transaction_items(serial_number),
      transaction_accessory_items(sku, sent_qty, received_qty, discrepancy_qty)
    `)
    .or('return_reason.not.is.null,tracking_number.ilike.BRN-%,tracking_number.ilike.CLM-%')
    .order('created_at', { ascending: false })
    .limit(300);

  if (isScr && myLocationId) {
    txnQuery = txnQuery.or(
      `from_location_id.eq.${myLocationId},to_location_id.eq.${myLocationId}`
    );
  }

  const { data: txns } = await txnQuery;

  const entries: ScanHistoryEntry[] = [];

  for (const t of txns || []) {
    const rawStatus = String(t.shipment_status || '').toUpperCase();
    let status: ScanHistoryEntry['status'] = 'IN_TRANSIT';
    if (rawStatus === 'RECEIVED') status = 'RECEIVED';
    else if (rawStatus === 'DISCREPANCY') status = 'DISCREPANCY';
    else if (t.received_at) status = 'RECEIVED';

    const serials = Array.isArray(t.transaction_items)
      ? t.transaction_items
          .map((i: any) => String(i.serial_number || '').trim())
          .filter(Boolean)
      : [];

    const accessories: ScanHistoryAccessory[] = Array.isArray(t.transaction_accessory_items)
      ? t.transaction_accessory_items.map((a: any) => ({
          sku: String(a.sku || ''),
          sent_qty: Number(a.sent_qty || 0),
          received_qty: a.received_qty === null || a.received_qty === undefined ? null : Number(a.received_qty),
          discrepancy_qty: Number(a.discrepancy_qty || 0),
        }))
      : [];

    entries.push({
      id: t.id,
      entryType: 'SHIPMENT',
      trackingNumber: t.tracking_number || `TXN-${String(t.id).slice(0, 8).toUpperCase()}`,
      timestamp: t.created_at,
      receivedAt: t.received_at || null,
      fromLocationId: t.from_location_id || null,
      fromLocationName: t.from_location_id ? locMap.get(t.from_location_id) || 'Unknown' : 'HQ / External',
      toLocationId: t.to_location_id || null,
      toLocationName: t.to_location_id ? locMap.get(t.to_location_id) || 'Unknown' : 'External',
      scrName: t.created_by ? profileMap.get(t.created_by) || 'Staff' : 'System',
      receivedByName: t.received_by ? profileMap.get(t.received_by) || 'Staff' : null,
      reason: t.return_reason || 'BRANCH_TRANSFER',
      status,
      customerName: t.customer_name || null,
      linkedOrderNo: t.linked_order_no || null,
      notes: t.return_notes || t.notes || null,
      serials,
      accessories,
    });
  }

  // 3. Fetch Claims from branch_pending_claims
  let claimsQuery = admin
    .from('branch_pending_claims')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(150);

  if (isScr && myLocationId) {
    claimsQuery = claimsQuery.or(
      `from_location_id.eq.${myLocationId},to_location_id.eq.${myLocationId}`
    );
  }

  const { data: claims } = await claimsQuery;

  for (const c of claims || []) {
    const claimStatus =
      c.status === 'APPROVED'
        ? 'APPROVED'
        : c.status === 'REJECTED'
          ? 'REJECTED'
          : 'PENDING_CLAIM';

    entries.push({
      id: `claim-${c.id}`,
      entryType: 'CLAIM',
      trackingNumber: `CLAIM-${String(c.id).slice(0, 6).toUpperCase()}`,
      timestamp: c.created_at,
      receivedAt: c.resolved_at || null,
      fromLocationId: c.from_location_id || null,
      fromLocationName: c.from_location_id ? locMap.get(c.from_location_id) || 'Unknown' : 'Unknown',
      toLocationId: c.to_location_id || null,
      toLocationName: c.to_location_id ? locMap.get(c.to_location_id) || 'Unknown' : 'Unknown',
      scrName: c.claimed_by ? profileMap.get(c.claimed_by) || 'SCR' : 'SCR',
      receivedByName: c.resolved_by ? profileMap.get(c.resolved_by) || 'Approver' : null,
      reason: 'PENDING_CLAIM',
      status: claimStatus,
      customerName: null,
      linkedOrderNo: null,
      notes: c.notes || null,
      serials: c.serial_number ? [c.serial_number] : [],
      accessories: [],
    });
  }

  entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  return {
    ok: true,
    isScr,
    myLocationId,
    myLocationName,
    locations: (locs || []).map((l) => ({ id: l.id, name: l.name, type: l.type })),
    entries,
  };
}
