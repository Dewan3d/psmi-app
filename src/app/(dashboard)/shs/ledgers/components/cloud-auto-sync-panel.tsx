'use client';

import { useEffect, useState, useTransition } from 'react';
import {
  Cloud,
  RefreshCw,
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  UserCheck,
} from 'lucide-react';
import {
  confirmStaffRoleAction,
  getAutoSyncDashboardStateAction,
  saveCrmBearerTokenAction,
  triggerManualAutoSyncAction,
  type PendingRoleReviewItem,
  type SyncStateRow,
} from '@/actions/shs/auto-sync';

export default function CloudAutoSyncPanel({ isAdmin }: { isAdmin: boolean }) {
  const [isPending, startTransition] = useTransition();
  const [hasToken, setHasToken] = useState(false);
  const [tokenUpdatedAt, setTokenUpdatedAt] = useState<string | null>(null);
  const [syncStates, setSyncStates] = useState<SyncStateRow[]>([]);
  const [pendingRoles, setPendingRoles] = useState<PendingRoleReviewItem[]>([]);
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [banner, setBanner] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const loadState = async () => {
    try {
      const state = await getAutoSyncDashboardStateAction();
      setHasToken(state.hasToken);
      setTokenUpdatedAt(state.tokenUpdatedAt);
      setSyncStates(state.syncStates);
      setPendingRoles(state.pendingRoleReviews);
    } catch {
      // Ignore if migration hasn't been run yet
    }
  };

  useEffect(() => {
    loadState();
  }, []);

  const handleSaveToken = () => {
    if (!isAdmin || !tokenInput.trim()) return;
    startTransition(async () => {
      const res = await saveCrmBearerTokenAction(tokenInput);
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        setTokenInput('');
        setShowTokenInput(false);
        await loadState();
      }
    });
  };

  const handleSyncNow = () => {
    if (!isAdmin) return;
    startTransition(async () => {
      const res = await triggerManualAutoSyncAction();
      if (res.success) {
        const ledgerNote = res.ledger
          ? ` | Live Ledger: ${res.ledger.postCutoffSales} sales, ${res.ledger.postCutoffTransfers} transfers, ${res.ledger.inventoryUnitsAligned} serials aligned.`
          : '';
        setBanner({
          type: 'success',
          message: `CRM Sync complete — Transfers: ${res.transfers.upserted} (${res.transfers.stagedHqOutbounds} new HQ outbounds staged), Details: ${res.details.processed} orders, Sales: ${res.sales.upserted}, After-Sales: ${res.aftersales.upserted}, Staff: ${res.staff.upserted}.${ledgerNote}`,
        });
      } else {
        setBanner({
          type: 'error',
          message: res.error || 'CRM Auto-Sync failed.',
        });
        if (res.needsTokenRefresh) setShowTokenInput(true);
      }
      await loadState();
    });
  };

  const handleConfirmRole = async (staffId: string, role: 'SCR' | 'TSE' | 'DSA') => {
    if (!isAdmin) return;
    const prev = pendingRoles;
    // Optimistically remove only this row in place so the list never shuffles or flickers
    setPendingRoles((curr) => curr.filter((r) => r.id !== staffId));
    const res = await confirmStaffRoleAction(staffId, role);
    if (!res.success) {
      setPendingRoles(prev);
      setBanner({ type: 'error', message: res.message });
    } else {
      setBanner({ type: 'success', message: res.message });
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <span className="p-2.5 bg-indigo-50 border border-indigo-200 rounded-xl text-indigo-700 shrink-0">
            <Cloud className="w-5 h-5" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                Vercel Cloud CRM Auto-Sync API
              </h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  hasToken
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {hasToken ? 'Token Configured' : 'Token Needed'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Direct REST sync for Transfers, Details, Sales, After-Sales, and Staff Roster
              (every 15 mins via <code>/api/shs/auto-sync</code>). New HQ outbounds stage as{' '}
              <strong>PENDING</strong> for review.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!isAdmin || isPending}
            onClick={() => setShowTokenInput((v) => !v)}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <KeyRound className="w-4 h-4" />
            {hasToken ? 'Update CRM Token' : 'Set CRM Token'}
          </button>
          <button
            type="button"
            disabled={!isAdmin || isPending}
            onClick={handleSyncNow}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white inline-flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isPending ? 'animate-spin' : ''}`} />
            {isPending ? 'Syncing CRM...' : 'Sync CRM Now'}
          </button>
        </div>
      </div>

      {banner && (
        <div
          role="status"
          className={`p-3.5 rounded-lg border text-xs font-medium flex items-center gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {banner.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span>{banner.message}</span>
        </div>
      )}

      {showTokenInput && isAdmin && (
        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
          <label className="block text-xs font-semibold text-slate-700">
            Bluetti CRM Bearer Token{' '}
            {tokenUpdatedAt && (
              <span className="font-normal text-slate-500">
                (Last updated: {new Date(tokenUpdatedAt).toLocaleString()})
              </span>
            )}
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Paste authorization token from Bluetti CRM..."
              className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="button"
              disabled={isPending || !tokenInput.trim()}
              onClick={handleSaveToken}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              Save Token
            </button>
          </div>
        </div>
      )}

      {syncStates.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          {syncStates.map((st) => (
            <div
              key={st.sync_type}
              className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                  {st.sync_type}
                </span>
                <span
                  className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                    st.last_run_status === 'SUCCESS'
                      ? 'bg-emerald-100 text-emerald-700'
                      : st.last_run_status === 'ERROR'
                      ? 'bg-red-100 text-red-700'
                      : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {st.last_run_status}
                </span>
              </div>
              <p className="text-xs font-bold text-slate-900 tabular-nums">
                {st.records_processed} synced
              </p>
              <p className="text-[11px] text-slate-500 truncate" title={st.last_run_message || ''}>
                {st.last_synced_at
                  ? new Date(st.last_synced_at).toLocaleTimeString()
                  : 'Never synced'}
              </p>
            </div>
          ))}
        </div>
      )}

      {pendingRoles.length > 0 && isAdmin && (
        <div className="border border-amber-200 bg-amber-50/60 rounded-lg p-4 space-y-3">
          <div className="flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-amber-700" />
            <h3 className="text-xs font-semibold text-amber-950">
              Staff Role Confirmations &amp; DSA → TSE Upgrades ({pendingRoles.length})
            </h3>
          </div>
          <div className="overflow-x-auto bg-white rounded-lg border border-amber-200">
            <table className="w-full text-xs text-left">
              <thead className="bg-amber-100/60 text-amber-900">
                <tr>
                  <th className="px-3 py-2 font-semibold">Staff Name</th>
                  <th className="px-3 py-2 font-semibold">Branch</th>
                  <th className="px-3 py-2 font-semibold">CRM Role</th>
                  <th className="px-3 py-2 font-semibold">Suggested</th>
                  <th className="px-3 py-2 font-semibold">Reason</th>
                  <th className="px-3 py-2 font-semibold text-right">Confirm &amp; Lock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-100">
                {pendingRoles.map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2 font-medium text-slate-900">{item.staff_name}</td>
                    <td className="px-3 py-2 text-slate-600">{item.branch}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                      {item.crm_role || '—'}
                    </td>
                    <td className="px-3 py-2 font-semibold text-indigo-700">{item.role}</td>
                    <td className="px-3 py-2 text-amber-800">{item.role_review_status}</td>
                    <td className="px-3 py-2 text-right space-x-1">
                      {(['SCR', 'TSE', 'DSA'] as const).map((r) => (
                        <button
                          key={r}
                          type="button"
                          disabled={isPending}
                          onClick={() => handleConfirmRole(item.id, r)}
                          className={`px-2 py-1 text-[11px] font-semibold rounded border cursor-pointer disabled:opacity-50 ${
                            item.role === r
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          {r}
                        </button>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
