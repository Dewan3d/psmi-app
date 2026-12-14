'use client';

// ============================================================
// PSMI System — SHS Branch Stock Records (/shs/records)
// ============================================================

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  Building2,
  Search,
  RefreshCw,
  Boxes,
  AlertTriangle,
  Archive,
  UserX,
  X,
} from 'lucide-react';
import type { BranchStockSummary, ExcludedShsStockSummary } from '@/lib/types/shs';
import { ModalWrapper } from '../../components/modal-wrapper';
import { useUser } from '../../components/user-context';
import { fetchReadJson, getCachedRead } from '@/lib/utils/client-read-cache';

type StatusFilter = 'ALL' | 'CRITICAL' | 'LOW_STOCK' | 'HEALTHY';

function getStatusBadgeClasses(status: 'HEALTHY' | 'LOW_STOCK' | 'CRITICAL'): string {
  if (status === 'HEALTHY') return 'bg-emerald-100 text-emerald-700';
  if (status === 'LOW_STOCK') return 'bg-amber-100 text-amber-700';
  return 'bg-red-100 text-red-700';
}

export default function ShsBranchStockRecordsPage() {
  const { isAdmin, isScr } = useUser();
  const [summaries, setSummaries] = useState<BranchStockSummary[]>([]);
  const [excludedStock, setExcludedStock] = useState<ExcludedShsStockSummary | null>(null);
  const [showExcludedModal, setShowExcludedModal] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [branchQuery, setBranchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');

  const loadData = async (bypassCache = false) => {
    const url = '/api/read/shs/records';
    if (!bypassCache) {
      const cached = getCachedRead<{
        summaries: BranchStockSummary[];
        excluded: ExcludedShsStockSummary | null;
      }>(url);
      if (cached && Array.isArray(cached.summaries)) {
        setSummaries(cached.summaries);
        setExcludedStock(cached.excluded);
        setLoadError(null);
        setIsLoading(false);
        fetchReadJson<{
          summaries: BranchStockSummary[];
          excluded: ExcludedShsStockSummary | null;
        }>(url, { bypassCache: true })
          .then((fresh) => {
            if (Array.isArray(fresh?.summaries)) {
              setSummaries(fresh.summaries);
              setExcludedStock(fresh.excluded);
            }
          })
          .catch(() => {});
        return;
      }
    }

    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await fetchReadJson<{
        summaries: BranchStockSummary[];
        excluded: ExcludedShsStockSummary | null;
      }>(url, { bypassCache });
      setSummaries(res.summaries || []);
      setExcludedStock(res.excluded || null);
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to load branch stock records.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData(false);
  }, []);

  const counts = useMemo(() => {
    return {
      all: summaries.length,
      critical: summaries.filter((s) => s.replenishment_status === 'CRITICAL').length,
      lowStock: summaries.filter((s) => s.replenishment_status === 'LOW_STOCK').length,
      healthy: summaries.filter((s) => s.replenishment_status === 'HEALTHY').length,
    };
  }, [summaries]);

  const filteredSummaries = useMemo(() => {
    return summaries.filter((s) => {
      const matchesQuery = s.branch.toLowerCase().includes(branchQuery.trim().toLowerCase());
      const matchesStatus = statusFilter === 'ALL' || s.replenishment_status === statusFilter;
      return matchesQuery && matchesStatus;
    });
  }, [summaries, branchQuery, statusFilter]);

  return (
    <div className="space-y-6">
      {/* ── Heading & Filters Bar ─────────────────────────────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="p-2.5 bg-slate-100 rounded-xl border border-slate-200 text-slate-900">
            <Building2 className="w-5 h-5" />
          </span>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Branch Stock Records
          </h1>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={branchQuery}
              onChange={(e) => setBranchQuery(e.target.value)}
              placeholder="Filter branches..."
              aria-label="Filter branches by name"
              className="w-full sm:w-52 pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </div>

          <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200 overflow-x-auto">
            {(
              [
                { id: 'ALL', label: 'All', count: counts.all },
                { id: 'CRITICAL', label: 'Critical', count: counts.critical },
                { id: 'LOW_STOCK', label: 'Low Stock', count: counts.lowStock },
                { id: 'HEALTHY', label: 'Healthy', count: counts.healthy },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setStatusFilter(pill.id)}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md transition whitespace-nowrap cursor-pointer tabular-nums ${
                  statusFilter === pill.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {pill.label} ({pill.count})
              </button>
            ))}
          </div>

          {excludedStock &&
            (excludedStock.total_excluded_units > 0 ||
              excludedStock.closed_branches.length > 0 ||
              excludedStock.inactive_staff.length > 0) && (
              <button
                type="button"
                onClick={() => setShowExcludedModal(true)}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg transition cursor-pointer whitespace-nowrap tabular-nums"
                title="View CRM stock held by inactive staff or closed branches (excluded from active totals)"
              >
                <Archive className="w-3.5 h-3.5" />
                Excluded ({excludedStock.total_excluded_units.toLocaleString()})
              </button>
            )}

          <button
            type="button"
            onClick={() => loadData(true)}
            disabled={isLoading}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* ── Error Banner ──────────────────────────────────────── */}
      {loadError && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-center justify-between gap-3 text-sm text-red-700"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => loadData(true)}
            className="px-3.5 py-1.5 bg-white border border-red-200 hover:bg-red-100 text-red-700 text-xs font-semibold rounded-lg transition cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* ── Branch Cards Grid ─────────────────────────────────── */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm animate-pulse space-y-4"
            >
              <div className="flex justify-between items-center">
                <div className="h-5 w-32 bg-slate-200 rounded" />
                <div className="h-6 w-20 bg-slate-200 rounded-full" />
              </div>
              <div className="h-20 bg-slate-100 rounded-xl" />
              <div className="space-y-2">
                <div className="h-4 bg-slate-100 rounded" />
                <div className="h-4 bg-slate-100 rounded" />
                <div className="h-4 bg-slate-100 rounded" />
              </div>
            </div>
          ))}
        </div>
      ) : summaries.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center shadow-sm">
          <Boxes className="w-12 h-12 text-slate-400 mx-auto mb-3" />
          <h2 className="text-base font-semibold text-slate-900 mb-2">
            {isScr ? 'No Branch Stock Found for Your Assigned Branch' : 'No Branch Stock Data Synced Yet'}
          </h2>
          {isScr ? (
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Your SCR account must be assigned to an active branch (not a warehouse) to view branch stock records. Please contact an Admin if your branch assignment needs updating.
            </p>
          ) : isAdmin ? (
            <Link
              href="/shs/ledgers"
              className="mt-2 px-4 py-2.5 bg-slate-900 text-white text-sm font-medium rounded-lg hover:bg-slate-800 transition inline-block"
            >
              Go to Ledgers
            </Link>
          ) : (
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              No branch stock records are available yet. Please check back after the next sync.
            </p>
          )}
        </div>
      ) : filteredSummaries.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center shadow-sm">
          <p className="text-sm font-medium text-slate-700">
            No branches match your filter criteria.
          </p>
          <button
            type="button"
            onClick={() => {
              setBranchQuery('');
              setStatusFilter('ALL');
            }}
            className="mt-3 px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition cursor-pointer"
          >
            Clear Filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredSummaries.map((s) => (
            <Link
              key={s.branch}
              href={`/shs/${encodeURIComponent(s.branch)}`}
              className="text-left bg-white border border-slate-200 rounded-xl p-6 shadow-sm hover:border-slate-300 hover:shadow-md transition flex flex-col justify-between focus:outline-none focus:ring-2 focus:ring-slate-900"
            >
              <div className="w-full">
                <div className="flex items-center justify-between gap-2 mb-4">
                  <h2 className="font-semibold text-slate-900 text-lg truncate">
                    {s.branch} Branch
                  </h2>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide shrink-0 ${getStatusBadgeClasses(
                      s.replenishment_status
                    )}`}
                  >
                    {s.replenishment_status.replace('_', ' ')}
                  </span>
                </div>

                <div className="bg-slate-50 rounded-xl p-4 border border-slate-200/80 mb-4">
                  <div className="flex items-baseline justify-between">
                    <span className="text-sm text-slate-600 font-medium">
                      Active SHS Units
                    </span>
                    <span className="text-3xl font-bold text-slate-900 tabular-nums">
                      {s.total_units.toLocaleString()}{' '}
                      <span className="text-xs font-medium text-slate-500">units</span>
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-1.5 tabular-nums">
                    + {s.accessories_count.toLocaleString()} solar panels & accessories in custody
                  </div>
                </div>

                <div className="space-y-2 text-sm">
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="text-slate-500">SCR Holding (Storekeeper)</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {s.scr_holding}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="text-slate-500">TSE Field Supervisors</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {s.tse_holding}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-slate-500">DSA Active Field Custody</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {s.dsa_holding}
                    </span>
                  </div>
                </div>
              </div>

              <div className="w-full mt-5 pt-3.5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 tabular-nums">
                <span>Est. {s.days_of_stock_left} days coverage</span>
                <span className="font-medium text-slate-700">
                  {s.total_sales.toLocaleString()} verified sales →
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}

      {/* ── Excluded Stock Audit Modal (Inactive Staff & Closed Branches) ── */}
      {showExcludedModal && excludedStock && (
        <ModalWrapper
          isOpen={showExcludedModal}
          onClose={() => setShowExcludedModal(false)}
          maxWidth="max-w-3xl"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-amber-50/60">
              <div className="flex items-center gap-2.5">
                <Archive className="w-5 h-5 text-amber-700 shrink-0" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Excluded Stock — Inactive Staff &amp; Closed Branches
                  </h2>
                  <p className="text-xs text-slate-600">
                    Excluded from Active Branch stock totals by default ({excludedStock.total_excluded_units.toLocaleString()} SHS units, {excludedStock.total_excluded_accessories.toLocaleString()} accessories).
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowExcludedModal(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6">
              {/* Closed Branches */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
                  Closed Branches ({excludedStock.closed_branches.length})
                </h3>
                {excludedStock.closed_branches.length === 0 ? (
                  <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    No closed-branch balances found.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {excludedStock.closed_branches.map((cb) => (
                      <div
                        key={cb.branch}
                        className="border border-slate-200 rounded-xl p-4 bg-slate-50/70"
                      >
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <Link
                            href={`/shs/${encodeURIComponent(cb.branch)}`}
                            onClick={() => setShowExcludedModal(false)}
                            className="font-semibold text-sm text-slate-900 hover:text-indigo-700"
                          >
                            {cb.branch} Branch (Closed) →
                          </Link>
                          <span className="text-xs font-bold text-amber-800 bg-amber-100 px-2.5 py-0.5 rounded-full tabular-nums">
                            {cb.units.toLocaleString()} units
                            {cb.accessories > 0 ? ` • +${cb.accessories} acc` : ''}
                          </span>
                        </div>
                        {cb.custodians.length > 0 && (
                          <div className="divide-y divide-slate-200/70 text-xs">
                            {cb.custodians.map((c) => (
                              <div
                                key={`${cb.branch}-${c.name}`}
                                className="py-1.5 flex items-center justify-between gap-2"
                              >
                                <span className="text-slate-700">
                                  {c.name}{' '}
                                  <span className="text-slate-400">({c.role})</span>
                                </span>
                                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                  {c.units} units
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Inactive Staff */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3 flex items-center gap-1.5">
                  <UserX className="w-3.5 h-3.5 text-slate-500" />
                  Inactive / Disabled Staff in Active Branches ({excludedStock.inactive_staff.length})
                </h3>
                {excludedStock.inactive_staff.length === 0 ? (
                  <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    No inactive staff currently hold stock in active branches.
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider border-b border-slate-200">
                        <tr>
                          <th className="px-3.5 py-2.5">Branch</th>
                          <th className="px-3.5 py-2.5">Staff Name</th>
                          <th className="px-3.5 py-2.5">Role</th>
                          <th className="px-3.5 py-2.5 text-right">Units</th>
                          <th className="px-3.5 py-2.5 text-right">Accessories</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {excludedStock.inactive_staff.map((st) => (
                          <tr key={`${st.branch}-${st.staff_id}`} className="hover:bg-slate-50">
                            <td className="px-3.5 py-2 font-medium text-slate-900">{st.branch}</td>
                            <td className="px-3.5 py-2 text-slate-700">{st.name}</td>
                            <td className="px-3.5 py-2 text-slate-500">{st.role}</td>
                            <td className="px-3.5 py-2 text-right font-mono font-bold text-slate-900 tabular-nums">
                              {st.units}
                            </td>
                            <td className="px-3.5 py-2 text-right font-mono text-slate-600 tabular-nums">
                              {st.accessories}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </ModalWrapper>
      )}
    </div>
  );
}

