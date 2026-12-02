'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import {
  Cloud,
  RefreshCw,
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  UserCheck,
  X,
} from 'lucide-react';
import {
  confirmStaffRoleAction,
  getAutoSyncDashboardStateAction,
  saveCrmBearerTokenAction,
  triggerManualAutoSyncAction,
  type PendingRoleReviewItem,
  type SyncStateRow,
} from '@/actions/shs/auto-sync';

const SYNC_PIPELINE_ORDER: Array<{
  key: SyncStateRow['sync_type'];
  label: string;
}> = [
  { key: 'transfers', label: 'Transfers' },
  { key: 'details', label: 'Order Details' },
  { key: 'sales', label: 'Sales' },
  { key: 'aftersales', label: 'After-Sales' },
  { key: 'staff', label: 'Staff Roster' },
];

function formatSyncStatusLabel(status: string): string {
  switch (status) {
    case 'SUCCESS':
      return 'Synced';
    case 'RUNNING':
      return 'Running';
    case 'PARTIAL':
      return 'Partial';
    case 'ERROR':
      return 'Error';
    default:
      return 'Idle';
  }
}

export default function CloudAutoSyncPanel({ isAdmin }: { isAdmin: boolean }) {
  const [isPending, startTransition] = useTransition();
  const [loading, setLoading] = useState(true);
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
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadState();
  }, []);

  const orderedStates = useMemo(() => {
    const byKey = new Map<string, SyncStateRow>();
    for (const st of syncStates) byKey.set(st.sync_type, st);
    return SYNC_PIPELINE_ORDER.map((item) => ({
      ...item,
      row: byKey.get(item.key) || null,
    }));
  }, [syncStates]);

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
          ? ` Live ledger aligned (${res.ledger.postCutoffSales} sales, ${res.ledger.postCutoffTransfers} transfers, ${res.ledger.inventoryUnitsAligned} serials).`
          : '';
        setBanner({
          type: 'success',
          message: `Sync complete — Transfers: ${res.transfers.upserted} (${res.transfers.stagedHqOutbounds} HQ staged), Details: ${res.details.processed} orders, Sales: ${res.sales.upserted}, After-Sales: ${res.aftersales.upserted}, Staff: ${res.staff.upserted}.${ledgerNote}`,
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
    <section
      aria-labelledby="cloud-sync-heading"
      className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden"
    >
      {/* Top Header Row */}
      <div className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0 mt-0.5">
            <Cloud className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 id="cloud-sync-heading" className="text-base font-bold text-slate-900">
                Cloud CRM Auto-Sync
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  hasToken
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    hasToken ? 'bg-emerald-600' : 'bg-amber-600'
                  }`}
                  aria-hidden="true"
                />
                {hasToken ? 'Connected' : 'Token needed'}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-1 max-w-2xl leading-relaxed">
              Automatically syncs Bluetti CRM transfers, order details, paid sales, after-sales swaps, staff roster, and live branch balances every 15 minutes with automatic session renewal.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!isAdmin || isPending}
            onClick={() => setShowTokenInput((v) => !v)}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-1"
          >
            <KeyRound className="w-3.5 h-3.5" />
            {hasToken ? 'CRM Token' : 'Set Token'}
          </button>
          <button
            type="button"
            disabled={!isAdmin || isPending}
            onClick={handleSyncNow}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white inline-flex items-center gap-1.5 shadow-sm transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isPending ? 'animate-spin' : ''}`} />
            {isPending ? 'Syncing CRM...' : 'Sync CRM Now'}
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div className="px-5 sm:px-6 pb-4">
          <div
            role="status"
            className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
              banner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <div className="flex items-center gap-2">
              {banner.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              )}
              <span>{banner.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="Dismiss sync status message"
              className="p-1 rounded-md hover:bg-black/5 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Optional Manual Token Override Drawer */}
      {showTokenInput && isAdmin && (
        <div className="px-5 sm:px-6 pb-5">
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="crm-bearer-token-input" className="text-xs font-semibold text-slate-800">
                Manual Bluetti CRM Bearer Token Override
              </label>
              {tokenUpdatedAt && (
                <span className="text-xs text-slate-500 tabular-nums">
                  Updated {new Date(tokenUpdatedAt).toLocaleString()}
                </span>
              )}
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="crm-bearer-token-input"
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste bearer token (optional — auto-login renews automatically)"
                className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="button"
                disabled={isPending || !tokenInput.trim()}
                onClick={handleSaveToken}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer shrink-0"
              >
                Save Token
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unified 5-Column Divided Pipeline Status Strip (No Nested Cards) */}
      <div className="border-t border-slate-200 bg-slate-50/50">
        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/80">
            {SYNC_PIPELINE_ORDER.map((item) => (
              <div key={item.key} className="p-4 space-y-2 animate-pulse">
                <div className="h-3 w-16 bg-slate-200/70 rounded" />
                <div className="h-5 w-20 bg-slate-200/70 rounded" />
                <div className="h-3 w-14 bg-slate-200/70 rounded" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/80">
            {orderedStates.map(({ key, label, row }) => {
              const status = row?.last_run_status || 'IDLE';
              const isSuccess = status === 'SUCCESS';
              const isError = status === 'ERROR';
              const processed = row?.records_processed ?? 0;

              return (
                <div
                  key={key}
                  className="p-4 space-y-1.5"
                  title={row?.last_run_message || undefined}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700">{label}</span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${
                        isSuccess
                          ? 'bg-emerald-100 text-emerald-800'
                          : isError
                            ? 'bg-red-100 text-red-800'
                            : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {formatSyncStatusLabel(status)}
                    </span>
                  </div>
                  <p className="text-sm font-bold text-slate-900 tabular-nums">
                    {isSuccess && processed === 0
                      ? 'Up to date'
                      : `${processed.toLocaleString()} synced`}
                  </p>
                  <p className="text-xs text-slate-500 tabular-nums truncate">
                    {row?.last_synced_at
                      ? new Date(row.last_synced_at).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })
                      : 'Not synced yet'}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pending Staff Role Confirmations */}
      {pendingRoles.length > 0 && isAdmin && (
        <div className="border-t border-amber-200 bg-amber-50/50 p-5 sm:p-6 space-y-3">
          <div className="flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-amber-700 shrink-0" />
            <h3 className="text-sm font-bold text-amber-950">
              Staff Role Confirmations &amp; Upgrades ({pendingRoles.length})
            </h3>
          </div>
          <div className="overflow-x-auto bg-white rounded-xl border border-amber-200">
            <table className="w-full text-xs text-left">
              <thead className="bg-amber-50 text-amber-950 border-b border-amber-200">
                <tr>
                  <th className="px-4 py-3 font-semibold">Staff Name</th>
                  <th className="px-4 py-3 font-semibold">Branch</th>
                  <th className="px-4 py-3 font-semibold">CRM Role</th>
                  <th className="px-4 py-3 font-semibold">Suggested</th>
                  <th className="px-4 py-3 font-semibold">Reason</th>
                  <th className="px-4 py-3 font-semibold text-right">Confirm &amp; Lock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-100">
                {pendingRoles.map((item) => (
                  <tr key={item.id} className="hover:bg-amber-50/30">
                    <td className="px-4 py-3 font-semibold text-slate-900">{item.staff_name}</td>
                    <td className="px-4 py-3 text-slate-700">{item.branch}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      {item.crm_role || '—'}
                    </td>
                    <td className="px-4 py-3 font-semibold text-indigo-700">{item.role}</td>
                    <td className="px-4 py-3 text-amber-900">{item.role_review_status}</td>
                    <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                      {(['SCR', 'TSE', 'DSA'] as const).map((r) => (
                        <button
                          key={r}
                          type="button"
                          disabled={isPending}
                          onClick={() => handleConfirmRole(item.id, r)}
                          className={`px-2.5 py-1 text-xs font-semibold rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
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
    </section>
  );
}
