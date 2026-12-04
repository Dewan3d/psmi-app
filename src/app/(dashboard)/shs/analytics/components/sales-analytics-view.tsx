'use client';

// ============================================================
// PSMI System — SHS Sales Performance Analytics Tab
// ============================================================
// Multi-horizon branch sales analytics (Daily / Weekly / Monthly /
// Quarterly / Yearly / Custom) with interactive trend chart,
// branch & DSA leaderboards, bundle & payment-status breakdown,
// and inline-expandable Sale-by-Sale Detail Ledger + Excel Export.
// ============================================================

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Search,
  X,
  Download,
  AlertTriangle,
  Calendar,
  ExternalLink,
  TrendingUp,
  TrendingDown,
  Users,
  Package,
  Receipt,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import {
  getSalesAnalyticsOverviewAction,
  getSalesAnalyticsOrdersPageAction,
  exportSalesAnalyticsExcelAction,
  type SalesAnalyticsOverview,
  type SalesAnalyticsOrderRow,
  type SalesGranularity,
  type SalesStatusFilter,
  type SalesTrendPoint,
} from '@/actions/shs/sales-analytics';

const GRANULARITY_OPTIONS: Array<{ id: SalesGranularity; label: string }> = [
  { id: 'DAILY', label: 'Daily' },
  { id: 'WEEKLY', label: 'Weekly' },
  { id: 'MONTHLY', label: 'Monthly' },
  { id: 'QUARTERLY', label: 'Quarterly' },
  { id: 'YEARLY', label: 'Yearly' },
  { id: 'CUSTOM', label: 'Custom' },
];

const STATUS_PILLS: Array<{ id: SalesStatusFilter; label: string }> = [
  { id: 'PAID', label: 'Verified Paid' },
  { id: 'ALL', label: 'All Orders' },
  { id: 'FULLY_PAID', label: 'Fully Paid' },
  { id: 'NORMAL', label: 'Normal' },
  { id: 'OVERDUE', label: 'Overdue' },
  { id: 'RECOVERED', label: 'Recovered' },
  { id: 'PENDING', label: 'Pending Down Payment' },
];

function formatNaira(amount: number): string {
  const n = Math.round(Number(amount || 0));
  return `₦${n.toLocaleString('en-NG')}`;
}

function formatNairaCompact(amount: number): string {
  const n = Math.round(Number(amount || 0));
  if (n >= 1_000_000_000) return `₦${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `₦${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `₦${(n / 1_000).toFixed(0)}K`;
  return `₦${n.toLocaleString('en-NG')}`;
}

function formatDateTimeDisplay(iso: string): { date: string; time: string } {
  if (!iso) return { date: '—', time: '' };
  const datePart = iso.slice(0, 10);
  const timePart = iso.slice(11, 16);
  const m = datePart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const date = m ? `${m[3]}/${m[2]}/${m[1]}` : datePart;
  return { date, time: timePart && /^\d{2}:\d{2}$/.test(timePart) ? timePart : '' };
}

function shiftAnchor(anchor: string, granularity: SalesGranularity, dir: -1 | 1): string {
  const [y, m, d] = anchor.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  if (granularity === 'DAILY') {
    dt.setUTCDate(dt.getUTCDate() + dir);
  } else if (granularity === 'WEEKLY') {
    dt.setUTCDate(dt.getUTCDate() + dir * 7);
  } else if (granularity === 'MONTHLY') {
    dt.setUTCDate(1);
    dt.setUTCMonth(dt.getUTCMonth() + dir);
  } else if (granularity === 'QUARTERLY') {
    dt.setUTCDate(1);
    dt.setUTCMonth(dt.getUTCMonth() + dir * 3);
  } else if (granularity === 'YEARLY') {
    dt.setUTCFullYear(dt.getUTCFullYear() + dir);
  }
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getOrderStatusBadgeClasses(status: string, isPaid: boolean): string {
  const s = status.toLowerCase();
  if (!isPaid || s.includes('pending')) return 'bg-amber-100 text-amber-800';
  if (s.includes('fully paid')) return 'bg-emerald-100 text-emerald-800';
  if (s.includes('recover')) return 'bg-violet-100 text-violet-800';
  if (s.includes('overdue') && !s.includes('previously')) return 'bg-red-100 text-red-800';
  return 'bg-blue-100 text-blue-800';
}

function DeltaPill({ pct, vsLabel }: { pct: number | null; vsLabel: string }) {
  if (pct === null) {
    return <span className="text-xs text-slate-500">vs {vsLabel}: no prior baseline</span>;
  }
  const positive = pct >= 0;
  return (
    <span className="inline-flex items-center gap-1 text-xs tabular-nums">
      <span
        className={`inline-flex items-center gap-0.5 font-semibold ${
          positive ? 'text-emerald-700' : 'text-red-700'
        }`}
      >
        {positive ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
        {positive ? '+' : ''}
        {pct}%
      </span>
      <span className="text-slate-500">vs {vsLabel}</span>
    </span>
  );
}

export interface SalesAnalyticsViewProps {
  selectedBranch: string;
  onSelectBranch: (branch: string) => void;
  onBranchesLoaded?: (branches: string[]) => void;
  granularity: SalesGranularity;
  onChangeGranularity: (g: SalesGranularity) => void;
  anchorDate: string;
  onChangeAnchorDate: (anchor: string) => void;
  refreshSignal: number;
}

export default function SalesAnalyticsView({
  selectedBranch,
  onSelectBranch,
  onBranchesLoaded,
  granularity,
  onChangeGranularity,
  anchorDate,
  onChangeAnchorDate,
  refreshSignal,
}: SalesAnalyticsViewProps) {
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [appliedCustom, setAppliedCustom] = useState<{ from: string; to: string }>({
    from: '',
    to: '',
  });

  const [overview, setOverview] = useState<SalesAnalyticsOverview | null>(null);
  const [isLoadingOverview, setIsLoadingOverview] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [chartMetric, setChartMetric] = useState<'units' | 'amount'>('units');
  const [hoveredBarKey, setHoveredBarKey] = useState<string | null>(null);
  const [showAllBranches, setShowAllBranches] = useState(false);

  // Sale-by-Sale Ledger state
  const [statusFilter, setStatusFilter] = useState<SalesStatusFilter>('PAID');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ordersData, setOrdersData] = useState<{
    rows: SalesAnalyticsOrderRow[];
    total: number;
    page: number;
    pageSize: number;
  }>({ rows: [], total: 0, page: 1, pageSize: 50 });
  const [isLoadingOrders, setIsLoadingOrders] = useState(true);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [expandedOrderNo, setExpandedOrderNo] = useState<string | null>(null);

  // Optional narrow slice when clicking a bar inside CUSTOM mode
  const [sliceOverride, setSliceOverride] = useState<{
    startDate: string;
    endDate: string;
    label: string;
  } | null>(null);

  const [isExporting, setIsExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const isNetworkWide = selectedBranch === 'ALL';

  // Debounce search input cleanly
  useEffect(() => {
    const t = setTimeout(() => {
      setAppliedSearch(searchInput.trim());
      setLedgerPage(1);
    }, 280);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Load overview whenever branch, granularity, anchor, custom range, or refresh signal changes
  const fetchOverview = useCallback(
    async (forceFresh = false) => {
      setIsLoadingOverview(true);
      setOverviewError(null);
      try {
        const res = await getSalesAnalyticsOverviewAction({
          branch: selectedBranch,
          granularity,
          anchorDate: anchorDate || undefined,
          customFrom: granularity === 'CUSTOM' ? appliedCustom.from || undefined : undefined,
          customTo: granularity === 'CUSTOM' ? appliedCustom.to || undefined : undefined,
          forceFresh,
        });
        if (!res.ok) {
          setOverviewError(res.error || 'Unable to load sales analytics.');
          return;
        }
        setOverview(res);
        setSliceOverride(null);
        setLedgerPage(1);
        setExpandedOrderNo(null);

        if (res.branches.length > 0 && onBranchesLoaded) {
          onBranchesLoaded(res.branches);
        }
        if (!anchorDate && res.latestDate) {
          onChangeAnchorDate(res.latestDate);
        }
        if (!customFrom && res.startDate) {
          setCustomFrom(res.startDate);
          setCustomTo(res.endDate);
        }
      } catch (err: any) {
        setOverviewError(err?.message || 'Unable to load sales analytics.');
      } finally {
        setIsLoadingOverview(false);
      }
    },
    [
      selectedBranch,
      granularity,
      anchorDate,
      appliedCustom.from,
      appliedCustom.to,
      onBranchesLoaded,
      onChangeAnchorDate,
      customFrom,
    ]
  );

  useEffect(() => {
    fetchOverview(refreshSignal > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBranch, granularity, anchorDate, appliedCustom.from, appliedCustom.to, refreshSignal]);

  const effectiveLedgerStart = sliceOverride?.startDate || overview?.startDate || '';
  const effectiveLedgerEnd = sliceOverride?.endDate || overview?.endDate || '';

  // Load server-paginated Sale-by-Sale Ledger
  const fetchOrdersPage = useCallback(async () => {
    if (!effectiveLedgerStart || !effectiveLedgerEnd) return;
    setIsLoadingOrders(true);
    setOrdersError(null);
    try {
      const res = await getSalesAnalyticsOrdersPageAction({
        branch: selectedBranch,
        startDate: effectiveLedgerStart,
        endDate: effectiveLedgerEnd,
        statusFilter,
        search: appliedSearch,
        page: ledgerPage,
        pageSize: 50,
      });
      if (!res.ok) {
        setOrdersError(res.error || 'Unable to load sale details.');
        return;
      }
      setOrdersData({
        rows: res.rows,
        total: res.total,
        page: res.page,
        pageSize: res.pageSize,
      });
    } catch (err: any) {
      setOrdersError(err?.message || 'Unable to load sale details.');
    } finally {
      setIsLoadingOrders(false);
    }
  }, [selectedBranch, effectiveLedgerStart, effectiveLedgerEnd, statusFilter, appliedSearch, ledgerPage]);

  useEffect(() => {
    fetchOrdersPage();
  }, [fetchOrdersPage]);

  const handleGranularityClick = (g: SalesGranularity) => {
    if (g === granularity) return;
    if (g === 'CUSTOM' && overview) {
      const from = customFrom || overview.startDate;
      const to = customTo || overview.endDate;
      setCustomFrom(from);
      setCustomTo(to);
      setAppliedCustom({ from, to });
    }
    onChangeGranularity(g);
  };

  const handleStepPeriod = (dir: -1 | 1) => {
    const base = anchorDate || overview?.latestDate || new Date().toISOString().slice(0, 10);
    const next = shiftAnchor(base, granularity, dir);
    onChangeAnchorDate(next);
  };

  const handleBarClick = (pt: SalesTrendPoint) => {
    if (granularity === 'CUSTOM') {
      if (sliceOverride?.startDate === pt.startDate && sliceOverride?.endDate === pt.endDate) {
        setSliceOverride(null);
      } else {
        setSliceOverride({ startDate: pt.startDate, endDate: pt.endDate, label: pt.label });
      }
      setLedgerPage(1);
      return;
    }
    // Jump active period to clicked bar
    onChangeAnchorDate(pt.startDate);
  };

  const handleExportExcel = async () => {
    if (!effectiveLedgerStart || !effectiveLedgerEnd || isExporting) return;
    setIsExporting(true);
    setExportMessage(null);
    try {
      const res = await exportSalesAnalyticsExcelAction({
        branch: selectedBranch,
        startDate: effectiveLedgerStart,
        endDate: effectiveLedgerEnd,
        statusFilter,
        search: appliedSearch,
      });
      if (!res.ok || !res.base64 || !res.filename) {
        setExportMessage({ type: 'error', text: res.error || 'Failed to generate Excel export.' });
        return;
      }
      const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
      const blob = new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportMessage({
        type: 'success',
        text: `Exported ${(res.count ?? 0).toLocaleString()} sale record(s) to ${res.filename}`,
      });
    } catch (err: any) {
      setExportMessage({ type: 'error', text: err?.message || 'Excel export failed.' });
    } finally {
      setIsExporting(false);
    }
  };

  const trendSeries = overview?.trendSeries || [];
  const maxTrendVal = useMemo(() => {
    const vals = trendSeries.map((t) => (chartMetric === 'units' ? t.paidUnits : t.paidAmount));
    return Math.max(1, ...vals);
  }, [trendSeries, chartMetric]);

  const activeHoveredPoint = useMemo(() => {
    if (hoveredBarKey) {
      return trendSeries.find((t) => t.key === hoveredBarKey) || null;
    }
    return trendSeries.find((t) => t.isSelected) || trendSeries[trendSeries.length - 1] || null;
  }, [hoveredBarKey, trendSeries]);

  const leaderboardRows = useMemo(() => {
    const list = overview?.branchLeaderboard || [];
    return showAllBranches ? list : list.slice(0, 10);
  }, [overview, showAllBranches]);

  const maxBranchUnits = useMemo(
    () => Math.max(1, ...(overview?.branchLeaderboard.map((b) => b.paidUnits) || [1])),
    [overview]
  );

  const maxDsaUnits = useMemo(
    () => Math.max(1, ...(overview?.topDsas.map((d) => d.units) || [1])),
    [overview]
  );

  const maxBundleUnits = useMemo(
    () => Math.max(1, ...(overview?.topBundles.map((b) => b.units) || [1])),
    [overview]
  );

  const totalStatusAll = useMemo(() => {
    const sb = overview?.statusBreakdown;
    if (!sb) return 0;
    return sb.fullyPaid + sb.normal + sb.overdue + sb.recovered + sb.pending;
  }, [overview]);

  const totalLedgerPages = Math.max(1, Math.ceil(ordersData.total / ordersData.pageSize));
  const showSkeleton = isLoadingOverview && !overview;
  const isAtLatestDate = Boolean(overview?.latestDate && overview.endDate >= overview.latestDate);

  return (
    <div className="space-y-5">
      {/* ── Period Control Strip ───────────────────────────────── */}
      <section
        aria-label="Sales period controls"
        className="bg-white border border-slate-200 rounded-2xl shadow-sm p-3.5 sm:p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3"
      >
        {/* Granularity Segmented Pills */}
        <div
          role="group"
          aria-label="Time granularity"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 self-start"
        >
          {GRANULARITY_OPTIONS.map((opt) => {
            const active = granularity === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleGranularityClick(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                  active
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Contextual Period Navigator + Export */}
        <div className="flex flex-wrap items-center gap-2">
          {granularity === 'CUSTOM' ? (
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <span className="font-medium">From</span>
                <input
                  type="date"
                  value={customFrom}
                  max={customTo || overview?.latestDate || undefined}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <span className="font-medium">To</span>
                <input
                  type="date"
                  value={customTo}
                  min={customFrom || undefined}
                  max={overview?.latestDate || undefined}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </label>
              <button
                type="button"
                disabled={!customFrom || !customTo}
                onClick={() => setAppliedCustom({ from: customFrom, to: customTo })}
                className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40"
              >
                Apply Range
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleStepPeriod(-1)}
                disabled={isLoadingOverview}
                aria-label="Previous period"
                className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-45"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Prev</span>
              </button>

              {granularity === 'DAILY' ? (
                <label className="relative inline-flex items-center">
                  <Calendar className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 pointer-events-none" />
                  <input
                    type="date"
                    aria-label="Select date"
                    value={anchorDate || overview?.latestDate || ''}
                    min={overview?.earliestDate || undefined}
                    max={overview?.latestDate || undefined}
                    onChange={(e) => {
                      if (e.target.value) onChangeAnchorDate(e.target.value);
                    }}
                    className="h-9 pl-8 pr-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </label>
              ) : granularity === 'MONTHLY' ? (
                <label className="relative inline-flex items-center">
                  <Calendar className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 pointer-events-none" />
                  <input
                    type="month"
                    aria-label="Select month"
                    value={(anchorDate || overview?.latestDate || '').slice(0, 7)}
                    min={(overview?.earliestDate || '').slice(0, 7) || undefined}
                    max={(overview?.latestDate || '').slice(0, 7) || undefined}
                    onChange={(e) => {
                      if (e.target.value) onChangeAnchorDate(`${e.target.value}-01`);
                    }}
                    className="h-9 pl-8 pr-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </label>
              ) : (
                <div className="h-9 px-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5 tabular-nums">
                  <Calendar className="w-3.5 h-3.5 text-slate-500" />
                  <span>{overview?.periodLabel || 'Loading...'}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => handleStepPeriod(1)}
                disabled={isLoadingOverview || isAtLatestDate}
                aria-label="Next period"
                className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40"
              >
                <span className="hidden sm:inline">Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>

              {!isAtLatestDate && overview?.latestDate && (
                <button
                  type="button"
                  onClick={() => onChangeAnchorDate(overview.latestDate)}
                  className="h-9 px-2.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Latest
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={handleExportExcel}
            disabled={isExporting || !effectiveLedgerStart || ordersData.total === 0}
            className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isExporting ? 'Exporting...' : 'Export Excel'}</span>
          </button>
        </div>
      </section>

      {/* ── Feedback / Error Banners ──────────────────────────── */}
      {overviewError && (
        <div
          role="alert"
          className="px-4 py-3 rounded-xl border border-red-200 bg-red-50 text-red-900 text-xs font-medium flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{overviewError}</span>
          </div>
          <button
            type="button"
            onClick={() => fetchOverview(true)}
            className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-800 font-semibold hover:bg-red-100 cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {exportMessage && (
        <div
          role="status"
          className={`px-4 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            exportMessage.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {exportMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{exportMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setExportMessage(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded-md hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ── Unified 4-Column Sales KPI Strip ──────────────────── */}
      <section
        aria-label="Sales key metrics"
        className={`bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden transition-opacity ${
          isLoadingOverview && overview ? 'opacity-65' : 'opacity-100'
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
              <span className="text-xs font-medium text-slate-600 block">
                Verified Paid Sales ({overview?.periodLabel || '—'})
              </span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {(overview?.kpis.paidUnits ?? 0).toLocaleString()}{' '}
                <span className="text-xs font-medium text-slate-500">orders</span>
              </span>
              <div className="mt-1.5">
                <DeltaPill
                  pct={overview?.kpis.unitsDeltaPct ?? null}
                  vsLabel={overview?.prevPeriodLabel || 'prev'}
                />
              </div>
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">Amount Collected</span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {formatNaira(overview?.kpis.paidAmount ?? 0)}
              </span>
              <span className="text-xs text-slate-500 mt-1.5 block tabular-nums">
                Avg {formatNaira(overview?.kpis.avgAmountPerOrder ?? 0)} / paid order
              </span>
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">Daily Sales Pace</span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {(overview?.kpis.dailyPace ?? 0).toLocaleString()}{' '}
                <span className="text-xs font-medium text-slate-500">/ day</span>
              </span>
              <span className="text-xs text-slate-500 mt-1.5 block tabular-nums">
                {(overview?.kpis.pendingUnits ?? 0).toLocaleString()} pending down payment in period
              </span>
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">
                {isNetworkWide ? 'Top Performing Branch' : 'Top DSA Agent'}
              </span>
              {overview?.kpis.topPerformer ? (
                <>
                  <span
                    className="text-xl sm:text-2xl font-bold text-slate-900 mt-1 block truncate"
                    title={overview.kpis.topPerformer.name}
                  >
                    {overview.kpis.topPerformer.name}
                  </span>
                  <span className="text-xs text-slate-600 mt-1.5 block tabular-nums">
                    <strong className="text-slate-900">
                      {overview.kpis.topPerformer.units.toLocaleString()}
                    </strong>{' '}
                    orders ({overview.kpis.topPerformer.sharePct}%) ·{' '}
                    {formatNairaCompact(overview.kpis.topPerformer.amount)}
                  </span>
                </>
              ) : (
                <>
                  <span className="text-2xl font-bold text-slate-400 mt-1 block">—</span>
                  <span className="text-xs text-slate-500 mt-1.5 block">
                    No paid sales recorded in period
                  </span>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ── Primary Analytical Grid: Trend Chart (7) + Leaderboard (5) ── */}
      <div
        className={`grid grid-cols-1 lg:grid-cols-12 gap-5 transition-opacity ${
          isLoadingOverview && overview ? 'opacity-65' : 'opacity-100'
        }`}
      >
        {/* Left: Sales Volume Trend Chart */}
        <section
          aria-labelledby="sales-trend-heading"
          className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="sales-trend-heading" className="text-sm font-bold text-slate-900">
                Sales Volume Trend
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Click any bar to inspect that period&apos;s branches and individual sales.
              </p>
            </div>
            <div
              role="group"
              aria-label="Chart metric"
              className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 text-xs"
            >
              <button
                type="button"
                onClick={() => setChartMetric('units')}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                  chartMetric === 'units'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Units
              </button>
              <button
                type="button"
                onClick={() => setChartMetric('amount')}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                  chartMetric === 'amount'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ₦ Collected
              </button>
            </div>
          </div>

          <div className="p-5 sm:p-6 flex-1 flex flex-col justify-between gap-4">
            {/* Stable inline readout bar (never clipped by overflow!) */}
            {activeHoveredPoint && !showSkeleton && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs">
                <span className="font-semibold text-slate-900">{activeHoveredPoint.label}</span>
                <div className="flex flex-wrap items-center gap-3 tabular-nums">
                  <span className="text-slate-700">
                    <strong className="text-slate-900">
                      {activeHoveredPoint.paidUnits.toLocaleString()}
                    </strong>{' '}
                    paid orders
                  </span>
                  <span className="text-slate-300">·</span>
                  <span className="font-semibold text-indigo-700">
                    {formatNaira(activeHoveredPoint.paidAmount)}
                  </span>
                  {activeHoveredPoint.pendingUnits > 0 && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="text-amber-700">
                        {activeHoveredPoint.pendingUnits} pending
                      </span>
                    </>
                  )}
                </div>
              </div>
            )}

            {showSkeleton ? (
              <div className="h-56 flex items-end gap-2 pt-4 animate-pulse">
                {Array.from({ length: 12 }).map((_, i) => (
                  <div
                    key={i}
                    className="flex-1 bg-slate-100 rounded-t-md"
                    style={{ height: `${25 + ((i * 19) % 70)}%` }}
                  />
                ))}
              </div>
            ) : trendSeries.length === 0 ? (
              <p className="py-16 text-center text-xs text-slate-600">
                No trend data available for this selection.
              </p>
            ) : (
              <div className="overflow-x-auto pb-1">
                <div
                  className="flex items-end gap-1.5 sm:gap-2 h-56 pt-6"
                  style={{ minWidth: trendSeries.length > 14 ? `${trendSeries.length * 36}px` : undefined }}
                >
                  {trendSeries.map((pt) => {
                    const val = chartMetric === 'units' ? pt.paidUnits : pt.paidAmount;
                    const heightPct = val > 0 ? Math.max(4, Math.round((val / maxTrendVal) * 100)) : 0;
                    const isFocused =
                      sliceOverride
                        ? sliceOverride.startDate === pt.startDate && sliceOverride.endDate === pt.endDate
                        : pt.isSelected;
                    const isHovered = hoveredBarKey === pt.key;

                    return (
                      <button
                        key={pt.key}
                        type="button"
                        onClick={() => handleBarClick(pt)}
                        onMouseEnter={() => setHoveredBarKey(pt.key)}
                        onMouseLeave={() => setHoveredBarKey(null)}
                        onFocus={() => setHoveredBarKey(pt.key)}
                        onBlur={() => setHoveredBarKey(null)}
                        aria-label={`${pt.label}: ${pt.paidUnits} paid orders, ${formatNaira(pt.paidAmount)}`}
                        className="group flex-1 min-w-[26px] h-full flex flex-col items-center justify-end gap-1.5 cursor-pointer focus-visible:outline-none"
                      >
                        <span
                          className={`text-[10px] font-semibold tabular-nums transition-opacity ${
                            isFocused || isHovered
                              ? 'text-slate-900 opacity-100'
                              : 'text-slate-500 opacity-80 group-hover:opacity-100'
                          }`}
                        >
                          {val === 0
                            ? '0'
                            : chartMetric === 'units'
                              ? val.toLocaleString()
                              : formatNairaCompact(val)}
                        </span>
                        <div className="w-full flex-1 bg-slate-100/80 rounded-t-md flex items-end overflow-hidden group-focus-visible:ring-2 group-focus-visible:ring-indigo-500">
                          <div
                            className={`w-full rounded-t-md transition-all duration-200 ${
                              isFocused
                                ? 'bg-indigo-600'
                                : isHovered
                                  ? 'bg-slate-700'
                                  : 'bg-slate-900/75'
                            }`}
                            style={{ height: `${heightPct}%` }}
                          />
                        </div>
                        <span
                          className={`text-[10px] tabular-nums truncate max-w-full ${
                            isFocused ? 'font-bold text-indigo-700' : 'text-slate-500'
                          }`}
                        >
                          {pt.shortLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Right: Branch Sales Leaderboard (Network) OR Top DSAs (Single Branch) */}
        <section
          aria-labelledby="leaderboard-heading"
          className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h2 id="leaderboard-heading" className="text-sm font-bold text-slate-900">
                {isNetworkWide ? 'Branch Sales Leaderboard' : `${selectedBranch} Top DSAs`}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isNetworkWide
                  ? 'Click any branch to filter the trend and sale ledger.'
                  : `Top performing agents in ${overview?.periodLabel || 'period'}.`}
              </p>
            </div>
            <span className="text-xs font-semibold text-slate-500 tabular-nums shrink-0">
              {isNetworkWide
                ? `${overview?.branchLeaderboard.length ?? 0} branches`
                : `${overview?.topDsas.length ?? 0} agents`}
            </span>
          </div>

          <div className="p-5 sm:p-6 flex-1 flex flex-col justify-between gap-3">
            {showSkeleton ? (
              <div className="space-y-3 animate-pulse">
                {Array.from({ length: 7 }).map((_, i) => (
                  <div key={i} className="space-y-1.5">
                    <div className="flex justify-between">
                      <div className="h-3.5 w-24 bg-slate-100 rounded" />
                      <div className="h-3.5 w-28 bg-slate-100 rounded" />
                    </div>
                    <div className="h-2 w-full bg-slate-100 rounded-full" />
                  </div>
                ))}
              </div>
            ) : isNetworkWide ? (
              leaderboardRows.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-600">
                  No verified branch sales recorded in {overview?.periodLabel || 'this period'}.
                </p>
              ) : (
                <>
                  <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
                    {leaderboardRows.map((row, idx) => {
                      const pct = Math.max(3, Math.round((row.paidUnits / maxBranchUnits) * 100));
                      return (
                        <button
                          key={row.branch}
                          type="button"
                          onClick={() => onSelectBranch(row.branch)}
                          className="w-full text-left p-2 -mx-2 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer space-y-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="inline-flex items-center gap-2 min-w-0">
                              <span className="w-5 text-[11px] font-semibold text-slate-400 tabular-nums shrink-0">
                                {idx + 1}
                              </span>
                              <span className="font-semibold text-slate-900 truncate">
                                {row.branch}
                              </span>
                            </span>
                            <span className="inline-flex items-center gap-2 tabular-nums shrink-0">
                              <strong className="text-slate-900">
                                {row.paidUnits.toLocaleString()}
                              </strong>
                              <span className="text-slate-500">
                                {formatNairaCompact(row.paidAmount)}
                              </span>
                              {row.deltaPct !== null && (
                                <span
                                  className={`text-[11px] font-semibold ${
                                    row.deltaPct >= 0 ? 'text-emerald-700' : 'text-red-700'
                                  }`}
                                >
                                  {row.deltaPct >= 0 ? '+' : ''}
                                  {row.deltaPct}%
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-slate-900 rounded-full"
                              style={{ width: `${row.paidUnits > 0 ? pct : 0}%` }}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {(overview?.branchLeaderboard.length ?? 0) > 10 && (
                    <button
                      type="button"
                      onClick={() => setShowAllBranches((prev) => !prev)}
                      className="w-full py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
                    >
                      {showAllBranches
                        ? 'Show Top 10 Branches'
                        : `Show All ${overview?.branchLeaderboard.length} Branches`}
                    </button>
                  )}
                </>
              )
            ) : (overview?.topDsas || []).length === 0 ? (
              <p className="py-12 text-center text-xs text-slate-600">
                No agent sales recorded for {selectedBranch} in {overview?.periodLabel || 'this period'}.
              </p>
            ) : (
              <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
                {(overview?.topDsas || []).map((dsa, idx) => {
                  const pct = Math.max(4, Math.round((dsa.units / maxDsaUnits) * 100));
                  return (
                    <div key={`${dsa.name}-${idx}`} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <span className="w-5 text-[11px] font-semibold text-slate-400 tabular-nums shrink-0">
                            {idx + 1}
                          </span>
                          <span className="font-semibold text-slate-900 truncate">{dsa.name}</span>
                        </span>
                        <span className="tabular-nums text-slate-600 shrink-0">
                          <strong className="text-slate-900">{dsa.units.toLocaleString()}</strong>{' '}
                          ({dsa.sharePct}%) · {formatNairaCompact(dsa.amount)}
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-indigo-600 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* ── Secondary Row: Top Bundles Sold (6) + Payment Status Mix (6) ── */}
      <div
        className={`grid grid-cols-1 lg:grid-cols-2 gap-5 transition-opacity ${
          isLoadingOverview && overview ? 'opacity-65' : 'opacity-100'
        }`}
      >
        {/* Top Product Bundles */}
        <section
          aria-labelledby="top-bundles-heading"
          className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden"
        >
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Package className="w-4 h-4 text-slate-700 shrink-0" />
              <h2 id="top-bundles-heading" className="text-sm font-bold text-slate-900">
                Top Product Bundles Sold
              </h2>
            </div>
            <span className="text-xs text-slate-500">{overview?.periodLabel || '—'}</span>
          </div>

          <div className="p-5 sm:p-6 space-y-3">
            {showSkeleton ? (
              <div className="space-y-3 animate-pulse">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-8 bg-slate-100 rounded-lg" />
                ))}
              </div>
            ) : (overview?.topBundles || []).length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-600">
                No verified bundles sold in this period.
              </p>
            ) : (
              (overview?.topBundles || []).slice(0, 7).map((b) => {
                const pct = Math.max(4, Math.round((b.units / maxBundleUnits) * 100));
                return (
                  <button
                    key={b.productName}
                    type="button"
                    onClick={() => {
                      setSearchInput(b.productName);
                      setAppliedSearch(b.productName);
                      setLedgerPage(1);
                    }}
                    className="w-full text-left space-y-1 p-1.5 -mx-1.5 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
                    title="Filter Sale Ledger to this bundle"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 truncate">{b.productName}</span>
                      <span className="tabular-nums text-slate-600 shrink-0">
                        <strong className="text-slate-900">{b.units.toLocaleString()}</strong> ({b.sharePct}
                        %) · {formatNairaCompact(b.amount)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-indigo-600 rounded-full" style={{ width: `${pct}%` }} />
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Order Payment Status Breakdown */}
        <section
          aria-labelledby="status-mix-heading"
          className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden"
        >
          <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-slate-700 shrink-0" />
              <h2 id="status-mix-heading" className="text-sm font-bold text-slate-900">
                Order Payment Status Mix
              </h2>
            </div>
            <span className="text-xs text-slate-500">Click any status to filter ledger</span>
          </div>

          <div className="p-5 sm:p-6 space-y-4">
            {showSkeleton ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-3 w-full bg-slate-100 rounded-full" />
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="h-7 bg-slate-100 rounded-lg" />
                ))}
              </div>
            ) : totalStatusAll === 0 ? (
              <p className="py-8 text-center text-xs text-slate-600">
                No orders recorded in {overview?.periodLabel || 'this period'}.
              </p>
            ) : (
              <>
                {/* Stacked bar */}
                <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden flex">
                  {[
                    { val: overview!.statusBreakdown.normal, cls: 'bg-blue-600', label: 'Normal' },
                    {
                      val: overview!.statusBreakdown.fullyPaid,
                      cls: 'bg-emerald-600',
                      label: 'Fully Paid',
                    },
                    { val: overview!.statusBreakdown.overdue, cls: 'bg-red-500', label: 'Overdue' },
                    {
                      val: overview!.statusBreakdown.recovered,
                      cls: 'bg-violet-600',
                      label: 'Recovered',
                    },
                    {
                      val: overview!.statusBreakdown.pending,
                      cls: 'bg-amber-400',
                      label: 'Pending Down Payment',
                    },
                  ].map((seg) =>
                    seg.val > 0 ? (
                      <div
                        key={seg.label}
                        className={`h-full ${seg.cls}`}
                        style={{ width: `${Math.max(1.5, (seg.val / totalStatusAll) * 100)}%` }}
                        title={`${seg.label}: ${seg.val.toLocaleString()}`}
                      />
                    ) : null
                  )}
                </div>

                {/* Clickable status rows */}
                <div className="divide-y divide-slate-100">
                  {[
                    {
                      id: 'NORMAL' as SalesStatusFilter,
                      label: 'Normal (Active PayGo)',
                      dot: 'bg-blue-600',
                      count: overview!.statusBreakdown.normal,
                    },
                    {
                      id: 'FULLY_PAID' as SalesStatusFilter,
                      label: 'Fully Paid',
                      dot: 'bg-emerald-600',
                      count: overview!.statusBreakdown.fullyPaid,
                    },
                    {
                      id: 'OVERDUE' as SalesStatusFilter,
                      label: 'Overdue',
                      dot: 'bg-red-500',
                      count: overview!.statusBreakdown.overdue,
                    },
                    {
                      id: 'RECOVERED' as SalesStatusFilter,
                      label: 'Recovered',
                      dot: 'bg-violet-600',
                      count: overview!.statusBreakdown.recovered,
                    },
                    {
                      id: 'PENDING' as SalesStatusFilter,
                      label: 'Pending Down Payment (excluded from paid KPIs)',
                      dot: 'bg-amber-400',
                      count: overview!.statusBreakdown.pending,
                    },
                  ].map((row) => {
                    const share =
                      totalStatusAll > 0 ? Math.round((row.count / totalStatusAll) * 1000) / 10 : 0;
                    const isSelected = statusFilter === row.id;
                    return (
                      <button
                        key={row.id}
                        type="button"
                        onClick={() => {
                          setStatusFilter(isSelected ? 'PAID' : row.id);
                          setLedgerPage(1);
                        }}
                        className={`w-full py-2.5 px-2 -mx-2 rounded-lg flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                          isSelected ? 'bg-indigo-50/80' : 'hover:bg-slate-50'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 text-slate-800 font-medium text-left">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${row.dot}`} />
                          <span>{row.label}</span>
                        </span>
                        <span className="tabular-nums text-slate-600 shrink-0">
                          <strong className="text-slate-900">{row.count.toLocaleString()}</strong> (
                          {share}%)
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </section>
      </div>

      {/* ── Sale-by-Sale Detail Ledger (Full Width, Inline Progressive Expand) ── */}
      <section
        aria-labelledby="sale-ledger-heading"
        className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden"
      >
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <Receipt className="w-4 h-4 text-slate-700 shrink-0" />
              <h2 id="sale-ledger-heading" className="text-sm font-bold text-slate-900">
                Sale-by-Sale Ledger
              </h2>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                ({ordersData.total.toLocaleString()} matching{' '}
                {ordersData.total === 1 ? 'order' : 'orders'})
              </span>
              {sliceOverride && (
                <button
                  type="button"
                  onClick={() => {
                    setSliceOverride(null);
                    setLedgerPage(1);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                >
                  <span>Slice: {sliceOverride.label}</span>
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="relative w-full sm:w-72">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search order #, customer, DSA, SN, bundle..."
                className="w-full h-9 pl-8 pr-8 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setAppliedSearch('');
                    setLedgerPage(1);
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* 1-Tap Status Filter Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_PILLS.map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => {
                    setStatusFilter(pill.id);
                    setLedgerPage(1);
                  }}
                  className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        </div>

        {ordersError && (
          <div role="alert" className="px-6 py-3 bg-red-50 border-b border-red-200 text-xs text-red-900">
            {ordersError}
          </div>
        )}

        {/* Ledger Body */}
        {isLoadingOrders && ordersData.rows.length === 0 ? (
          <div className="divide-y divide-slate-100">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="px-6 py-4 flex items-center justify-between gap-4 animate-pulse">
                <div className="space-y-1.5">
                  <div className="h-3.5 w-40 bg-slate-100 rounded" />
                  <div className="h-3 w-64 bg-slate-100 rounded" />
                </div>
                <div className="h-5 w-20 bg-slate-100 rounded-full" />
              </div>
            ))}
          </div>
        ) : ordersData.rows.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-900">
              No sales match the current filter
            </p>
            <p className="text-xs text-slate-600 max-w-md mx-auto">
              {statusFilter === 'PAID' && (overview?.kpis.pendingUnits ?? 0) > 0
                ? `There are ${overview!.kpis.pendingUnits} Pending Down Payment order(s) in this period.`
                : 'Try switching the time horizon, clearing the search term, or jumping to the latest active sales date.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {appliedSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setAppliedSearch('');
                    setLedgerPage(1);
                  }}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Clear Search
                </button>
              )}
              {statusFilter === 'PAID' && (overview?.kpis.pendingUnits ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('PENDING');
                    setLedgerPage(1);
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-xs font-semibold text-amber-900 cursor-pointer"
                >
                  View {overview!.kpis.pendingUnits} Pending Orders
                </button>
              )}
              {overview?.latestDate && !isAtLatestDate && (
                <button
                  type="button"
                  onClick={() => onChangeAnchorDate(overview.latestDate)}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white cursor-pointer"
                >
                  Jump to Latest Active Date
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className={isLoadingOrders ? 'opacity-60 transition-opacity' : ''}>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                    <th className="py-3 pl-6 pr-3">Date &amp; Order #</th>
                    <th className="py-3 px-3">Branch</th>
                    <th className="py-3 px-3">Customer &amp; DSA</th>
                    <th className="py-3 px-3">Product Bundle &amp; Serial</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 pl-3 pr-6 text-right">Amount Paid</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {ordersData.rows.map((order) => {
                    const isOpen = expandedOrderNo === order.orderNo;
                    const dt = formatDateTimeDisplay(order.orderDate);
                    const badgeCls = getOrderStatusBadgeClasses(order.orderStatus, order.isPaid);

                    return (
                      <React.Fragment key={order.orderNo}>
                        <tr
                          onClick={() => setExpandedOrderNo(isOpen ? null : order.orderNo)}
                          className={`cursor-pointer transition-colors ${
                            isOpen ? 'bg-slate-50/90' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="py-3.5 pl-6 pr-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              {isOpen ? (
                                <ChevronUp className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              )}
                              <div>
                                <div className="font-mono font-semibold text-slate-900">
                                  {order.orderNo}
                                </div>
                                <div className="text-[11px] text-slate-500 tabular-nums">
                                  {dt.date}
                                  {dt.time ? ` · ${dt.time}` : ''}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-3 whitespace-nowrap">
                            <span className="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-800">
                              {order.branch}
                            </span>
                          </td>
                          <td className="py-3.5 px-3 max-w-[230px]">
                            <div className="font-semibold text-slate-900 truncate">
                              {order.customerName}
                            </div>
                            <div className="text-[11px] text-slate-600 truncate">
                              DSA: {order.commissionName || order.dsaName}
                            </div>
                          </td>
                          <td className="py-3.5 px-3 max-w-[260px]">
                            <div className="font-medium text-slate-900 truncate">
                              {order.productName}
                            </div>
                            {order.sn && (
                              <div className="font-mono text-[11px] text-slate-500 truncate">
                                {order.sn}
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${badgeCls}`}
                            >
                              {order.orderStatus}
                            </span>
                          </td>
                          <td className="py-3.5 pl-3 pr-6 text-right whitespace-nowrap font-bold text-slate-900 tabular-nums">
                            {formatNaira(order.amountPaid)}
                          </td>
                        </tr>

                        {isOpen && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={6} className="px-6 py-4 border-t border-slate-200/70">
                              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                                {/* Decomposed Bundle SKUs */}
                                <div className="lg:col-span-7 space-y-2">
                                  <div className="text-[11px] font-semibold text-slate-600">
                                    Decomposed Equipment &amp; Accessories
                                  </div>
                                  {order.decomposedItems.length > 0 ? (
                                    <div className="flex flex-wrap gap-1.5">
                                      {order.decomposedItems.map((item) => (
                                        <span
                                          key={`${order.orderNo}-${item.sku}`}
                                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-xs"
                                        >
                                          <span
                                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                              item.category === 'SHS'
                                                ? 'bg-slate-900 text-white'
                                                : 'bg-indigo-50 text-indigo-700'
                                            }`}
                                          >
                                            {item.category === 'SHS' ? 'SHS' : 'ACC'}
                                          </span>
                                          <span className="font-medium text-slate-900">
                                            {item.label}
                                          </span>
                                          <span className="font-mono text-[11px] text-slate-500">
                                            ({item.sku})
                                          </span>
                                          <span className="font-bold text-slate-900 tabular-nums">
                                            ×{item.qty}
                                          </span>
                                        </span>
                                      ))}
                                    </div>
                                  ) : (
                                    <p className="text-xs text-slate-500">
                                      {order.productDetail || 'No itemized SKU breakdown in CRM record.'}
                                    </p>
                                  )}
                                </div>

                                {/* Serial Lifecycle + Attribution */}
                                <div className="lg:col-span-5 flex flex-col justify-between gap-3">
                                  <div className="grid grid-cols-2 gap-2 text-xs">
                                    <div>
                                      <span className="text-[11px] text-slate-500 block">
                                        DSA Agent
                                      </span>
                                      <span className="font-semibold text-slate-900">
                                        {order.commissionName || order.dsaName}
                                      </span>
                                    </div>
                                    <div>
                                      <span className="text-[11px] text-slate-500 block">
                                        Service Rep / TSE
                                      </span>
                                      <span className="font-semibold text-slate-900">
                                        {order.dsaName}
                                      </span>
                                    </div>
                                    <div>
                                      <span className="text-[11px] text-slate-500 block">
                                        Recorded Timestamp
                                      </span>
                                      <span className="font-medium text-slate-800 tabular-nums">
                                        {dt.date} {dt.time}
                                      </span>
                                    </div>
                                    <div>
                                      <span className="text-[11px] text-slate-500 block">
                                        Device Serial
                                      </span>
                                      <span className="font-mono font-semibold text-slate-900">
                                        {order.sn || '—'}
                                      </span>
                                    </div>
                                  </div>

                                  {order.sn && (
                                    <div className="pt-1">
                                      <Link
                                        href={`/shs/audit?sn=${encodeURIComponent(order.sn)}`}
                                        onClick={(e) => e.stopPropagation()}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-900 transition-colors"
                                      >
                                        <span>Inspect Device Journey</span>
                                        <ExternalLink className="w-3.5 h-3.5 text-slate-600" />
                                      </Link>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {ordersData.rows.map((order) => {
                const isOpen = expandedOrderNo === order.orderNo;
                const dt = formatDateTimeDisplay(order.orderDate);
                const badgeCls = getOrderStatusBadgeClasses(order.orderStatus, order.isPaid);

                return (
                  <div key={order.orderNo} className="p-4 space-y-2.5">
                    <button
                      type="button"
                      onClick={() => setExpandedOrderNo(isOpen ? null : order.orderNo)}
                      className="w-full text-left space-y-1.5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900">
                          {order.orderNo}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${badgeCls}`}
                        >
                          {order.orderStatus}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-900 truncate">
                          {order.customerName}
                        </span>
                        <span className="font-bold text-slate-900 tabular-nums shrink-0">
                          {formatNaira(order.amountPaid)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-600">
                        <span className="font-semibold text-slate-800">{order.branch}</span>
                        <span>·</span>
                        <span className="truncate">{order.productName}</span>
                        <span>·</span>
                        <span className="tabular-nums inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {dt.date} {dt.time}
                        </span>
                      </div>
                    </button>

                    {isOpen && (
                      <div className="pt-2.5 border-t border-slate-100 space-y-2.5 text-xs">
                        <div className="text-slate-600">
                          <strong className="text-slate-800">DSA:</strong>{' '}
                          {order.commissionName || order.dsaName}
                          {order.sn && (
                            <>
                              {' · '}
                              <strong className="text-slate-800">SN:</strong>{' '}
                              <span className="font-mono">{order.sn}</span>
                            </>
                          )}
                        </div>
                        {order.decomposedItems.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {order.decomposedItems.map((item) => (
                              <span
                                key={`${order.orderNo}-m-${item.sku}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-[11px] text-slate-800"
                              >
                                <span className="font-semibold">{item.label}</span>
                                <span className="tabular-nums font-bold">×{item.qty}</span>
                              </span>
                            ))}
                          </div>
                        )}
                        {order.sn && (
                          <Link
                            href={`/shs/audit?sn=${encodeURIComponent(order.sn)}`}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900"
                          >
                            <span>Inspect Device Journey</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </Link>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Pagination Footer */}
            <div className="px-5 sm:px-6 py-3.5 border-t border-slate-200 bg-slate-50/50 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-600 tabular-nums">
                Showing{' '}
                <strong className="text-slate-900">
                  {((ordersData.page - 1) * ordersData.pageSize + 1).toLocaleString()}–
                  {Math.min(ordersData.page * ordersData.pageSize, ordersData.total).toLocaleString()}
                </strong>{' '}
                of <strong className="text-slate-900">{ordersData.total.toLocaleString()}</strong>{' '}
                sales
              </span>

              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={ledgerPage <= 1 || isLoadingOrders}
                  onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="px-2 text-slate-700 font-semibold tabular-nums">
                  Page {ledgerPage} of {totalLedgerPages}
                </span>
                <button
                  type="button"
                  disabled={ledgerPage >= totalLedgerPages || isLoadingOrders}
                  onClick={() => setLedgerPage((p) => Math.min(totalLedgerPages, p + 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
