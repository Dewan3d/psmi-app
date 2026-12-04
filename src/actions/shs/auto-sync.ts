'use server';

// ============================================================
// PSMI System — Phase 0: Admin Actions for Automated CRM Sync
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { runShsAutoSync, type AutoSyncSummary } from '@/lib/shs/auto-sync-engine';
import { invalidateShsLedgerCache } from '@/actions/shs/integrity-engine';
import { revalidatePath } from 'next/cache';

async function verifyAdminUser(actionName = 'shsAutoSyncAdminAction'): Promise<{ ok: boolean; error?: string }> {
  const res = await requireAccess({
    roles: ['ADMIN'],
    actionName,
    resourceTable: 'shs_sync_state',
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

export interface SyncStateRow {
  sync_type: string;
  last_synced_at: string | null;
  last_run_status: string;
  last_run_message: string | null;
  records_processed: number;
  updated_at: string;
}

export interface PendingRoleReviewItem {
  id: string;
  staff_name: string;
  branch: string;
  role: string;
  crm_role: string | null;
  role_locked: boolean;
  role_review_status: string;
}

export async function getAutoSyncDashboardStateAction(): Promise<{
  hasToken: boolean;
  tokenUpdatedAt: string | null;
  syncStates: SyncStateRow[];
  pendingRoleReviews: PendingRoleReviewItem[];
}> {
  const auth = await verifyAdminUser('getAutoSyncDashboardState');
  if (!auth.ok) {
    return {
      hasToken: false,
      tokenUpdatedAt: null,
      syncStates: [],
      pendingRoleReviews: [],
    };
  }

  const admin = createAdminClient();

  const [tokenRes, statesRes, reviewsRes] = await Promise.all([
    admin
      .from('shs_config')
      .select('value, updated_at')
      .eq('key', 'crm_bearer_token')
      .maybeSingle(),
    admin
      .from('shs_sync_state')
      .select('sync_type, last_synced_at, last_run_status, last_run_message, records_processed, updated_at')
      .order('sync_type', { ascending: true }),
    admin
      .from('shs_staff_roster')
      .select('id, staff_name, branch, role, crm_role, role_locked, role_review_status')
      .eq('is_active', true)
      .neq('role_review_status', 'OK')
      .order('branch', { ascending: true })
      .order('staff_name', { ascending: true })
      .order('id', { ascending: true })
      .limit(100),
  ]);

  const hasToken = Boolean(
    tokenRes.data?.value?.trim() || process.env.CRM_BEARER_TOKEN?.trim()
  );

  return {
    hasToken,
    tokenUpdatedAt: tokenRes.data?.updated_at || null,
    syncStates: (statesRes.data || []) as SyncStateRow[],
    pendingRoleReviews: (reviewsRes.data || []) as PendingRoleReviewItem[],
  };
}

export async function saveCrmBearerTokenAction(
  rawToken: string
): Promise<{ success: boolean; message: string }> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const clean = rawToken.trim();
  if (!clean || clean.length < 15) {
    return { success: false, message: 'Please paste a valid Bluetti CRM Bearer token.' };
  }

  const admin = createAdminClient();
  const { error } = await admin.from('shs_config').upsert(
    {
      key: 'crm_bearer_token',
      value: clean,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );

  if (error) {
    return { success: false, message: `Failed to save CRM token: ${error.message}` };
  }

  revalidatePath('/shs/ledgers');
  return { success: true, message: 'Bluetti CRM session token saved securely to Supabase.' };
}

export async function triggerManualAutoSyncAction(): Promise<AutoSyncSummary> {
  const auth = await verifyAdminUser();
  if (!auth.ok) {
    return {
      success: false,
      error: auth.error || 'Unauthorized',
      staff: { fetched: 0, upserted: 0, upgradesFlagged: 0 },
      transfers: { fetched: 0, upserted: 0, stagedHqOutbounds: 0 },
      details: { processed: 0, itemsInserted: 0 },
      sales: { fetched: 0, upserted: 0 },
      aftersales: { fetched: 0, upserted: 0 },
      ranAt: new Date().toISOString(),
    };
  }

  const result = await runShsAutoSync({
    batchSize: 50,
    detailLimit: 25,
    includeStaff: true,
  });

  await invalidateShsLedgerCache();
  revalidatePath('/shs/ledgers');
  revalidatePath('/shs/outbounds');
  revalidatePath('/shs/records');
  return result;
}

export async function confirmStaffRoleAction(
  staffId: string,
  role: 'SCR' | 'TSE' | 'DSA'
): Promise<{ success: boolean; message: string }> {
  const auth = await verifyAdminUser();
  if (!auth.ok) return { success: false, message: auth.error || 'Unauthorized' };

  const admin = createAdminClient();
  const { error } = await admin
    .from('shs_staff_roster')
    .update({
      role,
      role_locked: true,
      role_review_status: 'OK',
      updated_at: new Date().toISOString(),
    })
    .eq('id', staffId);

  if (error) {
    return { success: false, message: `Failed to confirm staff role: ${error.message}` };
  }

  revalidatePath('/shs/ledgers');
  return { success: true, message: `Confirmed and locked staff role as ${role}.` };
}
