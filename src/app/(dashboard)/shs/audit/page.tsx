'use client';

// ============================================================
// PSMI System — SHS Stock Audit & Compact Movement Sheet (/shs/audit)
// ============================================================

import { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import {
  ShieldCheck,
  Search,
  RefreshCw,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Calendar,
  FileSpreadsheet,
  Package,
  X,
} from 'lucide-react';
import {
  getBranchSummaries,
  getPostCutoffLagosOutbounds,
  getStockAuditMovementSheetAction,
  getAllotmentTransferDetailsAction,
  getSaleOrderDetailModalAction,
  searchDeviceJourney,
} from '@/actions/shs/integrity-engine';
import type {
  BranchStockSummary,
  StockMovementSheetData,
  StockMovementColumn,
  AllotmentTransferDetailModalData,
  SaleOrderDetailModalData,
} from '@/lib/types/shs';
import { ModalWrapper } from '../../components/modal-wrapper';

function formatDate(dateValue?: string | null): string {
  if (!dateValue) return '—';
  const parsed = new Date(dateValue);
  if (Number.isNaN(parsed.getTime())) return String(dateValue);
  return parsed.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatDdMmYyyy(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return dateStr;
}

export default function ShsStockAuditPage() {
  // Top KPI Summaries State
  const [summaries, setSummaries] = useState<BranchStockSummary[]>([]);
  const [unrecordedOutboundsCount, setUnrecordedOutboundsCount] = useState(0);
  const [isLoadingKpis, setIsLoadingKpis] = useState(true);

  // Compact Daily / Weekly Spreadsheet Movement State
  const [selectedBranch, setSelectedBranch] = useState<string>('Maraba');
  const [auditMode, setAuditMode] = useState<'DAILY' | 'WEEKLY'>('DAILY');
  const [targetDate, setTargetDate] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'SHS' | 'ACCESSORY'>('ALL');
  const [movedOnlyFilter, setMovedOnlyFilter] = useState<boolean>(false);
  const [skuSearch, setSkuSearch] = useState('');
  const [sheetData, setSheetData] = useState<StockMovementSheetData | null>(null);
  const [isLoadingSheet, setIsLoadingSheet] = useState(true);

  // Click & Drag-to-Scroll State
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number }>({
    x: 0,
    y: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });
  const hasDraggedRef = useRef(false);

  // Column Header Click Modals (Transfer Details & Sale Order Details)
  const [inspectingAllotNo, setInspectingAllotNo] = useState<string | null>(null);
  const [allotmentDetail, setAllotmentDetail] =
    useState<AllotmentTransferDetailModalData | null>(null);
  const [isLoadingAllotModal, setIsLoadingAllotModal] = useState(false);
  const [modalSnQuery, setModalSnQuery] = useState('');

  const [inspectingOrderNo, setInspectingOrderNo] = useState<string | null>(null);
  const [saleDetail, setSaleDetail] = useState<SaleOrderDetailModalData | null>(null);
  const [isLoadingSaleModal, setIsLoadingSaleModal] = useState(false);

  // Serial Lifecycle Audit State
  const [snSearch, setSnSearch] = useState('');
  const [auditResult, setAuditResult] = useState<any | null>(null);
  const [isSearchingAudit, setIsSearchingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const loadKpis = async () => {
    setIsLoadingKpis(true);
    try {
      const [branchData, outbounds] = await Promise.all([
        getBranchSummaries(),
        getPostCutoffLagosOutbounds(),
      ]);
      setSummaries(branchData);
      setUnrecordedOutboundsCount(
        outbounds.filter((o: any) => !o.alreadyDispatched).length
      );
      if (branchData.length > 0 && !selectedBranch) {
        setSelectedBranch(branchData[0].branch);
      }
    } catch (err) {
      console.error('Error loading Stock Audit KPIs:', err);
    } finally {
      setIsLoadingKpis(false);
    }
  };

  const loadMovementSheet = async (
    branchArg = selectedBranch,
    modeArg = auditMode,
    dateArg = targetDate
  ) => {
    setIsLoadingSheet(true);
    try {
      const data = await getStockAuditMovementSheetAction({
        branch: branchArg,
        mode: modeArg,
        targetDate: dateArg || undefined,
      });
      setSheetData(data);
      if (!dateArg && data.endDate) {
        setTargetDate(data.endDate);
      }
    } catch (err) {
      console.error('Error loading stock movement sheet:', err);
    } finally {
      setIsLoadingSheet(false);
    }
  };

  useEffect(() => {
    loadKpis();
    loadMovementSheet('Maraba', 'DAILY', '');

    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const snParam = params.get('sn');
      if (snParam) {
        setSnSearch(snParam);
        handleSearchAudit(snParam);
      }
    }
  }, []);

  const handleBranchChange = (newBranch: string) => {
    setSelectedBranch(newBranch);
    setTargetDate('');
    loadMovementSheet(newBranch, auditMode, '');
  };

  const handleModeChange = (newMode: 'DAILY' | 'WEEKLY') => {
    setAuditMode(newMode);
    loadMovementSheet(selectedBranch, newMode, targetDate);
  };

  const handleDateChange = (newDate: string) => {
    setTargetDate(newDate);
    loadMovementSheet(selectedBranch, auditMode, newDate);
  };

  // Step chronologically across active dates
  const activeDatesList = sheetData?.availableDates || [];
  const currentActiveIndex = activeDatesList.indexOf(targetDate);
  const canStepOlder =
    currentActiveIndex >= 0 && currentActiveIndex < activeDatesList.length - 1;
  const canStepNewer = currentActiveIndex > 0;

  const handleStepOlderDate = () => {
    if (canStepOlder) {
      handleDateChange(activeDatesList[currentActiveIndex + 1]);
    }
  };

  const handleStepNewerDate = () => {
    if (canStepNewer) {
      handleDateChange(activeDatesList[currentActiveIndex - 1]);
    }
  };

  const handleColumnHeaderClick = async (col: StockMovementColumn) => {
    if (hasDraggedRef.current) return;
    if (col.type === 'SALE') {
      setInspectingOrderNo(col.referenceNo);
      setSaleDetail(null);
      setIsLoadingSaleModal(true);
      try {
        const res = await getSaleOrderDetailModalAction(col.referenceNo);
        setSaleDetail(res);
      } catch (e) {
        console.error('Failed to load sale order modal:', e);
      } finally {
        setIsLoadingSaleModal(false);
      }
    } else {
      setInspectingAllotNo(col.referenceNo);
      setAllotmentDetail(null);
      setModalSnQuery('');
      setIsLoadingAllotModal(true);
      try {
        const res = await getAllotmentTransferDetailsAction(col.referenceNo);
        setAllotmentDetail(res);
      } catch (e) {
        console.error('Failed to load allotment modal:', e);
      } finally {
        setIsLoadingAllotModal(false);
      }
    }
  };

  const handleSearchAudit = async (overrideSn?: string) => {
    const trimmed = (overrideSn ?? snSearch).trim();
    if (!trimmed) return;
    setIsSearchingAudit(true);
    setAuditError(null);
    try {
      const res = await searchDeviceJourney(trimmed);
      setAuditResult(res);
    } catch (err: any) {
      setAuditError(err?.message || 'Failed to query device custody history.');
    } finally {
      setIsSearchingAudit(false);
    }
  };

  const kpiStats = useMemo(() => {
    const totalUnits = summaries.reduce((acc, s) => acc + s.total_units, 0);
    const totalAccessories = summaries.reduce((acc, s) => acc + s.accessories_count, 0);
    const sales30d = summaries.reduce((acc, s) => acc + s.sales_rate_30d, 0);
    const criticalBranches = summaries.filter(
      (s) => s.replenishment_status === 'CRITICAL'
    ).length;
    const lowStockBranches = summaries.filter(
      (s) => s.replenishment_status === 'LOW_STOCK'
    ).length;

    return {
      totalUnits,
      totalAccessories,
      sales30d,
      criticalBranches,
      lowStockBranches,
    };
  }, [summaries]);

  const movedRowsCount = useMemo(() => {
    return (sheetData?.rows || []).filter((r) => r.hasMovementInWindow).length;
  }, [sheetData]);

  const filteredRows = useMemo(() => {
    const rows = sheetData?.rows || [];
    const q = skuSearch.trim().toLowerCase();
    return rows.filter((r) => {
      if (movedOnlyFilter && !r.hasMovementInWindow) return false;
      if (categoryFilter !== 'ALL' && r.category !== categoryFilter) return false;
      if (!q) return true;
      return r.sku.toLowerCase().includes(q) || r.label.toLowerCase().includes(q);
    });
  }, [sheetData, movedOnlyFilter, categoryFilter, skuSearch]);

  const filteredModalDevices = useMemo(() => {
    const list = allotmentDetail?.devices || [];
    const q = modalSnQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (d) =>
        d.sn.toLowerCase().includes(q) ||
        (d.paygo_no && d.paygo_no.toLowerCase().includes(q)) ||
        d.sku.toLowerCase().includes(q) ||
        d.label.toLowerCase().includes(q)
    );
  }, [allotmentDetail, modalSnQuery]);

  const isAuditNotFound =
    auditResult &&
    !auditResult.sale &&
    (!auditResult.transfers || auditResult.transfers.length === 0);

  // Click & Drag-to-Scroll Event Handlers
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    // Only drag on left click and ignore clicks on inputs/buttons
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('input, button, select, a')) return;

    const el = tableContainerRef.current;
    if (!el) return;

    setIsDragging(true);
    hasDraggedRef.current = false;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    const el = tableContainerRef.current;
    if (!el) return;

    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;

    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      hasDraggedRef.current = true;
    }

    el.scrollLeft = dragStartRef.current.scrollLeft - dx;
    el.scrollTop = dragStartRef.current.scrollTop - dy;
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  return (
    <div className="space-y-5">
      {/* ── Top 4-Card KPI Statistics Strip ───────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">Network Branch Stock</div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900 tabular-nums">
              {isLoadingKpis ? '—' : kpiStats.totalUnits.toLocaleString()}
            </span>
            <span className="text-xs font-medium text-slate-500">SHS units</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Across {summaries.length} active branches
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">
            Accessories & Panels in Custody
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900 tabular-nums">
              {isLoadingKpis ? '—' : kpiStats.totalAccessories.toLocaleString()}
            </span>
            <span className="text-xs font-medium text-slate-500">pieces</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Net of combo-bundle customer sales
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">30-Day Verified Sales</div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900 tabular-nums">
              {isLoadingKpis ? '—' : kpiStats.sales30d.toLocaleString()}
            </span>
            <span className="text-xs font-medium text-slate-500">paid combos</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Excludes pending down-payment orders
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
          <div className="text-xs font-medium text-slate-500">
            Branches Needing Replenishment
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900 tabular-nums">
              {isLoadingKpis ? '—' : kpiStats.criticalBranches}
            </span>
            <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-red-100 text-red-700">
              Critical
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {kpiStats.lowStockBranches} low stock • {unrecordedOutboundsCount} pending HQ outbounds
          </p>
        </div>
      </div>

      {/* ── Compact Daily & Weekly Stock Movement Spreadsheet ─── */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
        {/* Compact Single-Line Controls Bar Grouped by Proximity */}
        <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50/50">
          <div className="flex items-center justify-between gap-3 overflow-x-auto no-scrollbar">
            {/* Sheet Title */}
            <div className="flex items-center gap-2 shrink-0">
              <span className="h-8 w-8 inline-flex items-center justify-center bg-white rounded-lg border border-slate-200 text-slate-900 shadow-2xs shrink-0">
                <FileSpreadsheet className="w-4 h-4" />
              </span>
              <h1 className="text-sm font-bold text-slate-900 whitespace-nowrap">
                Stock Movement Audit Sheet
              </h1>
            </div>

            {/* Unified Single-Line Filter Toolbar (Grouped by Proximity) */}
            <div className="flex items-center gap-1.5 shrink-0">
              {/* PROXIMITY GROUP 1: Scope & Time Filters (Branch + Daily/Weekly + Date) */}
              <div className="flex items-center gap-1.5 bg-slate-100/80 p-1 rounded-xl border border-slate-200/80">
                {/* Branch Selector */}
                <select
                  value={selectedBranch}
                  onChange={(e) => handleBranchChange(e.target.value)}
                  aria-label="Select branch for stock audit spreadsheet"
                  className="h-7 px-2 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 cursor-pointer"
                >
                  {summaries.map((s) => (
                    <option key={s.branch} value={s.branch}>
                      {s.branch} ({s.total_units} SHS)
                    </option>
                  ))}
                  <option value="ALL">All Branches</option>
                </select>

                {/* Daily / Weekly Mode Toggle */}
                <div className="h-7 flex items-center bg-slate-200/80 p-0.5 rounded-lg border border-slate-300/60">
                  <button
                    type="button"
                    onClick={() => handleModeChange('DAILY')}
                    className={`h-full px-2 text-xs font-semibold rounded-md transition cursor-pointer ${
                      auditMode === 'DAILY'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Daily
                  </button>
                  <button
                    type="button"
                    onClick={() => handleModeChange('WEEKLY')}
                    className={`h-full px-2 text-xs font-semibold rounded-md transition cursor-pointer ${
                      auditMode === 'WEEKLY'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Weekly
                  </button>
                </div>

                {/* Prev / Date / Next Active Date Stepper */}
                <div className="h-7 inline-flex items-center bg-white border border-slate-300 rounded-lg px-0.5 shadow-2xs">
                  <button
                    type="button"
                    onClick={handleStepOlderDate}
                    disabled={!canStepOlder || isLoadingSheet}
                    title="Previous active date with recorded movements"
                    aria-label="Previous active date"
                    className="h-6 px-1.5 inline-flex items-center gap-0.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-md disabled:opacity-35 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Prev</span>
                  </button>

                  <div className="flex items-center gap-1 px-1.5 border-l border-r border-slate-200">
                    <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                    <input
                      type="date"
                      value={targetDate}
                      onChange={(e) => handleDateChange(e.target.value)}
                      aria-label="Select audit date"
                      className="bg-transparent text-xs font-mono font-bold text-slate-900 focus:outline-none cursor-pointer"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={handleStepNewerDate}
                    disabled={!canStepNewer || isLoadingSheet}
                    title="Next active date with recorded movements"
                    aria-label="Next active date"
                    className="h-6 px-1.5 inline-flex items-center gap-0.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-md disabled:opacity-35 cursor-pointer"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* PROXIMITY GROUP 2: Product & Row Filters (SKU Search + Category + Moved Only) */}
              <div className="flex items-center gap-1.5 bg-slate-100/80 p-1 rounded-xl border border-slate-200/80">
                {/* SKU Search */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={skuSearch}
                    onChange={(e) => setSkuSearch(e.target.value)}
                    placeholder="Search SKU..."
                    aria-label="Filter spreadsheet rows by SKU"
                    className="h-7 w-32 pl-7 pr-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>

                {/* Category Filter */}
                <div className="h-7 flex items-center bg-slate-200/80 p-0.5 rounded-lg border border-slate-300/60">
                  {(
                    [
                      { id: 'ALL', label: 'All' },
                      { id: 'SHS', label: 'SHS' },
                      { id: 'ACCESSORY', label: 'Acc' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCategoryFilter(tab.id)}
                      className={`h-full px-2 text-xs font-semibold rounded-md transition cursor-pointer ${
                        categoryFilter === tab.id
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Moved Today Only Toggle */}
                <button
                  type="button"
                  onClick={() => setMovedOnlyFilter((prev) => !prev)}
                  className={`h-7 px-2.5 rounded-lg text-xs font-semibold border transition cursor-pointer tabular-nums whitespace-nowrap ${
                    movedOnlyFilter
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                  }`}
                >
                  {movedOnlyFilter
                    ? `Moved Only (${movedRowsCount})`
                    : `Moved Only (${movedRowsCount})`}
                </button>
              </div>

              {/* Refresh Action */}
              <button
                type="button"
                onClick={() => {
                  loadKpis();
                  loadMovementSheet(selectedBranch, auditMode, targetDate);
                }}
                disabled={isLoadingSheet}
                title="Refresh audit sheet"
                aria-label="Refresh audit sheet"
                className="h-9 w-9 inline-flex items-center justify-center bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-xl transition cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isLoadingSheet ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          </div>
        </div>

        {/* Compact Excel Matrix Body with Frozen Left & Right Columns */}
        {isLoadingSheet ? (
          <div className="p-6 space-y-2">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="h-7 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : !sheetData || filteredRows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 space-y-2">
            <p>No stock rows match your current filter on this date.</p>
            {movedOnlyFilter && (
              <button
                type="button"
                onClick={() => setMovedOnlyFilter(false)}
                className="px-3 py-1 bg-slate-900 text-white rounded-md text-xs font-semibold cursor-pointer"
              >
                Show All Branch Stock ({sheetData?.rows.length ?? 0} SKUs)
              </button>
            )}
          </div>
        ) : (
          <div
            ref={tableContainerRef}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            className={`overflow-x-auto max-h-[560px] scrollbar-thin select-none ${
              isDragging ? 'cursor-grabbing select-none' : 'cursor-grab'
            }`}
          >
            <table className="w-full text-left border-collapse text-[11px] leading-tight select-none">
              <thead className="sticky top-0 z-30">
                {/* Compact Column Header Row */}
                <tr className="bg-slate-100 text-slate-700 font-semibold border-b border-slate-300">
                  {/* Frozen Left 1: SKU */}
                  <th className="py-2 px-2.5 w-[180px] min-w-[180px] max-w-[180px] sticky left-0 z-30 bg-slate-100 border-r border-slate-300">
                    <div className="text-slate-900 font-bold">Product / SKU</div>
                    <div className="text-[10px] font-normal text-slate-500">
                      {filteredRows.length} items shown
                    </div>
                  </th>

                  {/* Frozen Left 2: Opening Balance */}
                  <th className="py-2 px-2 w-[92px] min-w-[92px] max-w-[92px] sticky left-[180px] z-30 bg-slate-100 border-r-2 border-slate-300 text-right">
                    <div className="text-slate-900 font-bold">Opening</div>
                    <div className="text-[9px] font-normal text-slate-500">
                      SCR | Field
                    </div>
                  </th>

                  {/* Scrollable Middle: Movement & Sale Columns */}
                  {sheetData.columns.length === 0 ? (
                    <th className="py-2 px-4 text-center text-slate-400 font-normal border-r border-slate-200 min-w-[180px] bg-slate-50">
                      No movements on {formatDdMmYyyy(sheetData.endDate)}
                    </th>
                  ) : (
                    sheetData.columns.map((col) => {
                      const isSale = col.type === 'SALE';
                      const isHq = col.type === 'HQ_INBOUND';
                      return (
                        <th
                          key={col.id}
                          onClick={() => handleColumnHeaderClick(col)}
                          title={`Click to view full details for ${col.headerLabel} (${col.referenceNo})`}
                          className={`py-1.5 px-2 min-w-[98px] max-w-[118px] border-r border-slate-200 align-top cursor-pointer transition-colors ${
                            isSale
                              ? 'bg-rose-50 hover:bg-rose-100/80 text-rose-950'
                              : isHq
                              ? 'bg-emerald-50 hover:bg-emerald-100/80 text-emerald-950'
                              : 'bg-indigo-50/80 hover:bg-indigo-100/80 text-indigo-950'
                          }`}
                        >
                          <div className="font-mono font-bold text-[10px] leading-tight truncate">
                            {col.headerLabel}
                          </div>
                          <div className="text-[9px] font-normal text-slate-500 truncate mt-0.5 flex items-center justify-between gap-1">
                            <span className="truncate">{col.referenceNo}</span>
                            <span className="text-indigo-600 font-bold shrink-0">↗</span>
                          </div>
                        </th>
                      );
                    })
                  )}

                  {/* Frozen Right 1: SCR Closing */}
                  <th className="py-2 px-2 w-[68px] min-w-[68px] max-w-[68px] sticky right-[156px] z-30 bg-emerald-50 border-l-2 border-r border-slate-300 text-right text-emerald-950">
                    <div className="font-bold">SCR</div>
                    <div className="text-[9px] font-normal text-emerald-700">
                      Store
                    </div>
                  </th>

                  {/* Frozen Right 2: With TSE & DSA */}
                  <th className="py-2 px-2 w-[80px] min-w-[80px] max-w-[80px] sticky right-[76px] z-30 bg-blue-50 border-r border-slate-300 text-right text-blue-950">
                    <div className="font-bold">TSE/DSA</div>
                    <div className="text-[9px] font-normal text-blue-700">
                      In Field
                    </div>
                  </th>

                  {/* Frozen Right 3: Total Branch Closing */}
                  <th className="py-2 px-2 w-[76px] min-w-[76px] max-w-[76px] sticky right-0 z-30 bg-slate-200 text-right text-slate-900">
                    <div className="font-bold">Closing</div>
                    <div className="text-[9px] font-normal text-slate-600">
                      Branch
                    </div>
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-200 text-slate-800">
                {filteredRows.map((row) => (
                  <tr
                    key={row.sku}
                    className={`hover:bg-slate-50 transition-colors ${
                      row.hasMovementInWindow ? 'bg-white' : 'bg-slate-50/30'
                    }`}
                  >
                    {/* Frozen Left 1: SKU */}
                    <td
                      title={`${row.label} (${row.sku})`}
                      className="py-1.5 px-2.5 w-[180px] min-w-[180px] max-w-[180px] sticky left-0 z-10 bg-white border-r border-slate-200"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-slate-900 truncate">
                          {row.label.replace(/^Bluetti\s+/i, '')}
                        </span>
                        <span
                          className={`rounded px-1 py-0.2 text-[9px] font-bold shrink-0 ${
                            row.category === 'SHS'
                              ? 'bg-slate-900 text-white'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {row.category === 'SHS' ? 'SHS' : 'ACC'}
                        </span>
                      </div>
                      <div className="font-mono text-[9px] text-slate-400 truncate">
                        {row.sku}
                      </div>
                    </td>

                    {/* Frozen Left 2: Opening Balance */}
                    <td className="py-1.5 px-2 w-[92px] min-w-[92px] max-w-[92px] sticky left-[180px] z-10 bg-slate-50 border-r-2 border-slate-300 text-right tabular-nums">
                      <div className="font-bold text-slate-900">
                        {row.branch_opening_total.toLocaleString()}
                      </div>
                      <div className="text-[9px] text-slate-500 font-mono">
                        {row.scr_opening} | {row.field_opening}
                      </div>
                    </td>

                    {/* Scrollable Middle: Signed Numbers Only */}
                    {sheetData.columns.length === 0 ? (
                      <td className="py-1.5 px-2 text-center text-slate-300 border-r border-slate-200">
                        ·
                      </td>
                    ) : (
                      sheetData.columns.map((col) => {
                        const qty = row.eventQuantities[col.id] || 0;
                        if (qty === 0) {
                          return (
                            <td
                              key={col.id}
                              className="py-1.5 px-1.5 text-center text-slate-300 border-r border-slate-100 tabular-nums"
                            >
                              ·
                            </td>
                          );
                        }

                        if (col.type === 'SALE') {
                          return (
                            <td
                              key={col.id}
                              onClick={() => handleColumnHeaderClick(col)}
                              title={`${col.headerLabel}: Sold ${qty} (${col.subLabel})`}
                              className="py-1.5 px-2 text-right border-r border-slate-200 bg-rose-50/70 hover:bg-rose-100 font-mono font-bold text-rose-700 tabular-nums cursor-pointer"
                            >
                              -{qty}
                            </td>
                          );
                        }

                        if (col.type === 'HQ_INBOUND') {
                          return (
                            <td
                              key={col.id}
                              onClick={() => handleColumnHeaderClick(col)}
                              title={`${col.headerLabel}: +${qty} received from HQ`}
                              className="py-1.5 px-2 text-right border-r border-slate-200 bg-emerald-50/70 hover:bg-emerald-100 font-mono font-bold text-emerald-700 tabular-nums cursor-pointer"
                            >
                              +{qty}
                            </td>
                          );
                        }

                        return (
                          <td
                            key={col.id}
                            onClick={() => handleColumnHeaderClick(col)}
                            title={`${col.headerLabel}: ${qty} deducted from SCR → added to ${
                              col.type === 'SENT_TO_TSE' ? 'TSE' : 'DSA'
                            }`}
                            className="py-1.5 px-2 text-right border-r border-slate-200 bg-indigo-50/60 hover:bg-indigo-100 font-mono font-bold text-indigo-700 tabular-nums cursor-pointer"
                          >
                            -{qty}
                          </td>
                        );
                      })
                    )}

                    {/* Frozen Right 1: SCR Closing */}
                    <td className="py-1.5 px-2 w-[68px] min-w-[68px] max-w-[68px] sticky right-[156px] z-10 bg-emerald-50/90 border-l-2 border-r border-slate-300 text-right font-bold text-emerald-900 tabular-nums">
                      {row.scr_closing.toLocaleString()}
                    </td>

                    {/* Frozen Right 2: TSE & DSA Closing */}
                    <td
                      title={`With TSE: ${row.tse_closing} • With DSA: ${row.dsa_closing}`}
                      className="py-1.5 px-2 w-[80px] min-w-[80px] max-w-[80px] sticky right-[76px] z-10 bg-blue-50/90 border-r border-slate-300 text-right tabular-nums"
                    >
                      <div className="font-bold text-blue-900">
                        {row.field_closing.toLocaleString()}
                      </div>
                      <div className="text-[9px] text-blue-700 font-mono">
                        T:{row.tse_closing} D:{row.dsa_closing}
                      </div>
                    </td>

                    {/* Frozen Right 3: Total Branch Closing */}
                    <td className="py-1.5 px-2 w-[76px] min-w-[76px] max-w-[76px] sticky right-0 z-10 bg-slate-100 text-right font-bold text-slate-900 tabular-nums">
                      {row.branch_closing_total.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>

              {/* Compact Summary Footer */}
              <tfoot className="sticky bottom-0 z-30 bg-slate-900 text-white font-bold text-[11px] border-t-2 border-slate-800 tabular-nums">
                <tr>
                  <td className="py-2 px-2.5 sticky left-0 z-30 bg-slate-900 border-r border-slate-700">
                    Total SHS Units
                  </td>
                  <td className="py-2 px-2 sticky left-[180px] z-30 bg-slate-900 border-r-2 border-slate-700 text-right">
                    <div>{sheetData.totals.branch_opening_shs.toLocaleString()}</div>
                    <div className="text-[9px] font-normal text-slate-400 font-mono">
                      {sheetData.totals.scr_opening_shs}|{sheetData.totals.field_opening_shs}
                    </div>
                  </td>
                  <td
                    colSpan={Math.max(1, sheetData.columns.length)}
                    className="py-2 px-3 text-center border-r border-slate-700 text-slate-300 font-normal text-[10px]"
                  >
                    Click any column header above to inspect serial numbers & accessories
                  </td>
                  <td className="py-2 px-2 sticky right-[156px] z-30 bg-slate-900 border-l-2 border-r border-slate-700 text-right text-emerald-300">
                    {sheetData.totals.scr_closing_shs.toLocaleString()}
                  </td>
                  <td className="py-2 px-2 sticky right-[76px] z-30 bg-slate-900 border-r border-slate-700 text-right text-blue-300">
                    <div>{sheetData.totals.field_closing_shs.toLocaleString()}</div>
                    <div className="text-[9px] font-normal text-slate-400 font-mono">
                      T:{sheetData.totals.tse_closing_shs} D:{sheetData.totals.dsa_closing_shs}
                    </div>
                  </td>
                  <td className="py-2 px-2 sticky right-0 z-30 bg-slate-950 text-right text-white">
                    {sheetData.totals.branch_closing_shs.toLocaleString()}
                  </td>
                </tr>

                <tr className="border-t border-slate-800 bg-slate-800 text-slate-200">
                  <td className="py-1.5 px-2.5 sticky left-0 z-30 bg-slate-800 border-r border-slate-700">
                    Total Accessories
                  </td>
                  <td className="py-1.5 px-2 sticky left-[180px] z-30 bg-slate-800 border-r-2 border-slate-700 text-right">
                    {sheetData.totals.branch_opening_acc.toLocaleString()}
                  </td>
                  <td
                    colSpan={Math.max(1, sheetData.columns.length)}
                    className="py-1.5 px-3 text-center border-r border-slate-700 text-slate-400 font-normal text-[10px]"
                  >
                    Combo accessories deducted automatically on Sold_ORDER columns
                  </td>
                  <td className="py-1.5 px-2 sticky right-[156px] z-30 bg-slate-800 border-l-2 border-r border-slate-700 text-right text-emerald-300">
                    {sheetData.totals.scr_closing_acc.toLocaleString()}
                  </td>
                  <td className="py-1.5 px-2 sticky right-[76px] z-30 bg-slate-800 border-r border-slate-700 text-right text-blue-300">
                    {sheetData.totals.field_closing_acc.toLocaleString()}
                  </td>
                  <td className="py-1.5 px-2 sticky right-0 z-30 bg-slate-900 text-right text-white">
                    {sheetData.totals.branch_closing_acc.toLocaleString()}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* ── Serial Number Lifecycle & Custody Audit ───────────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
        <div className="flex items-center gap-2.5 mb-3.5">
          <ShieldCheck className="w-5 h-5 text-slate-800" />
          <h2 className="text-base font-semibold text-slate-900">
            Device Lifecycle & Custody Audit
          </h2>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSearchAudit();
          }}
          className="relative flex flex-col sm:flex-row gap-2.5 max-w-xl mb-4"
        >
          <input
            id="shs-serial-audit-input"
            type="text"
            aria-label="PayGo Serial Number"
            placeholder="e.g. 2331000249643 or E-602023061101072"
            value={snSearch}
            onChange={(e) => setSnSearch(e.target.value)}
            className="flex-1 px-3.5 py-2 border border-slate-300 bg-white rounded-lg text-sm text-slate-900 font-mono placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900"
          />
          <button
            type="submit"
            disabled={isSearchingAudit || !snSearch.trim()}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {isSearchingAudit ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Search className="w-4 h-4" />
            )}
            Audit Serial
          </button>
        </form>

        {auditError && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700 flex items-center gap-2.5 mb-4"
          >
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{auditError}</span>
          </div>
        )}

        {auditResult && (
          <div className="bg-slate-50 rounded-xl p-5 border border-slate-200 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3.5">
              <div>
                <span className="text-xs font-medium uppercase tracking-wider text-slate-500">
                  Audited Serial Number
                </span>
                <h3 className="text-base font-bold text-slate-900 font-mono mt-0.5">
                  {auditResult.serialNumber}
                </h3>
              </div>

              {isAuditNotFound ? (
                <span className="rounded-full px-3 py-1 text-xs font-semibold bg-red-100 text-red-700 self-start sm:self-auto">
                  Serial Not Found in SHS Ledger
                </span>
              ) : auditResult.isPaidSale ? (
                <span className="rounded-full px-3 py-1 text-xs font-semibold bg-emerald-100 text-emerald-700 self-start sm:self-auto">
                  Confirmed Paid Sale (Left DSA Custody)
                </span>
              ) : auditResult.isPendingPayment ? (
                <span className="rounded-full px-3 py-1 text-xs font-semibold bg-amber-100 text-amber-700 self-start sm:self-auto">
                  Pending Down Payment (Still in DSA Custody)
                </span>
              ) : (
                <span className="rounded-full px-3 py-1 text-xs font-semibold bg-blue-100 text-blue-700 self-start sm:self-auto">
                  In Active Branch Custody
                </span>
              )}
            </div>

            {isAuditNotFound ? (
              <div className="bg-white border border-slate-200 rounded-xl p-4 text-sm text-slate-600">
                <p className="font-semibold text-slate-900">
                  No transfer or sale records match &ldquo;{auditResult.serialNumber}&rdquo;.
                </p>
              </div>
            ) : (
              <>
                {auditResult.transfers.length > 0 ? (
                  <div className="space-y-2.5">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Custodial Transfer History ({auditResult.transfers.length})
                    </h4>
                    <div className="space-y-2">
                      {auditResult.transfers.map((t: any, idx: number) => (
                        <div
                          key={idx}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs bg-white p-3.5 rounded-xl border border-slate-200"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-slate-900">
                                {t.allotNo}
                              </span>
                              <span className="text-slate-500 tabular-nums">
                                {formatDate(t.allotTime)}
                              </span>
                              {t.sku && (
                                <span className="font-mono bg-slate-100 text-slate-700 px-2 py-0.5 rounded">
                                  {t.sku}
                                </span>
                              )}
                            </div>
                            <div className="text-slate-700 mt-1">
                              <span className="font-medium">{t.sender}</span> →{' '}
                              <span className="font-medium">{t.receiver}</span>
                            </div>
                          </div>
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700 self-start sm:self-auto">
                            {t.status || 'Recorded'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    No transfer movements recorded prior to sale entry.
                  </p>
                )}

                {auditResult.sale && (
                  <div className="pt-3 border-t border-slate-200">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                      Customer Sale Record
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs bg-white p-3.5 rounded-xl border border-slate-200">
                      <div>
                        <span className="text-slate-500 block">Customer</span>
                        <span className="font-semibold text-slate-900 mt-0.5 block">
                          {auditResult.sale.customer_name || 'N/A'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Order Date</span>
                        <span className="font-semibold text-slate-900 mt-0.5 block tabular-nums">
                          {formatDate(auditResult.sale.order_date)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Selling DSA</span>
                        <span className="font-semibold text-slate-900 mt-0.5 block">
                          {auditResult.sale.dsa_name}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Branch</span>
                        <span className="font-semibold text-slate-900 mt-0.5 block">
                          {auditResult.sale.branch}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* ── MODAL 1: Transfer Column Details (SNs & Accessories) ── */}
      <ModalWrapper
        isOpen={Boolean(inspectingAllotNo)}
        onClose={() => {
          setInspectingAllotNo(null);
          setAllotmentDetail(null);
        }}
        maxWidth="max-w-3xl"
      >
        <div className="p-6 space-y-4 max-h-[85vh] overflow-y-auto">
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3.5">
            <div className="flex items-center gap-3">
              <span className="p-2 bg-slate-100 rounded-xl border border-slate-200 text-slate-900">
                <Package className="w-5 h-5" />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-slate-900 font-mono">
                    {inspectingAllotNo}
                  </h3>
                  {allotmentDetail && (
                    <span className="rounded-full bg-indigo-100 text-indigo-800 px-2.5 py-0.5 text-xs font-semibold">
                      {allotmentDetail.status}
                    </span>
                  )}
                </div>
                {allotmentDetail && (
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    {allotmentDetail.formatted_date} •{' '}
                    <strong>{allotmentDetail.sender}</strong> →{' '}
                    <strong>{allotmentDetail.receiver}</strong> (
                    {allotmentDetail.to_branch} Branch)
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setInspectingAllotNo(null);
                setAllotmentDetail(null);
              }}
              aria-label="Close transfer modal"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {isLoadingAllotModal ? (
            <div className="py-10 text-center space-y-2">
              <RefreshCw className="w-5 h-5 animate-spin text-slate-500 mx-auto" />
              <p className="text-xs text-slate-500">
                Loading transfer serial numbers & accessories...
              </p>
            </div>
          ) : !allotmentDetail ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No detailed item records found for {inspectingAllotNo}.
            </div>
          ) : (
            <div className="space-y-4">
              {allotmentDetail.accessories.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                    Accessories & Solar Panels ({allotmentDetail.accessories_count} pcs)
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {allotmentDetail.accessories.map((acc) => (
                      <div
                        key={acc.sku}
                        className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            {acc.label}
                          </div>
                          <div className="font-mono text-[10px] text-slate-500">
                            {acc.sku}
                          </div>
                        </div>
                        <span className="rounded bg-white border border-slate-200 px-2.5 py-1 font-bold text-slate-900 tabular-nums shrink-0">
                          {acc.quantity} pcs
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {allotmentDetail.devices.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Serialized SHS Units ({filteredModalDevices.length} of{' '}
                      {allotmentDetail.devices.length})
                    </h4>
                    {allotmentDetail.devices.length > 5 && (
                      <input
                        type="search"
                        value={modalSnQuery}
                        onChange={(e) => setModalSnQuery(e.target.value)}
                        placeholder="Filter SN..."
                        className="px-2.5 py-1 bg-white border border-slate-300 rounded-md text-xs text-slate-900"
                      />
                    )}
                  </div>
                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-64 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-50 text-slate-500 font-semibold uppercase border-b border-slate-200 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Serial Number (SN)</th>
                          <th className="py-2 px-3">PayGo ID</th>
                          <th className="py-2 px-3">Model</th>
                          <th className="py-2 px-3">SKU</th>
                          <th className="py-2 px-3 text-right">Audit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 bg-white">
                        {filteredModalDevices.map((d, i) => (
                          <tr key={`${d.sn}-${i}`} className="hover:bg-slate-50">
                            <td className="py-1.5 px-3 font-mono font-bold text-slate-900">
                              {d.sn}
                            </td>
                            <td className="py-1.5 px-3 font-mono text-slate-600">
                              {d.paygo_no || '—'}
                            </td>
                            <td className="py-1.5 px-3 font-medium text-slate-900">
                              {d.label}
                            </td>
                            <td className="py-1.5 px-3 font-mono text-slate-500">
                              {d.sku}
                            </td>
                            <td className="py-1.5 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectingAllotNo(null);
                                  setSnSearch(d.sn);
                                  handleSearchAudit(d.sn);
                                }}
                                className="px-2 py-0.5 text-[11px] font-semibold bg-slate-100 hover:bg-slate-900 hover:text-white rounded transition cursor-pointer"
                              >
                                Trace →
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </ModalWrapper>

      {/* ── MODAL 2: Sale Column Details (Sold_ORDER_NUMBER) ──── */}
      <ModalWrapper
        isOpen={Boolean(inspectingOrderNo)}
        onClose={() => {
          setInspectingOrderNo(null);
          setSaleDetail(null);
        }}
        maxWidth="max-w-lg"
      >
        <div className="p-6 space-y-4">
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3.5">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-600">
                Verified Customer Sale
              </span>
              <h3 className="text-base font-bold text-slate-900 font-mono mt-0.5">
                Sold_{inspectingOrderNo}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => {
                setInspectingOrderNo(null);
                setSaleDetail(null);
              }}
              aria-label="Close sale modal"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {isLoadingSaleModal ? (
            <div className="py-8 text-center space-y-2">
              <RefreshCw className="w-5 h-5 animate-spin text-slate-500 mx-auto" />
              <p className="text-xs text-slate-500">Loading sale order breakdown...</p>
            </div>
          ) : !saleDetail ? (
            <div className="py-8 text-center text-xs text-slate-500">
              Sale order details not found.
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <div>
                  <span className="text-slate-500 block">Customer Name</span>
                  <span className="font-bold text-slate-900 mt-0.5 block">
                    {saleDetail.customer_name}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Order Date</span>
                  <span className="font-mono font-bold text-slate-900 mt-0.5 block tabular-nums">
                    {saleDetail.formatted_date}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Selling DSA</span>
                  <Link
                    href={`/shs/${encodeURIComponent(saleDetail.branch)}/${encodeURIComponent(
                      saleDetail.dsa_name
                    )}`}
                    className="font-bold text-indigo-700 hover:underline mt-0.5 block"
                  >
                    {saleDetail.dsa_name} →
                  </Link>
                </div>
                <div>
                  <span className="text-slate-500 block">Serial Number (SN)</span>
                  <span className="font-mono font-bold text-slate-900 mt-0.5 block">
                    {saleDetail.sn || 'Bundle Order'}
                  </span>
                </div>
              </div>

              <div>
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                  Decomposed Items Deducted from Branch ({saleDetail.decomposed_items.length})
                </h4>
                <div className="space-y-1.5">
                  {saleDetail.decomposed_items.map((it) => (
                    <div
                      key={it.sku}
                      className="flex items-center justify-between bg-white border border-slate-200 rounded-lg px-3 py-2"
                    >
                      <div>
                        <div className="font-semibold text-slate-900">{it.label}</div>
                        <div className="font-mono text-[10px] text-slate-500">{it.sku}</div>
                      </div>
                      <span className="rounded bg-rose-100 text-rose-800 px-2 py-0.5 font-mono font-bold tabular-nums">
                        -{it.quantity} {it.category === 'SHS' ? 'SHS' : 'pcs'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </ModalWrapper>
    </div>
  );
}
