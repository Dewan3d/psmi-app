// ============================================================
// PSMI System — Server-Only Staff Wallet Event Recorder
// ============================================================
// Internal non-'use server' helper invoked strictly by
// authenticated server actions (src/actions/shs/scan.ts).
// Keeps Newton's Law conservation across branch scans & claims.
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { canonicalizeSku } from '@/lib/shs/ground-zero-engine';
import {
  clearLiveLedgerSnapshotCache,
  invalidateShsCloudSnapshots,
  makeBranchStoreWallet,
} from '@/lib/shs/live-ledger-engine';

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
      await invalidateShsCloudSnapshots(['live_branch_snapshot_v2']);
      clearLiveLedgerSnapshotCache();
    }
  } catch {
    // Non-blocking: never fail /scan if Phase 5 SQL migration hasn't been run yet
  }
}
