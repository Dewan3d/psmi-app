'use client';

// ============================================================
// PSMI System — Phase 5: Unified Personal Staff Wallets
// Route: /shs/wallets ("Newton's Law" — Keyed by staff_id)
// ============================================================

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Wallet,
  RefreshCw,
  Search,
  ArrowUpRight,
  ArrowDownLeft,
  Award,
  X,
  CheckCircle2,
  AlertTriangle,
  Package,
  ScanBarcode,
  ChevronRight,
} from 'lucide-react';
import {
  getStaffWalletsOverviewAction,
  getStaffWalletDetailAction,
  syncStaffWalletsAction,
  type StaffWalletsOverviewResult,
  type StaffWalletSummary,
  type StaffWalletDetail,
} from '@/actions/shs/staff-wallets';
import { isClosedShsBranch } from '@/lib/shs/branch-aliases';
import { useUser } from '../../components/user-context';

type RoleFilter = 'ALL' | 'BRANCH_STORE' | 'SCR' | 'TSE' | 'DSA' | 'PROMOTED';

export default function StaffWalletsPage() {
  const { isAdmin, isScr, role } = useUser();

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [overview, setOverview] = useState<StaffWalletsOverviewResult | null>(null);

  const isScrUser = isScr || Boolean(overview?.isScr);
  const canSync = !isScrUser && (isAdmin || role === 'WAREHOUSE_MANAGER');

  // Filters
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('ALL');
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [showExcluded, setShowExcluded] = useState(false);

  // Detail modal
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<StaffWalletDetail | null>(null);
  const [detailTab, setDetailTab] = useState<'holdings' | 'ledger'>('holdings');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getStaffWalletsOverviewAction();
      setOverview(res);
      if (!res.ok && res.error) {
        setBanner({ type: 'error', message: res.error });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleSyncWallets = async () => {
    setSyncing(true);
    setBanner(null);
    try {
      const res = await syncStaffWalletsAction();
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await loadOverview();
    } finally {
      setSyncing(false);
    }
  };

  const openWalletDetail = async (wallet: StaffWalletSummary) => {
    setSelectedStaffId(wallet.staffId);
    setDetailTab('holdings');
    setDetailLoading(true);
    setDetail(null);
    try {
      const res = await getStaffWalletDetailAction(wallet.staffId);
      setDetail(res);
    } finally {
      setDetailLoading(false);
    }
  };

  const { visibleWalletsBase, excludedCount, displayTotals } = useMemo(() => {
    const all = overview?.wallets || [];
    const excluded = all.filter((w) => !w.isActive || isClosedShsBranch(w.branch));
    const base = showExcluded
      ? all
      : all.filter((w) => w.isActive && !isClosedShsBranch(w.branch));
    return {
      visibleWalletsBase: base,
      excludedCount: excluded.length,
      displayTotals: {
        staffCount: base.length,
        totalSerializedHeld: base.reduce((s, w) => s + w.serializedCount, 0),
        totalAccessoryUnits: base.reduce((s, w) => s + w.accessoryUnits, 0),
        promotedCount: base.filter((w) => w.isPromoted).length,
      },
    };
  }, [overview, showExcluded]);

  const filteredWallets = useMemo(() => {
    if (!overview) return [];
    const q = search.trim().toLowerCase();
    return visibleWalletsBase.filter((w) => {
      if (!overview.isScr && branchFilter !== 'ALL' && w.branch !== branchFilter) return false;
      if (roleFilter === 'PROMOTED' && !w.isPromoted) return false;
      if (roleFilter !== 'ALL' && roleFilter !== 'PROMOTED') {
        if (!w.currentRole.toUpperCase().includes(roleFilter)) return false;
      }
      if (q) {
        const hay = `${w.staffName} ${w.staffId} ${w.branch} ${w.currentRole}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [overview, visibleWalletsBase, search, roleFilter, branchFilter]);

  const eventLabel = (type: string) => {
    switch (type) {
      case 'GROUND_ZERO_OPENING':
        return 'Ground Zero Opening';
      case 'CRM_TRANSFER_IN':
        return 'CRM Transfer In';
      case 'CRM_TRANSFER_OUT':
        return 'CRM Transfer Out';
      case 'CRM_SALE':
        return 'CRM Sale';
      case 'CRM_REPLACEMENT':
        return 'Replacement';
      case 'CRM_RETURN_REFUND':
        return 'Return & Refund';
      case 'CRM_REPOSSESSION':
        return 'Repossession';
      case 'BRANCH_SCAN_OUT':
        return 'Branch Scan Out';
      case 'BRANCH_SCAN_IN':
        return 'Branch Scan In';
      case 'CLAIM_OUT':
        return 'Claim Out';
      case 'CLAIM_IN':
        return 'Claim In';
      default:
        return type;
    }
  };

  return (
    <div className="w-full max-w-6xl mx-auto space-y-5 pb-14 apple-page-forward">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center shrink-0">
            <Wallet className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 truncate">
              {overview?.isScr && overview.myBranch
                ? `${overview.myBranch} — Staff Wallets`
                : 'Unified Personal Staff Wallets'}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Keyed by immutable <code className="font-mono">staff_id</code> — promotions preserve
              all holdings &amp; full debit/credit history.
            </p>
          </div>
        </div>

        {!isScrUser && (
          <div className="flex items-center gap-2 shrink-0">
            {canSync && (
              <button
                type="button"
                disabled={syncing || overview?.migrationNeeded}
                onClick={handleSyncWallets}
                className="h-10 px-3.5 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing Wallets...' : 'Sync Wallets'}
              </button>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={loadOverview}
              className="w-10 h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center cursor-pointer disabled:opacity-50"
              aria-label="Refresh wallets"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        )}
      </div>

      {/* Migration Banner */}
      {overview?.migrationNeeded && (
        <div className="p-4 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs space-y-1.5">
          <p className="font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            Phase 5 SQL Migration Required
          </p>
          <p>
            Run <code>psmi-app/supabase/migrations/20261130_phase5_staff_wallets.sql</code> in your
            Supabase SQL Editor, then click <strong>Refresh</strong> and{' '}
            <strong>Sync Wallets</strong>.
          </p>
        </div>
      )}

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span className="break-words">{banner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Compact Summary Strip */}
      {!overview?.migrationNeeded && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
            <p className="text-xs font-medium text-slate-500">
              {showExcluded ? 'All Staff Wallets' : 'Active Staff Wallets'}
            </p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {displayTotals.staffCount}
            </p>
          </div>
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Serialized Units Held</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {displayTotals.totalSerializedHeld}
            </p>
          </div>
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Accessory Units Held</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {displayTotals.totalAccessoryUnits}
            </p>
          </div>
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
            <p className="text-xs font-medium text-slate-500">Promoted Staff Preserved</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {displayTotals.promotedCount}
            </p>
          </div>
        </div>
      )}

      {/* Search + Quick Role Pills + Branch Filter */}
      {!overview?.migrationNeeded && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by staff name, CRM code (BGO...), or branch..."
                className="w-full h-11 text-sm pl-10 pr-8 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {!overview?.isScr && (overview?.branches.length ?? 0) > 0 && (
              <select
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                className="h-11 px-3 text-xs font-semibold rounded-xl border border-slate-200 bg-white sm:w-52"
              >
                <option value="ALL">All Branches</option>
                {overview?.branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {(
              [
                { id: 'ALL', label: 'All Wallets' },
                { id: 'BRANCH_STORE', label: 'Branch Stores' },
                { id: 'SCR', label: 'SCR' },
                { id: 'TSE', label: 'TSE' },
                { id: 'DSA', label: 'DSA' },
                { id: 'PROMOTED', label: 'Promoted Only' },
              ] as Array<{ id: RoleFilter; label: string }>
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setRoleFilter(pill.id)}
                className={`h-9 px-3.5 rounded-full text-xs font-semibold shrink-0 transition cursor-pointer ${
                  roleFilter === pill.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                {pill.label}
              </button>
            ))}
            {excludedCount > 0 && (
              <button
                type="button"
                onClick={() => setShowExcluded((v) => !v)}
                className={`h-9 px-3.5 rounded-full text-xs font-semibold shrink-0 transition cursor-pointer ml-auto ${
                  showExcluded
                    ? 'bg-amber-600 text-white'
                    : 'bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100'
                }`}
              >
                {showExcluded
                  ? `Showing Inactive & Closed (${excludedCount})`
                  : `Include Inactive & Closed (${excludedCount})`}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Staff Wallets List */}
      {!overview?.migrationNeeded && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          {loading ? (
            <div className="divide-y divide-slate-100">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="p-4 space-y-2">
                  <div className="h-4 w-48 skeleton" />
                  <div className="h-3 w-64 skeleton" />
                </div>
              ))}
            </div>
          ) : filteredWallets.length === 0 ? (
            <div className="py-12 px-5 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                <Wallet className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-bold text-slate-900">
                  {overview?.wallets.length === 0
                    ? 'No staff wallet movements synced yet'
                    : 'No matching staff wallets'}
                </p>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  {overview?.wallets.length === 0
                    ? canSync
                      ? 'Click Sync Wallets above to seed opening balances from Ground Zero and replay post-cutoff movements.'
                      : 'No wallet balances have been synced for your branch yet. Check back after HQ runs a sync.'
                    : 'Try clearing your search or role filter.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredWallets.map((w) => (
                <button
                  key={w.staffId}
                  type="button"
                  onClick={() => openWalletDetail(w)}
                  className="w-full p-4 text-left hover:bg-slate-50/70 transition flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-900 truncate">
                        {w.staffName}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                        {w.currentRole}
                      </span>
                      {!w.isActive && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                          Inactive Staff
                        </span>
                      )}
                      {isClosedShsBranch(w.branch) && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-700">
                          Closed Branch
                        </span>
                      )}
                      {w.isPromoted && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 inline-flex items-center gap-0.5">
                          <Award className="w-3 h-3" />
                          {w.rolesSeen.join(' → ')}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 truncate">
                      <span>{w.branch}</span>
                      <span className="text-slate-300"> • </span>
                      <span className="font-mono text-[11px]">{w.staffId}</span>
                      <span className="text-slate-300"> • </span>
                      <span>{w.movementCount} ledger events</span>
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <p className="text-sm font-bold text-slate-900 tabular-nums">
                        {w.serializedCount}{' '}
                        <span className="text-xs font-medium text-slate-500">units</span>
                      </p>
                      {w.accessoryUnits > 0 && (
                        <p className="text-[11px] font-semibold text-emerald-700 tabular-nums">
                          +{w.accessoryUnits} acc.
                        </p>
                      )}
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Staff Wallet Detail Modal / Bottom Sheet */}
      {selectedStaffId && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedStaffId(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-2xl bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 flex flex-col max-h-[88vh] overflow-hidden apple-page-forward"
          >
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-900 truncate">
                  {detail?.summary?.staffName || 'Staff Wallet'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {detail?.summary?.branch} •{' '}
                  <span className="font-mono">{selectedStaffId}</span>
                  {detail?.summary?.isPromoted && (
                    <span className="ml-2 font-semibold text-indigo-700">
                      ({detail.summary.rolesSeen.join(' → ')})
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStaffId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tabs */}
            <div className="px-5 pt-3 pb-2 border-b border-slate-100 flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setDetailTab('holdings')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  detailTab === 'holdings'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Current Holdings ({detail?.heldSerials.length ?? 0} units)
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('ledger')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  detailTab === 'ledger'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Debit / Credit Ledger ({detail?.movements.length ?? 0})
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {detailLoading ? (
                <div className="space-y-3">
                  <div className="h-12 skeleton" />
                  <div className="h-12 skeleton" />
                  <div className="h-12 skeleton" />
                </div>
              ) : !detail?.ok ? (
                <p className="text-xs text-red-600 font-medium">{detail?.error}</p>
              ) : detailTab === 'holdings' ? (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <h3 className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                      <ScanBarcode className="w-3.5 h-3.5 text-indigo-600" />
                      Serialized Devices Held ({detail.heldSerials.length})
                    </h3>
                    {detail.heldSerials.length === 0 ? (
                      <p className="text-xs text-slate-400">No serialized devices currently held.</p>
                    ) : (
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                        {detail.heldSerials.map((s) => (
                          <div
                            key={s.serialNumber}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-mono font-bold text-slate-900 break-all">
                                {s.serialNumber}
                              </p>
                              <p className="font-mono text-[11px] text-slate-500">{s.sku}</p>
                            </div>
                            <span className="text-[11px] text-slate-400 shrink-0">
                              {new Date(s.since).toLocaleDateString('en-GB')}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {detail.accessoryBalances.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                        <Package className="w-3.5 h-3.5 text-emerald-600" />
                        Accessory Balances ({detail.accessoryBalances.length} SKUs)
                      </h3>
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                        {detail.accessoryBalances.map((a) => (
                          <div
                            key={a.sku}
                            className="px-3.5 py-2 flex items-center justify-between text-xs"
                          >
                            <span className="font-mono font-bold text-slate-900">{a.sku}</span>
                            <span className="font-bold text-emerald-700 tabular-nums">
                              × {a.qty}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white">
                  {detail.movements.map((m) => {
                    const isCredit = m.qty_delta > 0;
                    return (
                      <div key={m.id} className="px-3.5 py-3 flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span
                            className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                              isCredit
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-red-50 text-red-700'
                            }`}
                          >
                            {isCredit ? (
                              <ArrowDownLeft className="w-4 h-4" />
                            ) : (
                              <ArrowUpRight className="w-4 h-4" />
                            )}
                          </span>
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-900">
                              {eventLabel(m.event_type)}
                              <span className="ml-1.5 font-normal text-slate-500">
                                ({m.staff_role})
                              </span>
                            </p>
                            <p className="font-mono text-[11px] text-slate-700 break-all mt-0.5">
                              {m.serial_number ? `${m.serial_number} (${m.sku})` : m.sku}
                            </p>
                            <p className="text-[11px] text-slate-400 mt-0.5">
                              {m.counterparty ? `${m.counterparty} • ` : ''}
                              {new Date(m.event_at).toLocaleString('en-GB', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`font-mono text-xs font-bold shrink-0 tabular-nums ${
                            isCredit ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {isCredit ? `+${m.qty_delta}` : m.qty_delta}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
