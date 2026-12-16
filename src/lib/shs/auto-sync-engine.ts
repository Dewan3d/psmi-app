// ============================================================
// PSMI System — Phase 0: Vercel-Safe Batched CRM Auto-Sync Engine
// ============================================================
// Runs natively in Next.js serverless (no Playwright, no local fs).
// Syncs Transfers, Transfer Details, Sales, After-Sales, and Staff Roster
// into Supabase and stages HQ -> Branch outbounds as PENDING for review.
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import {
  CrmAuthError,
  type CrmAftersalesRecord,
  type CrmAllotmentSummary,
  type CrmSaleRecord,
  type CrmStaffMember,
  fetchCrmAftersalesDetail,
  fetchCrmAftersalesPage,
  fetchCrmAllotmentsPage,
  fetchCrmOrderDetail,
  fetchCrmSalesPage,
  fetchCrmStaffList,
  loginToBluettiCrm,
} from '@/lib/shs/crm-client';
import { syncLiveCrmCustodySnapshot } from '@/lib/shs/live-crm-custody';
import { normalizeShsBranchName } from '@/lib/shs/branch-aliases';
import { isEligibleHqOutboundTransfer } from '@/lib/shs/ground-zero-engine';
import {
  runAutoOutboundBridge,
  type AutoOutboundBridgeSummary,
} from '@/lib/shs/auto-outbound-bridge';
import {
  buildLiveBranchLedgerSnapshot,
  clearLiveLedgerSnapshotCache,
  fetchAllParallel,
  invalidateShsCloudSnapshots,
  replayLiveShsLedger,
  resolveGroundZeroCutoffIso,
  SECONDARY_CLOUD_SNAPSHOT_KEYS,
} from '@/lib/shs/live-ledger-engine';

const CUTOFF_DATE = '2026-09-29';

function normName(s?: string | null): string {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function isCentralWarehouseName(name?: string | null): boolean {
  const n = normName(name);
  return n === 'central warehouse' || n.includes('central warehouse');
}

function isHqName(name?: string | null): boolean {
  const n = normName(name);
  return (
    n === 'central warehouse' ||
    n === 'lagos hq' ||
    n.includes('central warehouse') ||
    n.includes('lagos hq')
  );
}

function parseIsoOrNow(raw?: string | null): string {
  if (!raw) return new Date().toISOString();
  const d = new Date(raw.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

export interface AutoSyncSummary {
  success: boolean;
  needsTokenRefresh?: boolean;
  tokenAutoRefreshed?: boolean;
  error?: string;
  staff: { fetched: number; upserted: number; upgradesFlagged: number };
  transfers: { fetched: number; upserted: number; stagedHqOutbounds: number };
  details: { processed: number; itemsInserted: number };
  autoOutbound?: AutoOutboundBridgeSummary;
  sales: { fetched: number; upserted: number };
  aftersales: { fetched: number; upserted: number };
  custody?: {
    totalStaffDevices: number;
    activeBranchDevices: number;
    excludedInactiveDevices: number;
    excludedClosedBranchDevices: number;
    totalActiveAccessories: number;
    crossCheckDiffsResolved: number;
    durationMs: number;
  };
  ledger?: {
    asOfIso: string;
    postCutoffTransfers: number;
    postCutoffSales: number;
    walletRowsUpserted: number;
    inventoryUnitsAligned: number;
  };
  ranAt: string;
}

async function getCrmToken(admin: ReturnType<typeof createAdminClient>): Promise<string | null> {
  const { data } = await admin
    .from('shs_config')
    .select('value')
    .eq('key', 'crm_bearer_token')
    .maybeSingle();

  const dbToken = data?.value?.trim();
  if (dbToken) return dbToken;

  const envToken = process.env.CRM_BEARER_TOKEN?.trim();
  return envToken || null;
}

async function autoRefreshCrmToken(
  admin: ReturnType<typeof createAdminClient>
): Promise<string | null> {
  let email = process.env.CRM_EMAIL?.trim() || '';
  let password = process.env.CRM_PASSWORD?.trim() || '';

  if (!email || !password) {
    const { data: rows } = await admin
      .from('shs_config')
      .select('key, value')
      .in('key', ['crm_email', 'crm_password']);
    for (const r of rows || []) {
      if (r.key === 'crm_email' && !email) email = String(r.value || '').trim();
      if (r.key === 'crm_password' && !password) password = String(r.value || '').trim();
    }
  }

  if (!email || !password) return null;

  const freshToken = await loginToBluettiCrm(email, password);
  await admin.from('shs_config').upsert(
    {
      key: 'crm_bearer_token',
      value: freshToken,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
  return freshToken;
}

async function updateSyncState(
  admin: ReturnType<typeof createAdminClient>,
  syncType: 'transfers' | 'details' | 'sales' | 'aftersales' | 'staff',
  status: 'IDLE' | 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'ERROR',
  message: string,
  recordsProcessed: number
) {
  try {
    await admin.from('shs_sync_state').upsert(
      {
        sync_type: syncType,
        last_synced_at: status === 'SUCCESS' || status === 'PARTIAL' ? new Date().toISOString() : undefined,
        last_run_status: status,
        last_run_message: message,
        records_processed: recordsProcessed,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'sync_type' }
    );
  } catch {
    // Table may not exist yet before migration is run
  }
}

export async function runShsAutoSync(opts?: {
  batchSize?: number;
  detailLimit?: number;
  includeStaff?: boolean;
}): Promise<AutoSyncSummary> {
  const admin = createAdminClient();
  const ranAt = new Date().toISOString();

  let token = await getCrmToken(admin);
  let tokenAutoRefreshed = false;

  if (!token) {
    try {
      token = await autoRefreshCrmToken(admin);
      if (token) tokenAutoRefreshed = true;
    } catch (loginErr: any) {
      return {
        success: false,
        needsTokenRefresh: true,
        error: loginErr?.message || 'Automatic Bluetti CRM login failed.',
        staff: { fetched: 0, upserted: 0, upgradesFlagged: 0 },
        transfers: { fetched: 0, upserted: 0, stagedHqOutbounds: 0 },
        details: { processed: 0, itemsInserted: 0 },
        sales: { fetched: 0, upserted: 0 },
        aftersales: { fetched: 0, upserted: 0 },
        ranAt,
      };
    }
  }

  if (!token) {
    return {
      success: false,
      needsTokenRefresh: true,
      error:
        'No Bluetti CRM token or CRM_EMAIL/CRM_PASSWORD configured. Add CRM_EMAIL and CRM_PASSWORD in Vercel Env Vars for automatic self-healing login.',
      staff: { fetched: 0, upserted: 0, upgradesFlagged: 0 },
      transfers: { fetched: 0, upserted: 0, stagedHqOutbounds: 0 },
      details: { processed: 0, itemsInserted: 0 },
      sales: { fetched: 0, upserted: 0 },
      aftersales: { fetched: 0, upserted: 0 },
      ranAt,
    };
  }

  const firstAttempt = await runShsAutoSyncWithToken(admin, token, ranAt, opts);
  if (firstAttempt.success || !firstAttempt.needsTokenRefresh || tokenAutoRefreshed) {
    return { ...firstAttempt, tokenAutoRefreshed };
  }

  // Self-heal: Bluetti dropped session (e.g. 805 / 803 / 401) -> pure-HTTP login & retry once!
  try {
    const freshToken = await autoRefreshCrmToken(admin);
    if (!freshToken) {
      return firstAttempt;
    }
    const retryAttempt = await runShsAutoSyncWithToken(admin, freshToken, ranAt, opts);
    return { ...retryAttempt, tokenAutoRefreshed: true };
  } catch (loginErr: any) {
    const msg = loginErr?.message || firstAttempt.error || 'Automatic CRM token refresh failed.';
    await updateSyncState(admin, 'transfers', 'ERROR', msg, 0);
    return {
      ...firstAttempt,
      success: false,
      needsTokenRefresh: true,
      error: msg,
    };
  }
}

async function runShsAutoSyncWithToken(
  admin: ReturnType<typeof createAdminClient>,
  token: string,
  ranAt: string,
  opts?: {
    batchSize?: number;
    detailLimit?: number;
    includeStaff?: boolean;
  }
): Promise<AutoSyncSummary> {
  const runStartedMs = Date.now();
  const batchSize = Math.min(Math.max(opts?.batchSize ?? 50, 10), 100);
  const detailLimit = Math.min(Math.max(opts?.detailLimit ?? 25, 5), 50);

  const summary: AutoSyncSummary = {
    success: false,
    staff: { fetched: 0, upserted: 0, upgradesFlagged: 0 },
    transfers: { fetched: 0, upserted: 0, stagedHqOutbounds: 0 },
    details: { processed: 0, itemsInserted: 0 },
    sales: { fetched: 0, upserted: 0 },
    aftersales: { fetched: 0, upserted: 0 },
    ranAt,
  };

  try {
    // Helper to load ALL shs_staff_roster rows (bypassing Supabase's 1,000-row default limit)
    const loadAllRoster = async () => {
      const all: any[] = [];
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        const { data } = await admin
          .from('shs_staff_roster')
          .select('id, staff_name, branch, role, crm_role, crm_uid, crm_code, telephone, role_locked, role_review_status, is_active')
          .range(from, from + pageSize - 1);
        if (!data || data.length === 0) break;
        all.push(...data);
        if (data.length < pageSize) break;
      }
      return all;
    };

    // ── 1. Staff Roster Sync (Customer Management -> SCR&DSA) ──
    let fetchedCrmStaff: CrmStaffMember[] | undefined;
    if (opts?.includeStaff !== false) {
      const crmStaff = await fetchCrmStaffList(token);
      fetchedCrmStaff = crmStaff;
      summary.staff.fetched = crmStaff.length;

      const existingRoster = await loadAllRoster();

      const existingByCode = new Map<string, any>();
      const existingByUid = new Map<string, any>();
      const existingByNameBranch = new Map<string, any>();
      const existingByNameOnly = new Map<string, any[]>();
      for (const r of existingRoster || []) {
        if (r.crm_code) existingByCode.set(String(r.crm_code).trim(), r);
        if (r.crm_uid) existingByUid.set(String(r.crm_uid).trim(), r);
        const nbKey = `${normName(r.staff_name)}:::${normName(normalizeShsBranchName(r.branch))}`;
        if (!existingByNameBranch.has(nbKey) || r.is_active !== false) {
          existingByNameBranch.set(nbKey, r);
        }
        const nKey = normName(r.staff_name);
        if (!existingByNameOnly.has(nKey)) existingByNameOnly.set(nKey, []);
        existingByNameOnly.get(nKey)!.push(r);
      }

      // Check transfer behavior scoped per (person, branch) so same-name staff across branches never collide
      const { data: recentTxns } = await admin
        .from('shs_transfers')
        .select('sender, receiver, from_branch, to_branch, is_from_hq')
        .order('allot_time', { ascending: false })
        .limit(2000);

      const hqInboundCounts = new Map<string, number>();
      const staffOutboundCounts = new Map<string, number>();
      for (const t of recentTxns || []) {
        const s = normName(t.sender);
        const r = normName(t.receiver);
        const sb = normName(normalizeShsBranchName(t.from_branch));
        const rb = normName(normalizeShsBranchName(t.to_branch));
        if (t.is_from_hq || isHqName(s)) {
          if (r && rb) {
            const k = `${r}:::${rb}`;
            hqInboundCounts.set(k, (hqInboundCounts.get(k) || 0) + 1);
          }
        } else if (s && r && !isHqName(r) && sb) {
          const k = `${s}:::${sb}`;
          staffOutboundCounts.set(k, (staffOutboundCounts.get(k) || 0) + 1);
        }
      }

      const toInsert: any[] = [];
      const insertedKeys = new Set<string>();
      const toUpsertChanged: any[] = [];
      const staleDuplicateIds: string[] = [];

      for (const member of crmStaff) {
        const nameKey = normName(member.staffName);
        const normalizedBranch = normalizeShsBranchName(member.branch);
        const branchKey = normName(normalizedBranch);
        const nbKey = `${nameKey}:::${branchKey}`;

        // Match by CRM Code (BGO...) first, then CRM UID, then unmatched (name, branch)
        let existing =
          (member.crmCode ? existingByCode.get(member.crmCode) : undefined) ||
          (member.crmUid ? existingByUid.get(member.crmUid) : undefined);
        if (!existing) {
          const nbCand = existingByNameBranch.get(nbKey);
          if (nbCand && (!nbCand.crm_code || nbCand.crm_code === member.crmCode)) {
            existing = nbCand;
          }
        }
        if (!existing) {
          const sameNameList = (existingByNameOnly.get(nameKey) || []).filter(
            (r) => !r.crm_code || r.crm_code === member.crmCode
          );
          if (sameNameList.length === 1 && normalizedBranch === 'Other') {
            existing = sameNameList[0];
          }
        }

        const effectiveBranchKey = existing
          ? normName(normalizeShsBranchName(existing.branch))
          : branchKey;
        const behaviorKey = `${nameKey}:::${effectiveBranchKey}`;
        const hqIn = hqInboundCounts.get(behaviorKey) || 0;

        if (!existing) {
          const dedupeInsertKey = member.crmCode || member.crmUid || nbKey;
          if (insertedKeys.has(dedupeInsertKey)) continue;
          insertedKeys.add(dedupeInsertKey);

          let role: 'SCR' | 'TSE' | 'DSA' = 'DSA';
          let reviewStatus = 'OK';

          if (member.crmRole === 'DSA' || !member.isActive) {
            role = member.crmRole === 'DSA' ? 'DSA' : hqIn > 0 ? 'SCR' : 'TSE';
          } else {
            role = hqIn > 0 ? 'SCR' : 'TSE';
            reviewStatus = 'NEEDS_REVIEW';
            summary.staff.upgradesFlagged += 1;
          }

          toInsert.push({
            branch: normalizedBranch,
            staff_name: member.staffName,
            role,
            crm_role: member.crmRole,
            role_locked: false,
            role_review_status: reviewStatus,
            crm_uid: member.crmUid || null,
            crm_code: member.crmCode || null,
            telephone: member.telephone,
            is_active: member.isActive,
            updated_at: ranAt,
          });
        } else {
          const prevCrmRole = existing.crm_role || '';
          const locked = Boolean(existing.role_locked);
          let nextRole = existing.role;
          let nextReviewStatus = existing.role_review_status || 'OK';

          // Detect DSA -> TSE / SCR promotion only when CRM role actually changes to SCR,DSA / SCR
          // (or on first CRM sync of an unlocked legacy DSA). Never re-flag a locked staff member when CRM role didn't change.
          const isElevatedCrmRole = member.crmRole === 'SCR,DSA' || member.crmRole === 'SCR';
          const promotedFromDsa =
            isElevatedCrmRole &&
            (prevCrmRole === 'DSA' || (!prevCrmRole && !locked && existing.role === 'DSA'));

          if (promotedFromDsa) {
            if (locked) {
              nextReviewStatus = 'NEEDS_REVIEW';
            } else if (hqIn > 0) {
              nextRole = 'SCR';
              nextReviewStatus = 'POSSIBLE_SCR';
            } else {
              nextRole = 'TSE';
              nextReviewStatus = 'UPGRADED_DSA_TO_TSE';
            }
            summary.staff.upgradesFlagged += 1;
          }

          const nextPhone = member.telephone || existing.telephone || null;
          const nextUid = member.crmUid || existing.crm_uid || null;
          const nextCode = member.crmCode || existing.crm_code || null;

          // Heal branch from CRM Sales Outlet (dot) when it differs.
          let targetRow = existing;
          let nextBranch = existing.branch;
          if (
            normalizedBranch &&
            normalizedBranch !== 'Other' &&
            normName(existing.branch) !== branchKey
          ) {
            nextBranch = normalizedBranch;
          }

          const targetLocked = Boolean(targetRow.role_locked);
          const targetRole = targetRow.id === existing.id ? nextRole : targetRow.role;
          const targetReviewStatus = !member.isActive
            ? 'OK'
            : targetRow.id === existing.id
              ? nextReviewStatus
              : targetRow.role_review_status || 'OK';

          // Diff-only: skip DB write if nothing changed
          const changed =
            targetRow.id !== existing.id ||
            targetRow.branch !== nextBranch ||
            targetRow.crm_role !== member.crmRole ||
            targetRow.role !== targetRole ||
            Boolean(targetRow.is_active ?? true) !== member.isActive ||
            (targetRow.role_review_status || 'OK') !== targetReviewStatus ||
            (targetRow.crm_uid || null) !== nextUid ||
            (targetRow.crm_code || null) !== nextCode ||
            (targetRow.telephone || null) !== nextPhone;

          if (changed) {
            toUpsertChanged.push({
              id: targetRow.id,
              staff_name: targetRow.staff_name,
              branch: nextBranch,
              role: targetRole,
              crm_role: member.crmRole,
              role_locked: targetLocked,
              role_review_status: targetReviewStatus,
              crm_uid: nextUid,
              crm_code: nextCode,
              telephone: nextPhone,
              is_active: member.isActive,
              updated_at: ranAt,
            });
          }
        }
      }

      if (staleDuplicateIds.length > 0) {
        const uniqueStaleIds = Array.from(new Set(staleDuplicateIds));
        for (let i = 0; i < uniqueStaleIds.length; i += 200) {
          await admin
            .from('shs_staff_roster')
            .delete()
            .in('id', uniqueStaleIds.slice(i, i + 200));
        }
      }

      const staleIdSet = new Set(staleDuplicateIds);
      const dedupedUpsertMap = new Map<string, any>();
      for (const row of toUpsertChanged) {
        if (!staleIdSet.has(row.id)) {
          dedupedUpsertMap.set(row.id, row);
        }
      }
      const finalUpserts = Array.from(dedupedUpsertMap.values());

      let insertedCount = 0;
      if (toInsert.length > 0) {
        for (let i = 0; i < toInsert.length; i += 200) {
          const chunk = toInsert.slice(i, i + 200);
          const { error: insErr } = await admin.from('shs_staff_roster').insert(chunk);
          if (!insErr) {
            insertedCount += chunk.length;
          } else {
            // Parallel fallback (20 at a time) so one duplicate never drops valid new staff or stalls
            for (let j = 0; j < chunk.length; j += 20) {
              const resList = await Promise.all(
                chunk.slice(j, j + 20).map((row) => admin.from('shs_staff_roster').insert(row))
              );
              insertedCount += resList.filter((r) => !r.error).length;
            }
          }
        }
      }
      let updatedCount = 0;
      if (finalUpserts.length > 0) {
        for (let i = 0; i < finalUpserts.length; i += 200) {
          const chunk = finalUpserts.slice(i, i + 200);
          const { error: upErr } = await admin
            .from('shs_staff_roster')
            .upsert(chunk, { onConflict: 'id' });
          if (!upErr) {
            updatedCount += chunk.length;
          } else {
            for (let j = 0; j < chunk.length; j += 20) {
              const resList = await Promise.all(
                chunk
                  .slice(j, j + 20)
                  .map((row) => admin.from('shs_staff_roster').upsert(row, { onConflict: 'id' }))
              );
              updatedCount += resList.filter((r) => !r.error).length;
            }
          }
        }
      }

      summary.staff.upserted = insertedCount + updatedCount;
      await updateSyncState(
        admin,
        'staff',
        'SUCCESS',
        `Synced ${summary.staff.upserted} staff (${summary.staff.upgradesFlagged} flagged for review)`,
        summary.staff.upserted
      );
    }

    // Build staff -> branch lookup from latest roster (prefer Active staff over Inactive)
    const rosterAll = await loadAllRoster();
    const staffBranchMap = new Map<string, string>();
    for (const r of rosterAll) {
      if (r.is_active === false && staffBranchMap.has(normName(r.staff_name))) continue;
      if (r.branch && r.branch !== 'Other') {
        staffBranchMap.set(normName(r.staff_name), r.branch);
      } else if (!staffBranchMap.has(normName(r.staff_name))) {
        staffBranchMap.set(normName(r.staff_name), r.branch || 'Other');
      }
    }

    // ── 2. Transfers List Sync (Gap-proof catch-up, up to 8 pages x 100) ──
    const allFetchedAllots: CrmAllotmentSummary[] = [];
    const existingStatusMap = new Map<string, string>();
    const transferPageSize = Math.max(batchSize, 100);
    const maxTransferPages = 8;

    for (let pageNo = 1; pageNo <= maxTransferPages; pageNo++) {
      const allotPage = await fetchCrmAllotmentsPage(token, {
        pageNo,
        pageSize: transferPageSize,
      });
      if (allotPage.rows.length === 0) break;

      const pageAllotNos = allotPage.rows.map((r) => r.allotNo);
      const { data: existingPage } = await admin
        .from('shs_transfers')
        .select('allot_no, psmi_sync_status')
        .in('allot_no', pageAllotNos);

      const pageExistingSet = new Set<string>();
      for (const t of existingPage || []) {
        existingStatusMap.set(t.allot_no, t.psmi_sync_status || 'PENDING');
        pageExistingSet.add(t.allot_no);
      }

      allFetchedAllots.push(...allotPage.rows);

      // Stop paginating once we reach a full page already synced in Supabase
      if (pageExistingSet.size === allotPage.rows.length || pageNo >= allotPage.totalPages) {
        break;
      }
    }

    summary.transfers.fetched = allFetchedAllots.length;

    const seenAllotNos = new Set<string>();
    const transferRows = allFetchedAllots
      .filter((r) => {
        if (seenAllotNos.has(r.allotNo)) return false;
        seenAllotNos.add(r.allotNo);
        return true;
      })
      .map((r) => {
        const sHq = isHqName(r.sender);
        const rIsCentralWh = isCentralWarehouseName(r.receiver);
        const rawFromBranch = sHq ? 'HQ' : staffBranchMap.get(normName(r.sender)) || 'Other';
        const rawToBranch = rIsCentralWh ? 'HQ' : staffBranchMap.get(normName(r.receiver)) || 'Other';
        const fromBranch = sHq ? 'HQ' : normalizeShsBranchName(rawFromBranch, r.allotTime);
        const toBranch = rIsCentralWh ? 'HQ' : normalizeShsBranchName(rawToBranch, r.allotTime);

        // Stage ALL post-cutoff HQ -> Branch dispatches (including Lagos HQ recipients) as PENDING for Admin review
        const isPostCutoffHqOutbound = sHq && !rIsCentralWh && r.allotTime >= CUTOFF_DATE;
        if (isPostCutoffHqOutbound && !existingStatusMap.has(r.allotNo)) {
          summary.transfers.stagedHqOutbounds += 1;
        }

        // Preserve existing psmi_sync_status; new HQ -> Branch outbounds stage as PENDING for review
        const syncStatus =
          existingStatusMap.get(r.allotNo) || (isPostCutoffHqOutbound ? 'PENDING' : 'SKIPPED');

        return {
          allot_no: r.allotNo,
          allot_time: parseIsoOrNow(r.allotTime),
          allot_status: r.allotStatus,
          sender: r.sender || 'Unknown',
          receiver: r.receiver || 'Unknown',
          from_branch: fromBranch,
          to_branch: toBranch,
          is_from_hq: sHq,
          is_cross_branch: !sHq && !rIsCentralWh && fromBranch !== toBranch,
          psmi_sync_status: syncStatus,
        };
      });

    if (transferRows.length > 0) {
      for (let i = 0; i < transferRows.length; i += 200) {
        await admin
          .from('shs_transfers')
          .upsert(transferRows.slice(i, i + 200), { onConflict: 'allot_no' });
      }
      summary.transfers.upserted = transferRows.length;
    }

    // Resolve Ground Zero cutoff for post-cutoff status-refresh & detail gap scanning
    const { data: gzCfg } = await admin
      .from('ground_zero_config')
      .select('as_of_date, source_filename')
      .eq('id', 'default')
      .maybeSingle();
    const gzCutoffIso = gzCfg ? resolveGroundZeroCutoffIso(gzCfg) : '2026-11-27T22:59:59.000Z';

    // Auto-repair any post-cutoff transfers still stuck with 'Other' or 'Oyo Town' branches
    const { data: unmappedTransfers } = await admin
      .from('shs_transfers')
      .select('allot_no, allot_time, sender, receiver, from_branch, to_branch, is_from_hq')
      .gt('allot_time', gzCutoffIso)
      .or('from_branch.eq.Other,to_branch.eq.Other,from_branch.ilike.Oyo Town,to_branch.ilike.Oyo Town')
      .limit(200);

    for (const ut of unmappedTransfers || []) {
      const sHq = Boolean(ut.is_from_hq) || isHqName(ut.sender);
      const rCentral = isCentralWarehouseName(ut.receiver);
      const newFrom = sHq
        ? 'HQ'
        : normalizeShsBranchName(
          ut.from_branch && ut.from_branch !== 'Other'
            ? ut.from_branch
            : staffBranchMap.get(normName(ut.sender)) || 'Other',
          ut.allot_time
        );
      const newTo = rCentral
        ? 'HQ'
        : normalizeShsBranchName(
          ut.to_branch && ut.to_branch !== 'Other'
            ? ut.to_branch
            : staffBranchMap.get(normName(ut.receiver)) || 'Other',
          ut.allot_time
        );
      if (newFrom !== ut.from_branch || newTo !== ut.to_branch) {
        await admin
          .from('shs_transfers')
          .update({
            from_branch: newFrom,
            to_branch: newTo,
            is_cross_branch: !sHq && !rCentral && newFrom !== newTo,
          })
          .eq('allot_no', ut.allot_no);
      }
    }

    await updateSyncState(
      admin,
      'transfers',
      'SUCCESS',
      `Synced ${summary.transfers.upserted} transfers (${summary.transfers.stagedHqOutbounds} new HQ outbounds staged for review)`,
      summary.transfers.upserted
    );

    // ── 3. Transfer Details & Open-Status Delta Sync (No LIMIT 150 blind spot!) ──
    // 3a. Re-check open post-cutoff transfers still in Draft / Outbound Completed
    const { data: openStatusTransfers } = await admin
      .from('shs_transfers')
      .select('allot_no, allot_status')
      .gt('allot_time', gzCutoffIso)
      .in('allot_status', ['Draft', 'Outbound Completed'])
      .order('allot_time', { ascending: false })
      .limit(25);

    const openRefreshList: string[] = (openStatusTransfers || [])
      .map((r: any) => String(r.allot_no || '').trim())
      .filter(Boolean);

    // 3b. Scan ALL post-cutoff + post-29/09 HQ transfers missing shs_transfer_items
    //     Priority: (1) HQ -> Branch, (2) Cross-branch, (3) Intra-branch (newest first)
    const [hqPostCutoffForDetail, postGzForDetail] = await Promise.all([
      fetchAllParallel<any>(
        (from, to) =>
          admin
            .from('shs_transfers')
            .select('allot_no, allot_status, is_from_hq, is_cross_branch, allot_time, shs_transfer_items(count)')
            .eq('is_from_hq', true)
            .gte('allot_time', `${CUTOFF_DATE}T00:00:00Z`)
            .order('allot_time', { ascending: false })
            .order('allot_no', { ascending: true })
            .range(from, to),
        2,
        1000
      ),
      fetchAllParallel<any>(
        (from, to) =>
          admin
            .from('shs_transfers')
            .select('allot_no, allot_status, is_from_hq, is_cross_branch, allot_time, shs_transfer_items(count)')
            .gt('allot_time', gzCutoffIso)
            .order('allot_time', { ascending: false })
            .order('allot_no', { ascending: true })
            .range(from, to),
        4,
        1000
      ),
    ]);

    const hqMissing: string[] = [];
    const crossMissing: string[] = [];
    const intraMissing: string[] = [];
    const seenCandidate = new Set<string>();

    for (const r of [...hqPostCutoffForDetail, ...postGzForDetail]) {
      const aNo = String(r.allot_no || '').trim();
      if (!aNo || seenCandidate.has(aNo)) continue;
      seenCandidate.add(aNo);

      const st = String(r.allot_status || '').trim().toLowerCase();
      if (st === 'draft' || st === 'reject inventory entry' || st === 'rejected') continue;

      const existingCount = Number(r.shs_transfer_items?.[0]?.count || 0);
      if (existingCount === 0) {
        if (r.is_from_hq) hqMissing.push(aNo);
        else if (r.is_cross_branch) crossMissing.push(aNo);
        else intraMissing.push(aNo);
      }
    }

    const effectiveDetailLimit = Math.max(detailLimit, 35);
    const missingDetails: string[] = [];
    const queuedSet = new Set<string>();
    for (const aNo of [...hqMissing, ...crossMissing, ...openRefreshList, ...intraMissing]) {
      if (queuedSet.has(aNo)) continue;
      queuedSet.add(aNo);
      missingDetails.push(aNo);
      if (missingDetails.length >= effectiveDetailLimit) break;
    }

    const allNewItemRows: any[] = [];
    const processedDetailAllots: string[] = [];
    const statusUpdates: Array<{ allot_no: string; allot_status: string }> = [];

    for (let i = 0; i < missingDetails.length; i += 5) {
      const chunk = missingDetails.slice(i, i + 5);
      const results = await Promise.all(
        chunk.map((allotNo) => fetchCrmOrderDetail(allotNo, token))
      );

      for (const detail of results) {
        if (!detail) continue;

        if (detail.allotStatus) {
          statusUpdates.push({
            allot_no: detail.allotNo,
            allot_status: detail.allotStatus,
          });
        }

        const stLower = String(detail.allotStatus || '').trim().toLowerCase();
        // Skip writing item rows for Draft / Rejected orders
        if (stLower === 'draft' || stLower === 'reject inventory entry' || stLower === 'rejected') {
          continue;
        }

        // Deduplicate serialized items by SN within the order
        const seenSns = new Set<string>();
        for (const eq of detail.serializedItems) {
          const snClean = String(eq.sn || '').trim();
          const snKey = snClean.toUpperCase();
          if (!snClean || seenSns.has(snKey)) continue;
          seenSns.add(snKey);
          allNewItemRows.push({
            allot_no: detail.allotNo,
            is_serialized: true,
            serial_number: snClean,
            paygo_no: eq.paygoNo || null,
            sku: eq.sku,
            quantity: eq.quantity || 1,
            status: eq.status || detail.allotStatus,
          });
        }

        // Collapse non-serialized accessories to 1 row per (allot_no, sku)
        const partsBySku = new Map<string, number>();
        for (const pt of detail.partsItems) {
          const skuClean = String(pt.sku || '').trim().toUpperCase();
          const qty = Number(pt.quantity || 0);
          if (!skuClean || qty <= 0) continue;
          partsBySku.set(skuClean, (partsBySku.get(skuClean) || 0) + qty);
        }
        for (const [skuClean, qty] of partsBySku.entries()) {
          allNewItemRows.push({
            allot_no: detail.allotNo,
            is_serialized: false,
            serial_number: null,
            paygo_no: null,
            sku: skuClean,
            quantity: qty,
            status: detail.allotStatus,
          });
        }

        processedDetailAllots.push(detail.allotNo);
        summary.details.processed += 1;
      }
    }

    // Apply any status flips discovered (e.g. Draft -> Inbound Completed)
    for (const su of statusUpdates) {
      await admin
        .from('shs_transfers')
        .update({ allot_status: su.allot_status, scraped_at: new Date().toISOString() })
        .eq('allot_no', su.allot_no);
    }

    // Idempotent write: clear any pre-existing rows for these orders BEFORE inserting
    if (processedDetailAllots.length > 0 && allNewItemRows.length > 0) {
      const { error: delErr } = await admin
        .from('shs_transfer_items')
        .delete()
        .in('allot_no', processedDetailAllots);
      if (delErr) {
        console.error('[auto-sync] Failed clearing pre-existing shs_transfer_items:', delErr.message);
      } else {
        for (let i = 0; i < allNewItemRows.length; i += 500) {
          const { error: insErr } = await admin
            .from('shs_transfer_items')
            .insert(allNewItemRows.slice(i, i + 500));
          if (insErr) {
            console.error('[auto-sync] Failed inserting shs_transfer_items:', insErr.message);
          } else {
            summary.details.itemsInserted += Math.min(500, allNewItemRows.length - i);
          }
        }
      }
    }
    if (processedDetailAllots.length > 0) {
      await admin
        .from('shs_transfers')
        .update({ scraped_at: new Date().toISOString() })
        .in('allot_no', processedDetailAllots);

      // Auto-skip legacy-only HQ transfers (e.g. single P-100/P-200/E-60 with zero New SHS, AC180, or accessories)
      const skusByProcessedAllot = new Map<string, string[]>();
      for (const row of allNewItemRows) {
        const arr = skusByProcessedAllot.get(row.allot_no) || [];
        arr.push(row.sku);
        skusByProcessedAllot.set(row.allot_no, arr);
      }
      const legacyOnlyAllots = processedDetailAllots.filter((aNo) => {
        const skus = skusByProcessedAllot.get(aNo) || [];
        return skus.length > 0 && !isEligibleHqOutboundTransfer(skus);
      });
      if (legacyOnlyAllots.length > 0) {
        await admin
          .from('shs_transfers')
          .update({ psmi_sync_status: 'SKIPPED' })
          .in('allot_no', legacyOnlyAllots)
          .eq('is_from_hq', true)
          .eq('psmi_sync_status', 'PENDING');
      }
    }
    const hasNewDetails = summary.details.itemsInserted > 0;

    await updateSyncState(
      admin,
      'details',
      'SUCCESS',
      `Fetched details for ${summary.details.processed} orders (${summary.details.itemsInserted} line items)`,
      summary.details.processed
    );

    // ── 3B. Automatic Central Warehouse -> Branch Outbound Bridge (SOLE PSMI <-> SHS LINK) ──
    // Credits branch -> Central Warehouse returns into the CRM Pass-Through Pool first,
    // then automatically deducts ONLY fresh physical Main Warehouse units & accessories
    // for completed Central Warehouse -> Branch dispatches (chronological order).
    let autoOutboundChanged = false;
    if (Date.now() - runStartedMs < 32_000) {
      try {
        const bridgeSummary = await runAutoOutboundBridge(admin, {
          maxTransfers: 15,
          deadlineMs: runStartedMs + 34_000,
        });
        summary.autoOutbound = bridgeSummary;
        autoOutboundChanged =
          bridgeSummary.synced > 0 ||
          bridgeSummary.passthroughSkipped > 0 ||
          bridgeSummary.alreadyDispatched > 0;
      } catch (bridgeErr: any) {
        console.error('[auto-sync] Non-fatal auto-outbound bridge warning:', bridgeErr?.message || bridgeErr);
      }
    }

    // ── 4. Sales Orders Sync (Gap-proof catch-up, up to 10 pages x 100) ──
    const allFetchedSales: CrmSaleRecord[] = [];
    const salesPageSize = Math.max(batchSize, 100);
    for (let pageNo = 1; pageNo <= 10; pageNo++) {
      const salesPage = await fetchCrmSalesPage(token, {
        pageNo,
        pageSize: salesPageSize,
      });
      if (salesPage.rows.length === 0) break;

      const pageOrderNos = salesPage.rows.map((s) => s.orderNo);
      const { data: existingSales } = await admin
        .from('shs_sales')
        .select('order_no')
        .in('order_no', pageOrderNos);

      allFetchedSales.push(...salesPage.rows);

      if ((existingSales?.length || 0) === salesPage.rows.length || pageNo >= salesPage.totalPages) {
        break;
      }
    }
    summary.sales.fetched = allFetchedSales.length;

    const seenSaleNos = new Set<string>();
    const saleRows = allFetchedSales
      .filter((s) => {
        if (seenSaleNos.has(s.orderNo)) return false;
        seenSaleNos.add(s.orderNo);
        return true;
      })
      .map((s) => ({
        order_no: s.orderNo,
        order_date: parseIsoOrNow(s.orderDate),
        customer_name: s.customerName || null,
        dsa_name: s.dsaName || 'Direct / Branch Sale',
        commission_name: s.commissionName || null,
        branch: normalizeShsBranchName(s.branch, s.orderDate),
        sn: s.sn || null,
        product_name: s.productName || null,
        product_detail: s.productDetail || null,
        order_status: s.orderStatus || null,
        amount_paid: s.amountPaid || 0,
      }));

    if (saleRows.length > 0) {
      for (let i = 0; i < saleRows.length; i += 200) {
        await admin.from('shs_sales').upsert(saleRows.slice(i, i + 200), { onConflict: 'order_no' });
      }
      summary.sales.upserted = saleRows.length;
    }

    await updateSyncState(
      admin,
      'sales',
      'SUCCESS',
      `Synced ${summary.sales.upserted} sales orders`,
      summary.sales.upserted
    );

    // ── 5. After-Sales Sync (Gap-proof catch-up + detail SNs) ──
    const allFetchedAs: CrmAftersalesRecord[] = [];
    const existingAsSet = new Set<string>();
    for (let pageNo = 1; pageNo <= 10; pageNo++) {
      const asPage = await fetchCrmAftersalesPage(token, {
        pageNo,
        pageSize: 100,
      });
      if (asPage.rows.length === 0) break;

      const pageAsNos = asPage.rows.map((a) => a.aftersalesOrderNo);
      const { data: existingAs } = await admin
        .from('shs_aftersales_records')
        .select('aftersales_order_no, old_serial_number')
        .in('aftersales_order_no', pageAsNos);

      for (const ex of existingAs || []) {
        if (ex.old_serial_number) existingAsSet.add(ex.aftersales_order_no);
      }

      allFetchedAs.push(...asPage.rows);

      if ((existingAs?.length || 0) === asPage.rows.length || pageNo >= asPage.totalPages) {
        break;
      }
    }
    summary.aftersales.fetched = allFetchedAs.length;

    // Fetch detail (oldSn, newSn, deviceSku) for records not yet enriched (capped at 25 per run for Vercel safety)
    const needAsDetail = allFetchedAs
      .filter((a) => a.id && !existingAsSet.has(a.aftersalesOrderNo))
      .slice(0, 25);
    const asDetailMap = new Map<
      string,
      { oldSn: string; newSn: string; deviceSku: string; returnLocation: string }
    >();
    for (let i = 0; i < needAsDetail.length; i += 5) {
      const chunk = needAsDetail.slice(i, i + 5);
      const dets = await Promise.all(chunk.map((a) => fetchCrmAftersalesDetail(a.id, token)));
      chunk.forEach((a, idx) => {
        if (dets[idx]) asDetailMap.set(a.aftersalesOrderNo, dets[idx]!);
      });
    }

    const seenAsNos = new Set<string>();
    const asRows = allFetchedAs
      .filter((a) => {
        if (seenAsNos.has(a.aftersalesOrderNo)) return false;
        seenAsNos.add(a.aftersalesOrderNo);
        return true;
      })
      .map((a) => {
        const det = asDetailMap.get(a.aftersalesOrderNo);
        const resolvedBranch =
          a.branch ||
          staffBranchMap.get(normName(a.dsaName)) ||
          'Other';
        return {
          aftersales_order_no: a.aftersalesOrderNo,
          sales_order_no: a.salesOrderNo || null,
          application_date: parseIsoOrNow(a.applicationDate),
          branch: normalizeShsBranchName(resolvedBranch, a.applicationDate),
          customer_name: a.customerName || null,
          dsa_name: a.dsaName || null,
          business_manager: a.businessManager || null,
          product_name: a.productName || null,
          device_sku: det?.deviceSku || a.deviceSku || null,
          old_serial_number: det?.oldSn || a.oldSerialNumber || null,
          new_serial_number: det?.newSn || a.newSerialNumber || null,
          work_order_type: a.workOrderType || 'Replacement device approval',
          audit_status: a.auditStatus || null,
          replacement_status: a.replacementStatus || null,
          updated_at: ranAt,
        };
      });

    if (asRows.length > 0) {
      for (let i = 0; i < asRows.length; i += 200) {
        await admin
          .from('shs_aftersales_records')
          .upsert(asRows.slice(i, i + 200), { onConflict: 'aftersales_order_no' });
      }
      summary.aftersales.upserted = asRows.length;
    }

    // ── 5b. Re-check Stale Pending Sales & Late Return/Refund Sales ──
    // Prevents sales that flipped Pending -> Paid or Normal -> Refunded past Page 1 from staying frozen.
    const [{ data: pendingSalesRows }, { data: recentRefundAs }] = await Promise.all([
      admin
        .from('shs_sales')
        .select('order_no')
        .gt('order_date', gzCutoffIso)
        .ilike('order_status', '%pending%')
        .order('order_date', { ascending: false })
        .limit(15),
      admin
        .from('shs_aftersales_records')
        .select('sales_order_no')
        .gt('application_date', gzCutoffIso)
        .ilike('work_order_type', '%return%')
        .ilike('audit_status', '%approv%')
        .limit(25),
    ]);

    const saleOrderNosToRefresh = new Set<string>();
    for (const ps of pendingSalesRows || []) {
      const ord = String(ps.order_no || '').trim();
      if (ord && !seenSaleNos.has(ord)) saleOrderNosToRefresh.add(ord);
    }

    const refundLinkedOrders = Array.from(
      new Set(
        (recentRefundAs || [])
          .map((r: any) => String(r.sales_order_no || '').trim())
          .filter(Boolean)
      )
    );
    if (refundLinkedOrders.length > 0) {
      const { data: linkedSales } = await admin
        .from('shs_sales')
        .select('order_no, order_status')
        .in('order_no', refundLinkedOrders);
      for (const ls of linkedSales || []) {
        const st = String(ls.order_status || '').toLowerCase();
        if (!st.includes('refund') && !st.includes('cancel') && !seenSaleNos.has(ls.order_no)) {
          saleOrderNosToRefresh.add(ls.order_no);
        }
      }
    }

    const refreshList = Array.from(saleOrderNosToRefresh).slice(0, 20);
    const refreshedSaleRows: any[] = [];
    for (let i = 0; i < refreshList.length; i += 5) {
      const chunk = refreshList.slice(i, i + 5);
      const results = await Promise.all(
        chunk.map((orderNo) =>
          fetchCrmSalesPage(token, { orderNo, pageNo: 1, pageSize: 5 }).catch(() => ({
            rows: [] as CrmSaleRecord[],
            total: 0,
            totalPages: 0,
          }))
        )
      );
      for (let idx = 0; idx < chunk.length; idx++) {
        const targetNo = chunk[idx];
        const match = results[idx].rows.find((r) => r.orderNo === targetNo);
        if (match) {
          refreshedSaleRows.push({
            order_no: match.orderNo,
            order_date: parseIsoOrNow(match.orderDate),
            customer_name: match.customerName || null,
            dsa_name: match.dsaName || 'Direct / Branch Sale',
            commission_name: match.commissionName || null,
            branch: normalizeShsBranchName(match.branch, match.orderDate),
            sn: match.sn || null,
            product_name: match.productName || null,
            product_detail: match.productDetail || null,
            order_status: match.orderStatus || null,
            amount_paid: match.amountPaid || 0,
          });
        }
      }
    }
    if (refreshedSaleRows.length > 0) {
      await admin.from('shs_sales').upsert(refreshedSaleRows, { onConflict: 'order_no' });
      summary.sales.upserted += refreshedSaleRows.length;
    }

    await updateSyncState(
      admin,
      'aftersales',
      'SUCCESS',
      `Synced ${summary.aftersales.upserted} after-sales records`,
      summary.aftersales.upserted
    );

    // ── 6. Live Bluetti CRM Custody Sync (SHS-only; NEVER mutates PSMI inventory_units) ──
    let custodyUpdated = false;
    if (opts?.includeStaff !== false && Date.now() - runStartedMs < 35_000) {
      try {
        const custodySnap = await syncLiveCrmCustodySnapshot({
          token,
          crmStaff: fetchedCrmStaff,
          syncInventoryUnits: false,
        });
        custodyUpdated = true;
        summary.custody = {
          totalStaffDevices: custodySnap.stats.totalStaffDevices,
          activeBranchDevices: custodySnap.stats.activeBranchDevices,
          excludedInactiveDevices: custodySnap.stats.excludedInactiveDevices,
          excludedClosedBranchDevices: custodySnap.stats.excludedClosedBranchDevices,
          totalActiveAccessories: custodySnap.stats.totalActiveAccessories,
          crossCheckDiffsResolved: custodySnap.stats.crossCheckDiffsResolved,
          durationMs: custodySnap.stats.durationMs,
        };
      } catch (custodyErr: any) {
        console.error('Non-fatal live CRM custody sync warning:', custodyErr?.message || custodyErr);
      }
    }

    // ── 7. Replay Live SHS Ledger (SHS-only; NEVER mutates PSMI inventory_units) ──
    // CRITICAL: Never delete `live_branch_snapshot_v2` before computing the new one;
    // `buildLiveBranchLedgerSnapshot({ forceFresh: true })` atomically UPSERTS over the old key.
    let ledgerChanged = false;
    try {
      if (Date.now() - runStartedMs < 36_000) {
        const ledgerRes = await replayLiveShsLedger({ syncInventoryUnits: false });
        ledgerChanged = ledgerRes.walletRowsUpserted > 0 || ledgerRes.staleRowsPruned > 0;
        summary.ledger = {
          asOfIso: ledgerRes.asOfIso,
          postCutoffTransfers: ledgerRes.postCutoffTransfers,
          postCutoffSales: ledgerRes.postCutoffSales,
          walletRowsUpserted: ledgerRes.walletRowsUpserted,
          inventoryUnitsAligned: 0,
        };
      }

      const needsSnapshotRefresh = custodyUpdated || hasNewDetails || ledgerChanged || autoOutboundChanged;
      if (needsSnapshotRefresh && Date.now() - runStartedMs < 46_000) {
        // Atomic upsert: users always hit a warm snapshot even during refresh
        await buildLiveBranchLedgerSnapshot({ forceFresh: true }).catch(() => { });
        clearLiveLedgerSnapshotCache();
        // Secondary views (outbounds log, analytics) can refresh lazily on next visit
        await invalidateShsCloudSnapshots(SECONDARY_CLOUD_SNAPSHOT_KEYS).catch(() => { });
      }
    } catch (ledgerErr: any) {
      console.error('Non-fatal live ledger replay warning:', ledgerErr?.message || ledgerErr);
    }

    summary.success = true;
    return summary;
  } catch (err: any) {
    const isAuthErr = err instanceof CrmAuthError;
    summary.needsTokenRefresh = isAuthErr;
    summary.error = err?.message || 'CRM auto-sync failed';
    await updateSyncState(admin, 'transfers', 'ERROR', summary.error!, 0);
    return summary;
  }
}
