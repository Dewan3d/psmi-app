'use client';

// ============================================================
// PSMI System — Unified SHS Analytics (/shs/analytics)
// Stock & Custody + Sales Performance + Branch Breakdown
// ============================================================

import { useState, useEffect, useMemo, useCallback, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  TrendingUp,
  RefreshCw,
  BarChart3,
  Layers,
  Users,
  Boxes,
  ArrowRight,
  AlertTriangle,
  X,
  Building2,
} from 'lucide-react';
import type { ShsAnalyticsData } from '@/lib/types/shs';
import type { SalesGranularity } from '@/actions/shs/sales-analytics';
import SalesAnalyticsView from './components/sales-analytics-view';
import BranchBreakdownView from './components/branch-breakdown-view';
import { fetchReadJson, getCachedRead } from '@/lib/utils/client-read-cache';

type AnalyticsTab = 'stock' | 'sales' | 'branches';
type SkuCategoryFilter = 'ALL' | 'SHS' | 'ACCESSORY';

const VALID_GRANULARITIES = new Set<SalesGranularity>([
  'DAILY',
  'WEEKLY',
  'MONTHLY',
  'QUARTERLY',
  'YEARLY',
  'CUSTOM',
]);

const FUNNEL_BAR_COLORS = [
  'bg-slate-900',
  'bg-emerald-600',
  'bg-blue-600',
  'bg-amber-500',
  'bg-indigo-600',
];

const FUNNEL_DOT_COLORS = [
  'bg-slate-900',
  'bg-emerald-500',
  'bg-blue-500',
  'bg-amber-500',
  'bg-indigo-600',
];

function ShsAnalyticsPageInner() {
  const searchParams = useSearchParams();

  const [activeView, setActiveView] = useState<AnalyticsTab>(() => {
    const raw = searchParams.get('view');
    if (raw === 'sales') return 'sales';
    if (raw === 'branches') return 'branches';
    return 'stock';
  });
  const [selectedBranch, setSelectedBranch] = useState<string>(
    () => searchParams.get('branch') || 'ALL'
  );
  const [salesGranularity, setSalesGranularity] = useState<SalesGranularity>(() => {
    const raw = String(searchParams.get('granularity') || '').toUpperCase() as SalesGranularity;
    return VALID_GRANULARITIES.has(raw) ? raw : 'MONTHLY';
  });
  const [salesAnchorDate, setSalesAnchorDate] = useState<string>(
    () => searchParams.get('anchor') || ''
  );
  const [salesBranches, setSalesBranches] = useState<string[]>([]);
  const [salesRefreshSignal, setSalesRefreshSignal] = useState(0);

  const [skuCategory, setSkuCategory] = useState<SkuCategoryFilter>('ALL');
  const [data, setData] = useState<ShsAnalyticsData | null>(null);
  const [loadedStockBranch, setLoadedStockBranch] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Sync URL query params cleanly without full page reloads
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams();
    if (activeView === 'sales') params.set('view', 'sales');
    if (activeView === 'branches') params.set('view', 'branches');
    if (selectedBranch !== 'ALL') params.set('branch', selectedBranch);
    if (activeView === 'sales' || activeView === 'branches') {
      if (salesGranularity !== 'MONTHLY') params.set('granularity', salesGranularity);
      if (salesAnchorDate) params.set('anchor', salesAnchorDate);
    }
    const qs = params.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, '', nextUrl);
  }, [activeView, selectedBranch, salesGranularity, salesAnchorDate]);

  const loadAnalytics = useCallback(async (branchArg: string, bypassCache = false) => {
    const url = `/api/read/shs/analytics?branch=${encodeURIComponent(branchArg)}`;
    if (!bypassCache) {
      const cached = getCachedRead<{ data: ShsAnalyticsData | null }>(url);
      if (cached?.data) {
        setData(cached.data);
        setLoadedStockBranch(branchArg);
        setLoadError(null);
        setIsLoading(false);
        fetchReadJson<{ data: ShsAnalyticsData | null }>(url, { bypassCache: true })
          .then((fresh) => {
            if (fresh?.data) {
              setData(fresh.data);
              setLoadedStockBranch(branchArg);
            }
          })
          .catch(() => {});
        return;
      }
    }

    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await fetchReadJson<{ data: ShsAnalyticsData | null }>(url, { bypassCache });
      if (res?.data) {
        setData(res.data);
        setLoadedStockBranch(branchArg);
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Unable to load SHS analytics right now.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Load Stock Analytics only when Stock tab is active (avoids unnecessary work when landing on Sales tab)
  useEffect(() => {
    if (activeView === 'stock' && loadedStockBranch !== selectedBranch) {
      loadAnalytics(selectedBranch);
    }
  }, [activeView, selectedBranch, loadedStockBranch, loadAnalytics]);

  const handleBranchSelect = (branch: string) => {
    setSelectedBranch(branch);
  };

  const handleRefresh = () => {
    if (activeView === 'stock') {
      loadAnalytics(selectedBranch);
    } else {
      setSalesRefreshSignal((n) => n + 1);
    }
  };

  const mergedBranches = useMemo(() => {
    const set = new Set<string>([...(data?.branches || []), ...salesBranches]);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [data?.branches, salesBranches]);

  const filteredSkus = useMemo(() => {
    const list = data?.skuDistributionChart || [];
    const scoped =
      skuCategory === 'ALL' ? list : list.filter((item) => item.category === skuCategory);
    return scoped.slice(0, 12);
  }, [data, skuCategory]);

  const maxCustodyTotal = useMemo(
    () => Math.max(1, ...(data?.custodySplitChart.map((c) => c.total) || [1])),
    [data]
  );

  const maxVelocity = useMemo(
    () =>
      Math.max(
        1,
        ...(data?.velocityTrendChart.flatMap((v) => [
          v.hqInboundUnits,
          v.dispatchedToDsaUnits,
          v.verifiedSalesCount,
        ]) || [1])
      ),
    [data]
  );

  const maxSkuVol = useMemo(
    () => Math.max(1, ...filteredSkus.map((s) => s.totalVolume)),
    [filteredSkus]
  );

  const maxFunnelUnits = useMemo(
    () => Math.max(1, ...(data?.custodyFunnel.map((f) => f.units) || [1])),
    [data]
  );

  const isNetworkWide = selectedBranch === 'ALL';
  const showSkeleton = (isLoading || loadedStockBranch !== selectedBranch) && !data;

  return (
    <div className="space-y-5 pb-12">
      {/* ── Page Header ───────────────────────────────────────── */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0 mt-0.5">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                SHS Analytics
              </h1>
              {isNetworkWide ? (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700">
                  Network-Wide
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => handleBranchSelect('ALL')}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition-colors cursor-pointer"
                  title="Clear branch scope"
                >
                  <span>{selectedBranch} Branch</span>
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <p className="text-sm text-slate-600 mt-1 max-w-2xl">
              {activeView === 'stock'
                ? 'Live branch custody distribution, weekly dispatch-to-sales velocity, SKU volume, and field conversion rates.'
                : activeView === 'branches'
                  ? 'Side-by-side branch sales scorecards, period-by-period comparison matrix, top DSAs, and branch drill-downs across every time horizon.'
                  : 'Verified branch sales volume, collections, and sale-by-sale order details across daily, weekly, monthly, quarterly, and yearly horizons.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
          <label htmlFor="analytics-branch-select" className="sr-only">
            Filter analytics by branch
          </label>
          <select
            id="analytics-branch-select"
            value={selectedBranch}
            onChange={(e) => handleBranchSelect(e.target.value)}
            disabled={activeView === 'stock' && isLoading && !data}
            className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-slate-900 min-w-[190px] focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:opacity-50"
          >
            <option value="ALL">All Branches ({mergedBranches.length})</option>
            {mergedBranches.map((b) => (
              <option key={b} value={b}>
                {b} Branch
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={activeView === 'stock' && isLoading}
            aria-label="Refresh analytics"
            title="Refresh"
            className="p-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-1"
          >
            <RefreshCw className={`w-4 h-4 ${activeView === 'stock' && isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* ── Segmented View Switcher: Stock & Custody | Sales Performance | Branch Breakdown ── */}
      <div
        role="tablist"
        aria-label="Analytics lens"
        className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-200/75"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'stock'}
          onClick={() => setActiveView('stock')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
            activeView === 'stock'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Boxes className="w-3.5 h-3.5" />
          <span>Stock &amp; Custody</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'sales'}
          onClick={() => setActiveView('sales')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
            activeView === 'sales'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <TrendingUp className="w-3.5 h-3.5" />
          <span>Sales Performance</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'branches'}
          onClick={() => setActiveView('branches')}
          className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
            activeView === 'branches'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Building2 className="w-3.5 h-3.5" />
          <span>Branch Breakdown</span>
        </button>
      </div>

      {activeView === 'sales' ? (
        <SalesAnalyticsView
          selectedBranch={selectedBranch}
          onSelectBranch={handleBranchSelect}
          onBranchesLoaded={setSalesBranches}
          granularity={salesGranularity}
          onChangeGranularity={setSalesGranularity}
          anchorDate={salesAnchorDate}
          onChangeAnchorDate={setSalesAnchorDate}
          refreshSignal={salesRefreshSignal}
        />
      ) : activeView === 'branches' ? (
        <BranchBreakdownView
          selectedBranch={selectedBranch}
          onBranchesLoaded={setSalesBranches}
          granularity={salesGranularity}
          onChangeGranularity={setSalesGranularity}
          anchorDate={salesAnchorDate}
          onChangeAnchorDate={setSalesAnchorDate}
          refreshSignal={salesRefreshSignal}
          onInspectBranchSales={(branch, targetAnchorDate, targetGranularity) => {
            setSelectedBranch(branch);
            if (targetGranularity) setSalesGranularity(targetGranularity);
            if (targetAnchorDate) setSalesAnchorDate(targetAnchorDate);
            setActiveView('sales');
          }}
        />
      ) : (
        <>

      {/* ── Error Banner ──────────────────────────────────────── */}
      {loadError && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl border border-red-200 bg-red-50 text-red-900 text-xs font-medium flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => loadAnalytics(selectedBranch)}
            className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-800 font-semibold hover:bg-red-100 cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* ── Unified 4-Column Operational KPI Strip ────────────── */}
      <section
        aria-label="Key metrics"
        className={`bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden transition-opacity ${
          isLoading && data ? 'opacity-65' : 'opacity-100'
        }`}
      >
        {showSkeleton ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="p-5 space-y-2.5 animate-pulse">
                <div className="h-3 w-28 bg-slate-100 rounded" />
                <div className="h-8 w-24 bg-slate-100 rounded" />
                <div className="h-3 w-36 bg-slate-100 rounded" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80">
            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">Active Branch Stock</span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {(data?.kpis.totalBranchStock ?? 0).toLocaleString()}{' '}
                <span className="text-xs font-medium text-slate-500">SHS</span>
              </span>
              <span className="text-xs text-slate-500 mt-1 block tabular-nums">
                SCR {(data?.kpis.scrStock ?? 0).toLocaleString()} · TSE{' '}
                {(data?.kpis.tseStock ?? 0).toLocaleString()} · DSA{' '}
                {(data?.kpis.dsaStock ?? 0).toLocaleString()}
              </span>
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">
                Accessories &amp; Panels
              </span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {(data?.kpis.accessoriesStock ?? 0).toLocaleString()}{' '}
                <span className="text-xs font-medium text-slate-500">pcs</span>
              </span>
              <span className="text-xs text-slate-500 mt-1 block">
                Active unsold accessories in custody
              </span>
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">
                Verified Customer Sales
              </span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {(data?.kpis.totalVerifiedSales ?? 0).toLocaleString()}{' '}
                <span className="text-xs font-medium text-slate-500">orders</span>
              </span>
              <span className="text-xs text-slate-500 mt-1 block tabular-nums">
                {(data?.kpis.salesLast30d ?? 0).toLocaleString()} paid in last 30 days
              </span>
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">
                Field Stock Conversion
              </span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {data?.kpis.fieldConversionRate ?? 0}%
              </span>
              <span className="text-xs text-slate-500 mt-1 block">
                Verified sales vs. unsold DSA stock
              </span>
            </div>
          </div>
        )}
      </section>

      {/* ── Custody Flow Pipeline (Unified 5-Column Strip, No Nested Cards) ── */}
      <section
        aria-labelledby="pipeline-heading"
        className={`bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden transition-opacity ${
          isLoading && data ? 'opacity-65' : 'opacity-100'
        }`}
      >
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-slate-700 shrink-0" />
            <h2 id="pipeline-heading" className="text-sm font-bold text-slate-900">
              Custody Flow Pipeline
            </h2>
          </div>
          <span className="text-xs text-slate-500">
            HQ Dispatch → SCR Store → TSE Supervisors → DSA Field → Customer Sale
          </span>
        </div>

        {showSkeleton ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="p-5 space-y-2.5 animate-pulse">
                <div className="h-3 w-24 bg-slate-100 rounded" />
                <div className="h-7 w-20 bg-slate-100 rounded" />
                <div className="h-2 w-full bg-slate-100 rounded-full" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80">
            {(data?.custodyFunnel || []).map((step, idx) => {
              const pct = Math.max(4, Math.round((step.units / maxFunnelUnits) * 100));
              const barColor = FUNNEL_BAR_COLORS[idx] || 'bg-slate-900';
              const dotColor = FUNNEL_DOT_COLORS[idx] || 'bg-slate-900';

              return (
                <div key={step.stage} className="p-5 flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} aria-hidden="true" />
                        {step.stage}
                      </span>
                      {idx < 4 && (
                        <ArrowRight
                          className="w-3.5 h-3.5 text-slate-400 hidden lg:block shrink-0"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <div className="text-2xl font-bold text-slate-900 tabular-nums mt-2">
                      {step.units.toLocaleString()}{' '}
                      <span className="text-xs font-medium text-slate-500">SHS</span>
                    </div>
                    <div className="text-xs text-slate-600 tabular-nums mt-0.5">
                      + {step.accessories.toLocaleString()} accessories
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                    <p className="text-xs text-slate-500 leading-snug">{step.description}</p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Row 1: Custody Split + Weekly Velocity ────────────── */}
      <div
        className={`grid grid-cols-1 lg:grid-cols-2 gap-5 transition-opacity ${
          isLoading && data ? 'opacity-65' : 'opacity-100'
        }`}
      >
        {/* Custody Split Stacked Bar Chart */}
        <section
          aria-labelledby="custody-split-heading"
          className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="custody-split-heading" className="text-sm font-bold text-slate-900">
                {isNetworkWide ? 'Branch Custody Split' : `${selectedBranch} Custodian Split`}
              </h2>
              {isNetworkWide && (
                <p className="text-xs text-slate-500 mt-0.5">
                  Click any branch to filter analytics to that location.
                </p>
              )}
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" aria-hidden="true" />
                SCR
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" aria-hidden="true" />
                TSE
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" aria-hidden="true" />
                DSA
              </span>
            </div>
          </div>

          <div className="p-5 sm:p-6 space-y-3.5 flex-1">
            {showSkeleton ? (
              Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="space-y-1.5 animate-pulse">
                  <div className="flex justify-between">
                    <div className="h-3.5 w-24 bg-slate-100 rounded" />
                    <div className="h-3.5 w-40 bg-slate-100 rounded" />
                  </div>
                  <div className="h-3 w-full bg-slate-100 rounded-md" />
                </div>
              ))
            ) : (data?.custodySplitChart || []).length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-600">
                No active custody records for this scope.
              </p>
            ) : (
              (data?.custodySplitChart || []).map((row) => {
                const scrPct = (row.scr / maxCustodyTotal) * 100;
                const tsePct = (row.tse / maxCustodyTotal) * 100;
                const dsaPct = (row.dsa / maxCustodyTotal) * 100;

                const content = (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 truncate max-w-[190px]">
                        {row.name}
                      </span>
                      <span className="text-slate-600 tabular-nums">
                        <strong className="text-slate-900">{row.total}</strong> SHS · SCR {row.scr} · TSE{' '}
                        {row.tse} · DSA {row.dsa} · {row.accessories} acc
                      </span>
                    </div>
                    <div className="w-full h-3 bg-slate-100 rounded-md overflow-hidden flex">
                      {row.scr > 0 && (
                        <div
                          className="bg-emerald-600 h-full"
                          style={{ width: `${Math.max(2, scrPct)}%` }}
                          title={`SCR Storekeeper: ${row.scr} units`}
                        />
                      )}
                      {row.tse > 0 && (
                        <div
                          className="bg-blue-600 h-full"
                          style={{ width: `${Math.max(2, tsePct)}%` }}
                          title={`TSE Supervisors: ${row.tse} units`}
                        />
                      )}
                      {row.dsa > 0 && (
                        <div
                          className="bg-amber-500 h-full"
                          style={{ width: `${Math.max(2, dsaPct)}%` }}
                          title={`DSA Field Agents: ${row.dsa} units`}
                        />
                      )}
                    </div>
                  </>
                );

                return isNetworkWide ? (
                  <button
                    key={row.name}
                    type="button"
                    onClick={() => handleBranchSelect(row.name)}
                    className="w-full text-left space-y-1.5 p-2 -mx-2 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  >
                    {content}
                  </button>
                ) : (
                  <div key={row.name} className="space-y-1.5">
                    {content}
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Weekly Movement Velocity (Clean Divided Rows, No Nested Cards) */}
        <section
          aria-labelledby="velocity-heading"
          className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-slate-700 shrink-0" />
              <h2 id="velocity-heading" className="text-sm font-bold text-slate-900">
                Weekly Inbound, Dispatch &amp; Sales
              </h2>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" aria-hidden="true" />
                HQ In
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-indigo-600" aria-hidden="true" />
                To DSA
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-rose-600" aria-hidden="true" />
                Sold
              </span>
            </div>
          </div>

          {showSkeleton ? (
            <div className="p-5 space-y-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-14 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : (data?.velocityTrendChart || []).length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-600">
              No weekly movement data available for this selection.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {(data?.velocityTrendChart || []).map((wk) => {
                const inPct = Math.round((wk.hqInboundUnits / maxVelocity) * 100);
                const dsaPct = Math.round((wk.dispatchedToDsaUnits / maxVelocity) * 100);
                const salePct = Math.round((wk.verifiedSalesCount / maxVelocity) * 100);

                return (
                  <div key={wk.period} className="px-5 sm:px-6 py-3.5 space-y-2 hover:bg-slate-50/60">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 tabular-nums">
                        Week of {wk.label}
                      </span>
                      <span className="text-slate-600 tabular-nums">
                        +{wk.hqInboundUnits.toLocaleString()} HQ · {wk.dispatchedToDsaUnits.toLocaleString()} DSA ·{' '}
                        <strong className="text-rose-700">
                          {wk.verifiedSalesCount.toLocaleString()} Sold
                        </strong>
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2.5">
                        <span className="text-xs text-slate-500 w-14 shrink-0">HQ In</span>
                        <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="bg-emerald-600 h-full rounded-full"
                            style={{ width: `${inPct}%` }}
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="text-xs text-slate-500 w-14 shrink-0">To DSA</span>
                        <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="bg-indigo-600 h-full rounded-full"
                            style={{ width: `${dsaPct}%` }}
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="text-xs text-slate-500 w-14 shrink-0">Sold</span>
                        <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="bg-rose-600 h-full rounded-full"
                            style={{ width: `${salePct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* ── Row 2: SKU Distribution + Conversion Table ────────── */}
      <div
        className={`grid grid-cols-1 lg:grid-cols-2 gap-5 transition-opacity ${
          isLoading && data ? 'opacity-65' : 'opacity-100'
        }`}
      >
        {/* SKU & Accessory Distribution */}
        <section
          aria-labelledby="sku-dist-heading"
          className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Boxes className="w-4 h-4 text-slate-700 shrink-0" />
              <h2 id="sku-dist-heading" className="text-sm font-bold text-slate-900">
                SKU &amp; Accessory Volume
              </h2>
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'SHS', label: 'SHS Units' },
                  { id: 'ACCESSORY', label: 'Accessories' },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setSkuCategory(pill.id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    skuCategory === pill.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          </div>

          <div className="px-5 sm:px-6 py-2.5 bg-slate-50/70 border-b border-slate-100 flex items-center justify-end gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" aria-hidden="true" />
              SCR
            </span>
            <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
              <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" aria-hidden="true" />
              Field
            </span>
            <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
              <span className="w-2.5 h-2.5 rounded-sm bg-slate-800" aria-hidden="true" />
              Sold
            </span>
          </div>

          <div className="p-5 sm:p-6 space-y-3.5 flex-1">
            {showSkeleton ? (
              Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="space-y-1.5 animate-pulse">
                  <div className="h-3.5 w-48 bg-slate-100 rounded" />
                  <div className="h-2.5 w-full bg-slate-100 rounded-md" />
                </div>
              ))
            ) : filteredSkus.length === 0 ? (
              <p className="py-10 text-center text-xs text-slate-600">
                No SKUs found for this category and branch scope.
              </p>
            ) : (
              filteredSkus.map((item) => {
                const scrPct = (item.scrHeld / maxSkuVol) * 100;
                const fieldPct = (item.fieldHeld / maxSkuVol) * 100;
                const soldPct = (item.soldCount / maxSkuVol) * 100;

                return (
                  <div key={item.sku} className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 flex items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-semibold shrink-0 ${
                            item.category === 'SHS'
                              ? 'bg-slate-900 text-white'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {item.category === 'SHS' ? 'SHS' : 'Acc'}
                        </span>
                        <span className="font-semibold text-slate-900 truncate" title={item.sku}>
                          {item.label}
                        </span>
                      </div>
                      <span className="text-slate-600 tabular-nums shrink-0">
                        SCR {item.scrHeld} · Field {item.fieldHeld} ·{' '}
                        <strong className="text-slate-900">Sold {item.soldCount}</strong>
                      </span>
                    </div>

                    <div className="w-full h-2.5 bg-slate-100 rounded-md overflow-hidden flex">
                      {item.scrHeld > 0 && (
                        <div
                          className="bg-emerald-600 h-full"
                          style={{ width: `${Math.max(2, scrPct)}%` }}
                          title={`SCR: ${item.scrHeld}`}
                        />
                      )}
                      {item.fieldHeld > 0 && (
                        <div
                          className="bg-blue-600 h-full"
                          style={{ width: `${Math.max(2, fieldPct)}%` }}
                          title={`Field: ${item.fieldHeld}`}
                        />
                      )}
                      {item.soldCount > 0 && (
                        <div
                          className="bg-slate-800 h-full"
                          style={{ width: `${Math.max(2, soldPct)}%` }}
                          title={`Sold: ${item.soldCount}`}
                        />
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Field Conversion & Stock-to-Sales Ratio */}
        <section
          aria-labelledby="conversion-heading"
          className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-slate-700 shrink-0" />
              <h2 id="conversion-heading" className="text-sm font-bold text-slate-900">
                Field Conversion &amp; Stock-to-Sales
              </h2>
            </div>
            <span className="text-xs text-slate-500">Top 12 by unsold field units</span>
          </div>

          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4">{isNetworkWide ? 'Branch' : 'Custodian'}</th>
                  <th className="py-3 px-4 text-right">Unsold SHS</th>
                  <th className="py-3 px-4 text-right">Accessories</th>
                  <th className="py-3 px-4 text-right">Sales</th>
                  <th className="py-3 px-4 text-right">Conversion</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {showSkeleton ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={5} className="p-3">
                        <div className="h-8 bg-slate-100 rounded-lg animate-pulse" />
                      </td>
                    </tr>
                  ))
                ) : (data?.dsaConversionChart || []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-slate-600">
                      No field conversion records available for this selection.
                    </td>
                  </tr>
                ) : (
                  (data?.dsaConversionChart || []).map((row) => (
                    <tr
                      key={row.name}
                      onClick={isNetworkWide ? () => handleBranchSelect(row.branch) : undefined}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isNetworkWide ? 'cursor-pointer' : ''
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{row.name}</div>
                        {row.role !== 'BRANCH' && (
                          <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700">
                            {row.role}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-semibold text-amber-800 tabular-nums">
                        {row.unsoldUnits.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right text-slate-600 tabular-nums">
                        {row.accessoriesHeld.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right font-semibold text-emerald-700 tabular-nums">
                        {row.verifiedSales.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums">
                        <div className="inline-flex items-center gap-2">
                          <div className="w-14 h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                row.conversionRate >= 50
                                  ? 'bg-emerald-600'
                                  : row.conversionRate >= 20
                                    ? 'bg-amber-500'
                                    : 'bg-red-500'
                              }`}
                              style={{ width: `${row.conversionRate}%` }}
                            />
                          </div>
                          <span className="font-semibold text-slate-900 w-9 text-right">
                            {row.conversionRate}%
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
        </>
      )}
    </div>
  );
}

export default function ShsAnalyticsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-5 pb-12 animate-pulse">
          <div className="h-12 w-72 bg-slate-200/70 rounded-xl" />
          <div className="h-10 w-64 bg-slate-200/70 rounded-xl" />
          <div className="h-32 bg-white border border-slate-200 rounded-2xl" />
        </div>
      }
    >
      <ShsAnalyticsPageInner />
    </Suspense>
  );
}
