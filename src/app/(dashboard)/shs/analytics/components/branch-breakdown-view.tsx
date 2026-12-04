'use client';

// ============================================================
// PSMI System — Dedicated Branch-by-Branch Sales Breakdown Tab
// ============================================================
// Full-width operational view comparing every branch side by side:
// 1. Sortable Branch Performance Scorecard + Inline Progressive Expand
// 2. Interactive Branch × Period Matrix (Daily/Weekly/Monthly/Quarterly/Yearly/Custom)
// 3. Click-through to Sales Performance Ledger & 2-Sheet Excel Export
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
  CheckCircle2,
  TrendingUp,
  TrendingDown,
  ArrowUpDown,
  Table2,
  Grid3X3,
  ArrowRight,
  Building2,
} from 'lucide-react';
import {
  getBranchSalesBreakdownAction,
  exportBranchBreakdownExcelAction,
  type BranchSalesBreakdownData,
  type BranchSalesBreakdownRow,
  type SalesGranularity,
} from '@/actions/shs/sales-analytics';

const GRANULARITY_OPTIONS: Array<{ id: SalesGranularity; label: string }> = [
  { id: 'DAILY', label: 'Daily' },
  { id: 'WEEKLY', label: 'Weekly' },
  { id: 'MONTHLY', label: 'Monthly' },
  { id: 'QUARTERLY', label: 'Quarterly' },
  { id: 'YEARLY', label: 'Yearly' },
  { id: 'CUSTOM', label: 'Custom' },
];

type BreakdownSubView = 'scorecard' | 'matrix';
type BranchFilterMode = 'ALL' | 'ACTIVE' | 'ZERO';
type SortKey = 'rank' | 'branch' | 'paidUnits' | 'deltaPct' | 'dailyPace' | 'paidAmount' | 'activeDsaCount';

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

function resolveDrillGranularity(
  granularity: SalesGranularity,
  col: { startDate: string; endDate: string }
): SalesGranularity {
  if (granularity !== 'CUSTOM') return granularity;
  if (col.startDate === col.endDate) return 'DAILY';
  if (col.startDate.endsWith('-01') && col.startDate.slice(0, 7) === col.endDate.slice(0, 7)) {
    return 'MONTHLY';
  }
  return 'WEEKLY';
}

function getHeatCellClasses(val: number, maxVal: number, isSelectedCol: boolean): string {
  if (val <= 0) {
    return isSelectedCol
      ? 'bg-indigo-50/40 text-indigo-600/60'
      : 'bg-white text-slate-500';
  }
  const ratio = maxVal > 0 ? val / maxVal : 0;
  if (ratio >= 0.7) return 'bg-indigo-200/80 text-indigo-950 font-bold';
  if (ratio >= 0.4) return 'bg-indigo-100/85 text-indigo-950 font-semibold';
  if (ratio >= 0.15) return 'bg-indigo-50/90 text-indigo-900 font-medium';
  return isSelectedCol
    ? 'bg-indigo-50/50 text-indigo-900 font-medium'
    : 'bg-slate-50/70 text-slate-800';
}

export interface BranchBreakdownViewProps {
  selectedBranch: string;
  onBranchesLoaded?: (branches: string[]) => void;
  granularity: SalesGranularity;
  onChangeGranularity: (g: SalesGranularity) => void;
  anchorDate: string;
  onChangeAnchorDate: (anchor: string) => void;
  onInspectBranchSales: (branch: string, targetAnchorDate?: string, targetGranularity?: SalesGranularity) => void;
  refreshSignal: number;
}

export default function BranchBreakdownView({
  selectedBranch,
  onBranchesLoaded,
  granularity,
  onChangeGranularity,
  anchorDate,
  onChangeAnchorDate,
  onInspectBranchSales,
  refreshSignal,
}: BranchBreakdownViewProps) {
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [appliedCustom, setAppliedCustom] = useState<{ from: string; to: string }>({
    from: '',
    to: '',
  });

  const [data, setData] = useState<BranchSalesBreakdownData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [subView, setSubView] = useState<BreakdownSubView>('scorecard');
  const [matrixMetric, setMatrixMetric] = useState<'units' | 'amount'>('units');
  const [branchFilterMode, setBranchFilterMode] = useState<BranchFilterMode>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('paidUnits');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [expandedBranch, setExpandedBranch] = useState<string | null>(null);

  const [isExporting, setIsExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const fetchBreakdown = useCallback(
    async (forceFresh = false) => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const res = await getBranchSalesBreakdownAction({
          granularity,
          anchorDate: anchorDate || undefined,
          customFrom: granularity === 'CUSTOM' ? appliedCustom.from || undefined : undefined,
          customTo: granularity === 'CUSTOM' ? appliedCustom.to || undefined : undefined,
          forceFresh,
        });
        if (!res.ok) {
          setLoadError(res.error || 'Unable to load branch sales breakdown.');
          return;
        }
        setData(res);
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
        setLoadError(err?.message || 'Unable to load branch sales breakdown.');
      } finally {
        setIsLoading(false);
      }
    },
    [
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
    fetchBreakdown(refreshSignal > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [granularity, anchorDate, appliedCustom.from, appliedCustom.to, refreshSignal]);

  const handleGranularityClick = (g: SalesGranularity) => {
    if (g === granularity) return;
    if (g === 'CUSTOM' && data) {
      const from = customFrom || data.startDate;
      const to = customTo || data.endDate;
      setCustomFrom(from);
      setCustomTo(to);
      setAppliedCustom({ from, to });
    }
    onChangeGranularity(g);
  };

  const handleStepPeriod = (dir: -1 | 1) => {
    const base = anchorDate || data?.latestDate || new Date().toISOString().slice(0, 10);
    onChangeAnchorDate(shiftAnchor(base, granularity, dir));
  };

  const handleToggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'branch' || key === 'rank' ? 'asc' : 'desc');
    }
  };

  const handleExportExcel = async () => {
    if (!data || isExporting) return;
    setIsExporting(true);
    setExportMessage(null);
    try {
      const res = await exportBranchBreakdownExcelAction({
        granularity,
        anchorDate: anchorDate || data.latestDate,
        customFrom: granularity === 'CUSTOM' ? appliedCustom.from || data.startDate : undefined,
        customTo: granularity === 'CUSTOM' ? appliedCustom.to || data.endDate : undefined,
        matrixMetric,
      });
      if (!res.ok || !res.base64 || !res.filename) {
        setExportMessage({ type: 'error', text: res.error || 'Failed to generate Excel workbook.' });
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
        text: `Exported ${res.count ?? 0} branches (Scorecard + Period Matrix) to ${res.filename}`,
      });
    } catch (err: any) {
      setExportMessage({ type: 'error', text: err?.message || 'Export failed.' });
    } finally {
      setIsExporting(false);
    }
  };

  const filteredAndSortedRows = useMemo(() => {
    const list = data?.rows || [];
    const q = searchQuery.trim().toLowerCase();
    const scopedBranchLower = selectedBranch !== 'ALL' ? selectedBranch.trim().toLowerCase() : '';

    const filtered = list.filter((r) => {
      if (scopedBranchLower && r.branch.toLowerCase() !== scopedBranchLower) return false;
      if (branchFilterMode === 'ACTIVE' && r.paidUnits === 0) return false;
      if (branchFilterMode === 'ZERO' && r.paidUnits > 0) return false;
      if (q) {
        const hay = `${r.branch} ${r.topDsa?.name || ''} ${r.topBundle?.productName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const mult = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      switch (sortKey) {
        case 'branch':
          return mult * a.branch.localeCompare(b.branch);
        case 'rank':
          return mult * (a.rank - b.rank);
        case 'paidUnits':
          return mult * (a.paidUnits - b.paidUnits) || b.paidAmount - a.paidAmount;
        case 'deltaPct': {
          const av = a.unitsDeltaPct ?? -99999;
          const bv = b.unitsDeltaPct ?? -99999;
          return mult * (av - bv);
        }
        case 'dailyPace':
          return mult * (a.dailyPace - b.dailyPace);
        case 'paidAmount':
          return mult * (a.paidAmount - b.paidAmount);
        case 'activeDsaCount':
          return mult * (a.activeDsaCount - b.activeDsaCount);
        default:
          return a.rank - b.rank;
      }
    });
  }, [data?.rows, searchQuery, selectedBranch, branchFilterMode, sortKey, sortDir]);

  const maxBranchUnits = useMemo(
    () => Math.max(1, ...(data?.rows.map((r) => r.paidUnits) || [1])),
    [data?.rows]
  );

  const maxMatrixCellVal = useMemo(() => {
    let maxV = 1;
    for (const r of data?.rows || []) {
      for (const cell of Object.values(r.periodCells)) {
        const v = matrixMetric === 'units' ? cell.units : cell.amount;
        if (v > maxV) maxV = v;
      }
    }
    return maxV;
  }, [data?.rows, matrixMetric]);

  const showSkeleton = isLoading && !data;
  const isAtLatestDate = Boolean(data?.latestDate && data.endDate >= data.latestDate);

  const renderSortButton = (label: string, key: SortKey, alignRight = false) => {
    const active = sortKey === key;
    return (
      <button
        type="button"
        onClick={() => handleToggleSort(key)}
        className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide text-xs transition-colors cursor-pointer ${
          alignRight ? 'justify-end ml-auto' : ''
        } ${active ? 'text-slate-900' : 'text-slate-600 hover:text-slate-900'}`}
      >
        <span>{label}</span>
        <ArrowUpDown className={`w-3 h-3 ${active ? 'text-indigo-600' : 'text-slate-400'}`} />
      </button>
    );
  };

  return (
    <div className="space-y-5">
      {/* ── Period Control Strip ───────────────────────────────── */}
      <section
        aria-label="Branch breakdown period controls"
        className="bg-white border border-slate-200 rounded-2xl shadow-sm p-3.5 sm:p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3"
      >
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

        <div className="flex flex-wrap items-center gap-2">
          {granularity === 'CUSTOM' ? (
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <span className="font-medium">From</span>
                <input
                  type="date"
                  value={customFrom}
                  max={customTo || data?.latestDate || undefined}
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
                  max={data?.latestDate || undefined}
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
                disabled={isLoading}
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
                    value={anchorDate || data?.latestDate || ''}
                    min={data?.earliestDate || undefined}
                    max={data?.latestDate || undefined}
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
                    value={(anchorDate || data?.latestDate || '').slice(0, 7)}
                    min={(data?.earliestDate || '').slice(0, 7) || undefined}
                    max={(data?.latestDate || '').slice(0, 7) || undefined}
                    onChange={(e) => {
                      if (e.target.value) onChangeAnchorDate(`${e.target.value}-01`);
                    }}
                    className="h-9 pl-8 pr-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </label>
              ) : (
                <div className="h-9 px-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5 tabular-nums">
                  <Calendar className="w-3.5 h-3.5 text-slate-500" />
                  <span>{data?.periodLabel || 'Loading...'}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => handleStepPeriod(1)}
                disabled={isLoading || isAtLatestDate}
                aria-label="Next period"
                className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40"
              >
                <span className="hidden sm:inline">Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>

              {!isAtLatestDate && data?.latestDate && (
                <button
                  type="button"
                  onClick={() => onChangeAnchorDate(data.latestDate)}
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
            disabled={isExporting || !data || data.rows.length === 0}
            className="h-9 px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isExporting ? 'Exporting...' : 'Export Matrix'}</span>
          </button>
        </div>
      </section>

      {/* ── Alerts ────────────────────────────────────────────── */}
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
            onClick={() => fetchBreakdown(true)}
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

      {/* ── Unified 4-Column Branch Network KPI Strip ─────────── */}
      <section
        aria-label="Branch breakdown summary"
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
              <span className="text-xs font-medium text-slate-600 block">
                Active Selling Branches
              </span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {data?.totals.activeBranchesCount ?? 0}{' '}
                <span className="text-xs font-medium text-slate-500">
                  / {data?.totals.totalBranchesCount ?? 0}
                </span>
              </span>
              <span className="text-xs text-slate-500 mt-1.5 block tabular-nums">
                {data?.totals.zeroSalesBranchesCount ?? 0} with 0 sales in {data?.periodLabel || 'period'}
              </span>
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">
                Network Paid Sales
              </span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {(data?.totals.paidUnits ?? 0).toLocaleString()}{' '}
                <span className="text-xs font-medium text-slate-500">orders</span>
              </span>
              <span className="text-xs text-slate-600 mt-1.5 block tabular-nums">
                {formatNaira(data?.totals.paidAmount ?? 0)}
                {data?.totals.unitsDeltaPct !== null && data?.totals.unitsDeltaPct !== undefined && (
                  <>
                    {' · '}
                    <strong
                      className={
                        data.totals.unitsDeltaPct >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }
                    >
                      {data.totals.unitsDeltaPct >= 0 ? '+' : ''}
                      {data.totals.unitsDeltaPct}%
                    </strong>{' '}
                    vs {data.prevPeriodLabel}
                  </>
                )}
              </span>
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">
                Fastest Growing Branch
              </span>
              {data?.totals.fastestGrowingBranch ? (
                <>
                  <span
                    className="text-xl sm:text-2xl font-bold text-slate-900 mt-1 block truncate"
                    title={data.totals.fastestGrowingBranch.branch}
                  >
                    {data.totals.fastestGrowingBranch.branch}
                  </span>
                  <span className="text-xs text-emerald-700 font-semibold mt-1.5 inline-flex items-center gap-1 tabular-nums">
                    <TrendingUp className="w-3.5 h-3.5" />
                    +{data.totals.fastestGrowingBranch.netGain.toLocaleString()} orders
                    {data.totals.fastestGrowingBranch.deltaPct !== null
                      ? ` (+${data.totals.fastestGrowingBranch.deltaPct}%)`
                      : ''}{' '}
                    <span className="text-slate-500 font-normal">vs {data.prevPeriodLabel}</span>
                  </span>
                </>
              ) : (
                <>
                  <span className="text-2xl font-bold text-slate-500 mt-1 block">—</span>
                  <span className="text-xs text-slate-500 mt-1.5 block">
                    No positive branch growth vs {data?.prevPeriodLabel || 'prev'}
                  </span>
                </>
              )}
            </div>

            <div className="p-5">
              <span className="text-xs font-medium text-slate-600 block">
                Active Selling DSAs
              </span>
              <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums mt-1 block">
                {(data?.totals.activeDsaCount ?? 0).toLocaleString()}{' '}
                <span className="text-xs font-medium text-slate-500">agents</span>
              </span>
              <span className="text-xs text-slate-500 mt-1.5 block tabular-nums">
                Avg{' '}
                {data && data.totals.activeBranchesCount > 0
                  ? (data.totals.paidUnits / data.totals.activeBranchesCount).toFixed(1)
                  : '0.0'}{' '}
                orders / active branch
              </span>
            </div>
          </div>
        )}
      </section>

      {/* ── Main Branch Breakdown Card (Scorecard | Period Matrix) ── */}
      <section
        aria-labelledby="branch-breakdown-heading"
        className={`bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden transition-opacity ${
          isLoading && data ? 'opacity-65' : 'opacity-100'
        }`}
      >
        {/* Card Header & View Controls */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Building2 className="w-4 h-4 text-slate-700 shrink-0" />
              <div>
                <h2 id="branch-breakdown-heading" className="text-sm font-bold text-slate-900">
                  Branch-by-Branch Sales Breakdown
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {subView === 'scorecard'
                    ? 'Click any branch row to expand its period timeline, top DSAs, and top bundles.'
                    : 'Click any cell to open the individual sales ledger for that exact branch and period.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Mode Switcher: Scorecard | Period Matrix */}
              <div
                role="tablist"
                aria-label="Branch breakdown layout"
                className="inline-flex items-center p-1 rounded-xl bg-slate-100"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={subView === 'scorecard'}
                  onClick={() => setSubView('scorecard')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    subView === 'scorecard'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span>Scorecard</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={subView === 'matrix'}
                  onClick={() => setSubView('matrix')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    subView === 'matrix'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Grid3X3 className="w-3.5 h-3.5" />
                  <span>Period Matrix</span>
                </button>
              </div>

              {subView === 'matrix' && (
                <div
                  role="group"
                  aria-label="Matrix cell metric"
                  className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => setMatrixMetric('units')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                      matrixMetric === 'units'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Units
                  </button>
                  <button
                    type="button"
                    onClick={() => setMatrixMetric('amount')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                      matrixMetric === 'amount'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    ₦ Collected
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Filter Pills + Branch Search */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: `All Branches (${data?.totals.totalBranchesCount ?? 0})` },
                  { id: 'ACTIVE', label: `Active (${data?.totals.activeBranchesCount ?? 0})` },
                  { id: 'ZERO', label: `Zero Sales (${data?.totals.zeroSalesBranchesCount ?? 0})` },
                ] as const
              ).map((pill) => {
                const active = branchFilterMode === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setBranchFilterMode(pill.id)}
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

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter branch, top DSA, bundle..."
                className="w-full h-9 pl-8 pr-8 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Body */}
        {showSkeleton ? (
          <div className="divide-y divide-slate-100">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="px-6 py-4 flex items-center justify-between gap-4 animate-pulse">
                <div className="h-4 w-36 bg-slate-100 rounded" />
                <div className="h-4 w-24 bg-slate-100 rounded" />
                <div className="h-4 w-28 bg-slate-100 rounded" />
              </div>
            ))}
          </div>
        ) : filteredAndSortedRows.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2.5">
            <p className="text-sm font-semibold text-slate-900">No branches match your current filter</p>
            <p className="text-xs text-slate-600">
              Try clearing the search input or switching back to All Branches.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setBranchFilterMode('ALL');
              }}
              className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              Reset Branch Filters
            </button>
          </div>
        ) : subView === 'scorecard' ? (
          <>
            {/* Desktop Scorecard Table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70">
                    <th className="py-3 pl-6 pr-3">{renderSortButton('Branch', 'branch')}</th>
                    <th className="py-3 px-3 text-right">{renderSortButton('Paid Sales', 'paidUnits', true)}</th>
                    <th className="py-3 px-3 text-right">
                      {renderSortButton(`vs ${data?.prevPeriodLabel || 'Prev'}`, 'deltaPct', true)}
                    </th>
                    <th className="py-3 px-3 text-right">{renderSortButton('Pace', 'dailyPace', true)}</th>
                    <th className="py-3 px-3 text-right">
                      {renderSortButton('Collected', 'paidAmount', true)}
                    </th>
                    <th className="py-3 px-3 text-right">{renderSortButton('DSAs', 'activeDsaCount', true)}</th>
                    <th className="py-3 pl-3 pr-6 text-xs font-semibold uppercase tracking-wide text-slate-600">
                      Top Performer &amp; Bundle
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredAndSortedRows.map((row) => {
                    const isOpen = expandedBranch === row.branch;
                    const barPct = row.paidUnits > 0 ? Math.max(4, Math.round((row.paidUnits / maxBranchUnits) * 100)) : 0;

                    return (
                      <React.Fragment key={row.branch}>
                        <tr
                          onClick={() => setExpandedBranch(isOpen ? null : row.branch)}
                          className={`cursor-pointer transition-colors ${
                            isOpen ? 'bg-slate-50/95' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="py-3.5 pl-6 pr-3 min-w-[200px]">
                            <div className="flex items-center gap-2">
                              {isOpen ? (
                                <ChevronUp className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              )}
                              <span className="w-6 text-xs font-semibold text-slate-500 tabular-nums shrink-0">
                                #{row.rank}
                              </span>
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="font-semibold text-slate-900 truncate">
                                  {row.branch}
                                </div>
                                <div className="w-28 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-slate-900 rounded-full"
                                    style={{ width: `${barPct}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="py-3.5 px-3 text-right whitespace-nowrap tabular-nums">
                            <div className="font-bold text-slate-900">
                              {row.paidUnits.toLocaleString()}
                            </div>
                            <div className="text-xs text-slate-500">{row.sharePct}% share</div>
                          </td>

                          <td className="py-3.5 px-3 text-right whitespace-nowrap tabular-nums">
                            <div className="text-slate-600">
                              Prev {row.prevPaidUnits.toLocaleString()}
                            </div>
                            {row.unitsDeltaPct !== null ? (
                              <span
                                className={`inline-flex items-center gap-0.5 font-semibold ${
                                  row.unitsDeltaPct >= 0 ? 'text-emerald-700' : 'text-red-700'
                                }`}
                              >
                                {row.unitsDeltaPct >= 0 ? (
                                  <TrendingUp className="w-3 h-3" />
                                ) : (
                                  <TrendingDown className="w-3 h-3" />
                                )}
                                {row.unitsDeltaPct >= 0 ? '+' : ''}
                                {row.unitsDeltaPct}%
                              </span>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>

                          <td className="py-3.5 px-3 text-right whitespace-nowrap tabular-nums text-slate-700 font-medium">
                            {row.dailyPace.toFixed(1)} / day
                          </td>

                          <td className="py-3.5 px-3 text-right whitespace-nowrap tabular-nums">
                            <div className="font-bold text-slate-900">
                              {formatNaira(row.paidAmount)}
                            </div>
                            <div className="text-xs text-slate-500">
                              Avg {formatNairaCompact(row.avgAmountPerOrder)}
                            </div>
                          </td>

                          <td className="py-3.5 px-3 text-right whitespace-nowrap tabular-nums">
                            <div className="font-semibold text-slate-900">
                              {row.activeDsaCount}
                            </div>
                            {row.status.pending > 0 && (
                              <div className="text-xs text-amber-700">
                                {row.status.pending} pending
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 pl-3 pr-6 max-w-[260px]">
                            <div className="text-slate-900 font-medium truncate">
                              {row.topDsa ? `${row.topDsa.name} (${row.topDsa.units})` : '—'}
                            </div>
                            <div className="text-xs text-slate-500 truncate">
                              {row.topBundle
                                ? `${row.topBundle.productName} (${row.topBundle.units})`
                                : 'No bundles sold'}
                            </div>
                          </td>
                        </tr>

                        {isOpen && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={7} className="px-6 py-4 border-t border-slate-200/70">
                              <BranchExpandedDetails
                                row={row}
                                columns={data?.columns || []}
                                granularity={granularity}
                                onInspectBranchSales={onInspectBranchSales}
                              />
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
                {data && (
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold text-xs text-slate-900 tabular-nums">
                      <td className="py-3.5 pl-6 pr-3">
                        Network Total ({data.totals.totalBranchesCount} branches)
                      </td>
                      <td className="py-3.5 px-3 text-right">
                        {data.totals.paidUnits.toLocaleString()}
                      </td>
                      <td className="py-3.5 px-3 text-right">
                        Prev {data.totals.prevPaidUnits.toLocaleString()}
                        {data.totals.unitsDeltaPct !== null && (
                          <span
                            className={`ml-1.5 ${
                              data.totals.unitsDeltaPct >= 0 ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            ({data.totals.unitsDeltaPct >= 0 ? '+' : ''}
                            {data.totals.unitsDeltaPct}%)
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-right">
                        {data.totals.dailyPace.toFixed(1)} / day
                      </td>
                      <td className="py-3.5 px-3 text-right">
                        {formatNaira(data.totals.paidAmount)}
                      </td>
                      <td className="py-3.5 px-3 text-right">
                        {data.totals.activeDsaCount.toLocaleString()}
                      </td>
                      <td className="py-3.5 pl-3 pr-6 font-medium text-slate-600">
                        {data.totals.pendingUnits.toLocaleString()} pending down payment network-wide
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* Mobile Scorecard Stacked Cards */}
            <div className="lg:hidden divide-y divide-slate-100">
              {filteredAndSortedRows.map((row) => {
                const isOpen = expandedBranch === row.branch;
                return (
                  <div key={row.branch} className="p-4 space-y-2.5">
                    <button
                      type="button"
                      onClick={() => setExpandedBranch(isOpen ? null : row.branch)}
                      className="w-full text-left space-y-1.5 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <span className="text-xs font-semibold text-slate-500 tabular-nums">
                            #{row.rank}
                          </span>
                          <span className="text-sm font-bold text-slate-900 truncate">
                            {row.branch}
                          </span>
                        </span>
                        <span className="text-sm font-bold text-slate-900 tabular-nums shrink-0">
                          {row.paidUnits.toLocaleString()} orders
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                        <span>
                          {formatNaira(row.paidAmount)} · {row.dailyPace.toFixed(1)}/day
                        </span>
                        {row.unitsDeltaPct !== null && (
                          <span
                            className={`font-semibold ${
                              row.unitsDeltaPct >= 0 ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {row.unitsDeltaPct >= 0 ? '+' : ''}
                            {row.unitsDeltaPct}% vs {data?.prevPeriodLabel}
                          </span>
                        )}
                      </div>
                    </button>

                    {isOpen && (
                      <div className="pt-3 border-t border-slate-100">
                        <BranchExpandedDetails
                          row={row}
                          columns={data?.columns || []}
                          granularity={granularity}
                          onInspectBranchSales={onInspectBranchSales}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          /* ── Interactive Branch × Period Matrix Grid ─────────── */
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-600 font-semibold">
                  <th className="py-3 pl-5 pr-3 sticky left-0 z-10 bg-slate-50 border-r border-slate-200 min-w-[165px]">
                    Branch
                  </th>
                  {(data?.columns || []).map((col) => (
                    <th
                      key={col.key}
                      className={`py-3 px-2.5 text-right whitespace-nowrap tabular-nums ${
                        col.isSelected ? 'bg-indigo-50 text-indigo-800 font-bold' : ''
                      }`}
                      title={col.label}
                    >
                      {col.shortLabel}
                    </th>
                  ))}
                  <th className="py-3 pl-3 pr-5 text-right sticky right-0 z-10 bg-slate-100 border-l border-slate-200 text-slate-900 whitespace-nowrap">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {filteredAndSortedRows.map((row) => (
                  <tr key={row.branch} className="hover:bg-slate-50/60">
                    <td className="py-2.5 pl-5 pr-3 sticky left-0 z-10 bg-white border-r border-slate-200 font-semibold text-slate-900 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onInspectBranchSales(row.branch)}
                        className="inline-flex items-center gap-1.5 hover:text-indigo-700 transition-colors cursor-pointer"
                        title={`Inspect ${row.branch} sales ledger`}
                      >
                        <span className="text-slate-500 font-normal w-5 text-left">
                          {row.rank}
                        </span>
                        <span>{row.branch}</span>
                      </button>
                    </td>

                    {(data?.columns || []).map((col) => {
                      const cell = row.periodCells[col.key] || { units: 0, amount: 0 };
                      const val = matrixMetric === 'units' ? cell.units : cell.amount;
                      const heatCls = getHeatCellClasses(val, maxMatrixCellVal, col.isSelected);
                      return (
                        <td key={`${row.branch}-${col.key}`} className="p-0.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              onInspectBranchSales(
                                row.branch,
                                col.startDate,
                                resolveDrillGranularity(granularity, col)
                              )
                            }
                            title={`${row.branch} · ${col.label}: ${cell.units.toLocaleString()} orders (${formatNaira(cell.amount)}) — click to view orders`}
                            className={`w-full px-2 py-2 rounded-md text-right transition-colors cursor-pointer hover:ring-1 hover:ring-indigo-500 ${heatCls}`}
                          >
                            {val === 0
                              ? '·'
                              : matrixMetric === 'units'
                                ? val.toLocaleString()
                                : formatNairaCompact(val)}
                          </button>
                        </td>
                      );
                    })}

                    <td className="py-2.5 pl-3 pr-5 text-right sticky right-0 z-10 bg-slate-50 border-l border-slate-200 font-bold text-slate-900 whitespace-nowrap">
                      {matrixMetric === 'units'
                        ? row.horizonTotalUnits.toLocaleString()
                        : formatNairaCompact(row.horizonTotalAmount)}
                    </td>
                  </tr>
                ))}
              </tbody>
              {data && (
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold text-slate-900 tabular-nums">
                    <td className="py-3 pl-5 pr-3 sticky left-0 z-10 bg-slate-100 border-r border-slate-200 whitespace-nowrap">
                      Network Total
                    </td>
                    {data.columns.map((col) => {
                      const val = matrixMetric === 'units' ? col.totalUnits : col.totalAmount;
                      return (
                        <td
                          key={`tot-${col.key}`}
                          className={`py-3 px-2.5 text-right whitespace-nowrap ${
                            col.isSelected ? 'bg-indigo-100/70 text-indigo-900' : ''
                          }`}
                        >
                          {matrixMetric === 'units'
                            ? val.toLocaleString()
                            : formatNairaCompact(val)}
                        </td>
                      );
                    })}
                    <td className="py-3 pl-3 pr-5 text-right sticky right-0 z-10 bg-slate-900 text-white border-l border-slate-300 whitespace-nowrap">
                      {matrixMetric === 'units'
                        ? data.totals.horizonTotalUnits.toLocaleString()
                        : formatNairaCompact(data.totals.horizonTotalAmount)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

// ── Inline Progressive Expansion Panel for Any Branch Row ────
function BranchExpandedDetails({
  row,
  columns,
  granularity,
  onInspectBranchSales,
}: {
  row: BranchSalesBreakdownRow;
  columns: BranchSalesBreakdownData['columns'];
  granularity: SalesGranularity;
  onInspectBranchSales: (
    branch: string,
    targetAnchorDate?: string,
    targetGranularity?: SalesGranularity
  ) => void;
}) {
  return (
    <div className="space-y-4 text-xs">
      {/* Branch Period-by-Period Mini Strip */}
      {columns.length > 0 && (
        <div className="space-y-1.5">
          <div className="font-semibold text-slate-700">
            Period-by-Period Sales ({row.branch}) — click any period to inspect orders
          </div>
          <div className="flex flex-wrap gap-1.5">
            {columns.map((col) => {
              const cell = row.periodCells[col.key] || { units: 0, amount: 0 };
              return (
                <button
                  key={`${row.branch}-mini-${col.key}`}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onInspectBranchSales(
                      row.branch,
                      col.startDate,
                      resolveDrillGranularity(granularity, col)
                    );
                  }}
                  className={`px-2.5 py-1.5 rounded-lg border text-left transition-colors cursor-pointer tabular-nums ${
                    col.isSelected
                      ? 'bg-indigo-50 border-indigo-300 text-indigo-900'
                      : 'bg-white border-slate-200 hover:border-slate-300 text-slate-800'
                  }`}
                >
                  <span className={`block ${col.isSelected ? 'text-indigo-700' : 'text-slate-500'}`}>
                    {col.shortLabel}
                  </span>
                  <span className={`font-bold ${col.isSelected ? 'text-indigo-950' : 'text-slate-900'}`}>
                    {cell.units.toLocaleString()}
                  </span>
                  {cell.amount > 0 && (
                    <span className={`ml-1 ${col.isSelected ? 'text-indigo-700' : 'text-slate-500'}`}>
                      · {formatNairaCompact(cell.amount)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Top DSAs + Top Bundles + Payment Mix */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          <div className="font-semibold text-slate-700">Top Selling DSAs</div>
          {row.topDsas.length === 0 ? (
            <p className="text-slate-500">No DSA sales recorded in this period.</p>
          ) : (
            <div className="space-y-1">
              {row.topDsas.map((d) => (
                <div key={d.name} className="flex items-center justify-between gap-2">
                  <span className="text-slate-800 truncate">{d.name}</span>
                  <span className="font-semibold text-slate-900 tabular-nums shrink-0">
                    {d.units} · {formatNairaCompact(d.amount)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="font-semibold text-slate-700">Top Bundles Sold</div>
          {row.topBundles.length === 0 ? (
            <p className="text-slate-500">No bundles sold in this period.</p>
          ) : (
            <div className="space-y-1">
              {row.topBundles.map((b) => (
                <div key={b.productName} className="flex items-center justify-between gap-2">
                  <span className="text-slate-800 truncate">{b.productName}</span>
                  <span className="font-semibold text-slate-900 tabular-nums shrink-0">
                    {b.units} · {formatNairaCompact(b.amount)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2.5 flex flex-col justify-between">
          <div className="space-y-1.5">
            <div className="font-semibold text-slate-700">Order Status Mix</div>
            <div className="flex flex-wrap gap-1.5 tabular-nums">
              <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-semibold">
                Normal {row.status.normal}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-semibold">
                Fully Paid {row.status.fullyPaid}
              </span>
              {row.status.overdue > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 font-semibold">
                  Overdue {row.status.overdue}
                </span>
              )}
              {row.status.recovered > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-violet-100 text-violet-800 font-semibold">
                  Recovered {row.status.recovered}
                </span>
              )}
              {row.status.pending > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
                  Pending {row.status.pending}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onInspectBranchSales(row.branch);
              }}
              className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <span>Open Branch Sales Ledger</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <Link
              href={`/shs/${encodeURIComponent(row.branch)}`}
              onClick={(e) => e.stopPropagation()}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <span>Inspect Stock Custody</span>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
