'use client';

// ============================================================
// PSMI System — Phase 4: Branch Scan & Dispatch History (/scan/history)
// ============================================================
// Adapted for mobile & desktop:
// - Search bar + 1-tap quick status pills + "Filters" bottom sheet
//   (no cramped 6-select wall on mobile)
// - Progressive-disclosure rows: crisp route + status + count at a glance;
//   tap to inspect serials, accessories, notes & download PDF/Excel slips
// - 1-click Filtered Excel Log Export (3-sheet workbook)
// ============================================================

import { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowRight,
  Download,
  FileText,
  FileSpreadsheet,
  Search,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  X,
  Package,
  ScanBarcode,
} from 'lucide-react';
import {
  getBranchScanHistoryAction,
  type ScanHistoryEntry,
} from '@/actions/shs/scan-history';
import {
  downloadShipmentSlipPdf,
  downloadShipmentSlipExcel,
  downloadFilteredScanLogExcel,
  formatReasonLabel,
} from '@/lib/shs/scan-exports';
import { useUser } from '../../components/user-context';

type QuickTab = 'ALL' | 'IN_TRANSIT' | 'RECEIVED' | 'CLAIMS' | 'ISSUES';

export default function BranchScanHistoryPage() {
  const { canScan } = useUser();
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [isScr, setIsScr] = useState(false);
  const [myLocationId, setMyLocationId] = useState<string | null>(null);
  const [myLocationName, setMyLocationName] = useState<string | null>(null);
  const [locations, setLocations] = useState<Array<{ id: string; name: string; type: string }>>([]);
  const [entries, setEntries] = useState<ScanHistoryEntry[]>([]);

  // Quick search + 1-tap tab
  const [search, setSearch] = useState('');
  const [quickTab, setQuickTab] = useState<QuickTab>('ALL');

  // Detailed filters (managed cleanly in a bottom sheet / modal)
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'SENT_OUT' | 'RECEIVED' | 'CLAIM'>(
    'ALL'
  );
  const [reasonFilter, setReasonFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Expanded row
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getBranchScanHistoryAction();
      if (!res.ok) {
        setError(res.error || 'Failed to load scan history');
        return;
      }
      setIsScr(res.isScr);
      setMyLocationId(res.myLocationId);
      setMyLocationName(res.myLocationName);
      setLocations(res.locations);
      setEntries(res.entries);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // Close filter sheet on Escape
  useEffect(() => {
    if (!filterSheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filterSheetOpen]);

  const counts = useMemo(() => {
    let inTransit = 0;
    let received = 0;
    let claims = 0;
    let issues = 0;
    for (const e of entries) {
      if (e.status === 'IN_TRANSIT') inTransit += 1;
      if (e.status === 'RECEIVED' || e.status === 'APPROVED') received += 1;
      if (e.entryType === 'CLAIM') claims += 1;
      if (e.status === 'DISCREPANCY' || e.status === 'REJECTED') issues += 1;
    }
    return { all: entries.length, inTransit, received, claims, issues };
  }, [entries]);

  const advancedFilterCount = useMemo(() => {
    let n = 0;
    if (!isScr && branchFilter !== 'ALL') n += 1;
    if (directionFilter !== 'ALL') n += 1;
    if (reasonFilter !== 'ALL') n += 1;
    if (statusFilter !== 'ALL') n += 1;
    if (dateFrom) n += 1;
    if (dateTo) n += 1;
    return n;
  }, [isScr, branchFilter, directionFilter, reasonFilter, statusFilter, dateFrom, dateTo]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
    const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;

    return entries.filter((e) => {
      // Quick tab
      if (quickTab === 'IN_TRANSIT' && e.status !== 'IN_TRANSIT') return false;
      if (quickTab === 'RECEIVED' && e.status !== 'RECEIVED' && e.status !== 'APPROVED') return false;
      if (quickTab === 'CLAIMS' && e.entryType !== 'CLAIM') return false;
      if (quickTab === 'ISSUES' && e.status !== 'DISCREPANCY' && e.status !== 'REJECTED') {
        return false;
      }

      // Branch filter (Admin/HQ)
      if (!isScr && branchFilter !== 'ALL') {
        if (e.fromLocationId !== branchFilter && e.toLocationId !== branchFilter) return false;
      }

      // Direction filter
      if (directionFilter === 'CLAIM' && e.entryType !== 'CLAIM') return false;
      if (directionFilter === 'SENT_OUT') {
        if (e.entryType !== 'SHIPMENT') return false;
        if (myLocationId && e.fromLocationId !== myLocationId) return false;
        if (!myLocationId && branchFilter !== 'ALL' && e.fromLocationId !== branchFilter) return false;
      }
      if (directionFilter === 'RECEIVED') {
        if (e.entryType !== 'SHIPMENT') return false;
        if (myLocationId && e.toLocationId !== myLocationId) return false;
        if (!myLocationId && branchFilter !== 'ALL' && e.toLocationId !== branchFilter) return false;
      }

      // Reason & Status
      if (reasonFilter !== 'ALL' && e.reason !== reasonFilter) return false;
      if (statusFilter !== 'ALL' && e.status !== statusFilter) return false;

      // Date range
      const ts = new Date(e.timestamp).getTime();
      if (fromMs !== null && ts < fromMs) return false;
      if (toMs !== null && ts > toMs) return false;

      // Search
      if (q) {
        const hay = [
          e.trackingNumber,
          e.fromLocationName,
          e.toLocationName,
          e.scrName,
          e.receivedByName || '',
          e.linkedOrderNo || '',
          e.customerName || '',
          e.notes || '',
          ...e.serials,
          ...e.accessories.map((a) => a.sku),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [
    entries,
    quickTab,
    isScr,
    branchFilter,
    directionFilter,
    reasonFilter,
    statusFilter,
    dateFrom,
    dateTo,
    search,
    myLocationId,
  ]);

  const clearAllFilters = () => {
    setSearch('');
    setQuickTab('ALL');
    setBranchFilter('ALL');
    setDirectionFilter('ALL');
    setReasonFilter('ALL');
    setStatusFilter('ALL');
    setDateFrom('');
    setDateTo('');
  };

  const handleExportLog = async () => {
    if (filteredEntries.length === 0) return;
    setExporting(true);
    try {
      await downloadFilteredScanLogExcel(filteredEntries);
    } finally {
      setExporting(false);
    }
  };

  const statusPill = (status: ScanHistoryEntry['status']) => {
    switch (status) {
      case 'RECEIVED':
      case 'APPROVED':
        return { label: status === 'APPROVED' ? 'Approved' : 'Received', cls: 'bg-emerald-100 text-emerald-800' };
      case 'IN_TRANSIT':
        return { label: 'In Transit', cls: 'bg-blue-100 text-blue-800' };
      case 'DISCREPANCY':
        return { label: 'Discrepancy', cls: 'bg-red-100 text-red-800' };
      case 'REJECTED':
        return { label: 'Rejected', cls: 'bg-red-100 text-red-800' };
      case 'PENDING_CLAIM':
        return { label: 'Pending Claim', cls: 'bg-amber-100 text-amber-800' };
      default:
        return { label: status, cls: 'bg-slate-100 text-slate-700' };
    }
  };

  const formatShortDate = (iso: string) =>
    new Date(iso).toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });

  return (
    <div className="w-full max-w-5xl mx-auto space-y-4 pb-14 apple-page-forward">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {canScan && (
            <Link
              href="/scan"
              className="w-10 h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center shrink-0 active:scale-95 transition"
              aria-label="Back to Branch Scan"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
          )}
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 truncate">
              {isScr && myLocationName ? `${myLocationName} History` : 'Scan History'}
            </h1>
            <p className="text-xs text-slate-500 truncate">
              Dispatches, receipts &amp; stock claims
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={exporting || filteredEntries.length === 0}
            onClick={handleExportLog}
            className="h-10 px-3 sm:px-3.5 text-xs font-bold rounded-xl bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">
              {exporting ? 'Exporting...' : `Export Excel (${filteredEntries.length})`}
            </span>
            <span className="sm:hidden">Export</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={loadHistory}
            className="w-10 h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center cursor-pointer disabled:opacity-50"
            aria-label="Refresh history"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Unified Search + Filter Sheet Trigger */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search serial, ref #, order #, branch..."
            className="w-full h-11 text-sm pl-10 pr-8 rounded-xl border border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 shadow-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setFilterSheetOpen(true)}
          className={`h-11 px-3.5 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition ${
            advancedFilterCount > 0
              ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <SlidersHorizontal className="w-4 h-4 shrink-0" />
          <span>Filters</span>
          {advancedFilterCount > 0 && (
            <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[10px] font-bold flex items-center justify-center">
              {advancedFilterCount}
            </span>
          )}
        </button>
      </div>

      {/* 1-Tap Horizontal Quick-Filter Pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-thin">
        {(
          [
            { id: 'ALL', label: 'All', count: counts.all },
            { id: 'IN_TRANSIT', label: 'In Transit', count: counts.inTransit },
            { id: 'RECEIVED', label: 'Received', count: counts.received },
            { id: 'CLAIMS', label: 'Claims', count: counts.claims },
            ...(counts.issues > 0
              ? [{ id: 'ISSUES', label: 'Issues', count: counts.issues }]
              : []),
          ] as Array<{ id: QuickTab; label: string; count: number }>
        ).map((tab) => {
          const active = quickTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setQuickTab(tab.id)}
              className={`h-9 px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer ${
                active
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`text-[11px] tabular-nums ${
                  active ? 'text-slate-300' : 'text-slate-400'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Error */}
      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
          {error}
        </div>
      )}

      {/* History List */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        {loading ? (
          /* Skeleton Rows */
          <div className="divide-y divide-slate-100">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="h-4 w-44 skeleton" />
                  <div className="h-5 w-20 rounded-full skeleton" />
                </div>
                <div className="h-3 w-64 skeleton" />
                <div className="h-3 w-36 skeleton" />
              </div>
            ))}
          </div>
        ) : filteredEntries.length === 0 ? (
          /* Actionable Empty State */
          <div className="py-12 px-5 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
              <ScanBarcode className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-bold text-slate-900">
                {entries.length === 0 ? 'No branch scans recorded yet' : 'No matching scan records'}
              </p>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                {entries.length === 0
                  ? 'Dispatches, incoming receipts, and stock claims from Branch Scan will appear here automatically.'
                  : 'Try adjusting your search or clearing the active filters.'}
              </p>
            </div>
            {entries.length === 0 ? (
              canScan ? (
                <Link
                  href="/scan"
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold"
                >
                  Open Branch Scan <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              ) : null
            ) : (
              <button
                type="button"
                onClick={clearAllFilters}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Clear All Filters
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredEntries.map((entry) => {
              const isExpanded = expandedId === entry.id;
              const pill = statusPill(entry.status);
              const accTotal = entry.accessories.reduce((s, a) => s + a.sent_qty, 0);

              return (
                <div key={entry.id} className="transition-colors hover:bg-slate-50/60">
                  {/* Primary Row — Clean, Scannable Mobile & Desktop Hierarchy */}
                  <div className="p-4 flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                      className="flex-1 text-left min-w-0 space-y-1.5 cursor-pointer"
                    >
                      {/* Line 1: Route + Status */}
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-bold text-slate-900 truncate flex items-center gap-1.5 min-w-0">
                          <span className="truncate">{entry.fromLocationName}</span>
                          <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">{entry.toLocationName}</span>
                        </p>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${pill.cls}`}
                        >
                          {pill.label}
                        </span>
                      </div>

                      {/* Line 2: Ref + Reason + Counts */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                        <span className="font-mono font-semibold text-slate-800">
                          {entry.trackingNumber}
                        </span>
                        <span className="text-slate-300">•</span>
                        <span>{formatReasonLabel(entry.reason)}</span>
                        <span className="text-slate-300">•</span>
                        <span className="font-semibold text-slate-800 tabular-nums">
                          {entry.serials.length} unit{entry.serials.length === 1 ? '' : 's'}
                          {accTotal > 0 ? `, ${accTotal} acc.` : ''}
                        </span>
                      </div>

                      {/* Line 3: Staff + Timestamp + Order # */}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                        <span>{entry.scrName}</span>
                        <span className="text-slate-300">•</span>
                        <span>{formatShortDate(entry.timestamp)}</span>
                        {entry.linkedOrderNo && (
                          <>
                            <span className="text-slate-300">•</span>
                            <span className="font-mono font-semibold text-indigo-700">
                              Order {entry.linkedOrderNo}
                            </span>
                          </>
                        )}
                      </div>
                    </button>

                    {/* Desktop Quick Slip Actions + Chevron */}
                    <div className="flex items-center gap-1 shrink-0 pt-0.5">
                      <button
                        type="button"
                        onClick={() => downloadShipmentSlipPdf(entry)}
                        className="hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
                        title="Download PDF Slip"
                      >
                        <FileText className="w-3.5 h-3.5 text-red-600" />
                        PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadShipmentSlipExcel(entry)}
                        className="hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer"
                        title="Download Excel Slip"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                        Excel
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                        className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                        aria-label={isExpanded ? 'Collapse details' : 'Expand details'}
                      >
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Progressive Disclosure Drawer */}
                  {isExpanded && (
                    <div className="px-4 pb-4 pt-2 border-t border-slate-100 bg-slate-50/50 space-y-3.5 text-xs">
                      {/* Metadata details */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-600">
                        {entry.receivedByName && (
                          <p>
                            Received by:{' '}
                            <strong className="text-slate-900">{entry.receivedByName}</strong>
                            {entry.receivedAt ? ` (${formatShortDate(entry.receivedAt)})` : ''}
                          </p>
                        )}
                        {entry.customerName && (
                          <p>
                            Customer:{' '}
                            <strong className="text-slate-900">{entry.customerName}</strong>
                          </p>
                        )}
                        {entry.notes && (
                          <p className="sm:col-span-2">
                            Notes: <span className="text-slate-800">{entry.notes}</span>
                          </p>
                        )}
                      </div>

                      {/* Serialized Units */}
                      {entry.serials.length > 0 && (
                        <div className="space-y-1.5">
                          <p className="font-semibold text-slate-700">
                            Serialized Units ({entry.serials.length})
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {entry.serials.map((sn) => (
                              <span
                                key={sn}
                                className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-mono text-[11px] text-slate-800 break-all"
                              >
                                {sn}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Accessories */}
                      {entry.accessories.length > 0 && (
                        <div className="space-y-1.5">
                          <p className="font-semibold text-slate-700 flex items-center gap-1">
                            <Package className="w-3.5 h-3.5 text-slate-500" />
                            Accessories ({entry.accessories.length} SKUs)
                          </p>
                          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl bg-white overflow-hidden">
                            {entry.accessories.map((a) => (
                              <div
                                key={a.sku}
                                className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                              >
                                <span className="font-mono font-bold text-slate-900 break-all">
                                  {a.sku}
                                </span>
                                <span className="text-slate-600 tabular-nums">
                                  Sent <strong>{a.sent_qty}</strong> • Recv{' '}
                                  <strong>{a.received_qty ?? 'Pending'}</strong>
                                  {a.discrepancy_qty !== 0 && (
                                    <span className="ml-1.5 text-red-600 font-bold">
                                      ({a.discrepancy_qty > 0 ? `+${a.discrepancy_qty}` : a.discrepancy_qty})
                                    </span>
                                  )}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Touch-Friendly 1-Click Slip Download Bar */}
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => downloadShipmentSlipPdf(entry)}
                          className="h-10 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <FileText className="w-4 h-4 text-red-600 shrink-0" />
                          Download PDF Slip
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadShipmentSlipExcel(entry)}
                          className="h-10 px-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                          Download Excel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ── FILTERS BOTTOM SHEET / MODAL ── */}
      {filterSheetOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setFilterSheetOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="history-filters-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 overflow-hidden apple-page-forward"
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 id="history-filters-title" className="text-base font-bold text-slate-900">
                Filter Scan History
              </h2>
              <button
                type="button"
                onClick={() => setFilterSheetOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                aria-label="Close filters"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
              {!isScr && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Branch
                  </label>
                  <select
                    value={branchFilter}
                    onChange={(e) => setBranchFilter(e.target.value)}
                    className="w-full h-11 text-sm px-3 rounded-xl border border-slate-300 bg-white"
                  >
                    <option value="ALL">All Branches</option>
                    {locations.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Direction
                  </label>
                  <select
                    value={directionFilter}
                    onChange={(e) => setDirectionFilter(e.target.value as any)}
                    className="w-full h-11 text-xs px-3 rounded-xl border border-slate-300 bg-white"
                  >
                    <option value="ALL">All</option>
                    <option value="SENT_OUT">Sent Out</option>
                    <option value="RECEIVED">Received</option>
                    <option value="CLAIM">Claims Only</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Status
                  </label>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="w-full h-11 text-xs px-3 rounded-xl border border-slate-300 bg-white"
                  >
                    <option value="ALL">All</option>
                    <option value="IN_TRANSIT">In Transit</option>
                    <option value="RECEIVED">Received</option>
                    <option value="DISCREPANCY">Discrepancy</option>
                    <option value="PENDING_CLAIM">Pending Claim</option>
                    <option value="APPROVED">Approved</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Reason</label>
                <select
                  value={reasonFilter}
                  onChange={(e) => setReasonFilter(e.target.value)}
                  className="w-full h-11 text-sm px-3 rounded-xl border border-slate-300 bg-white"
                >
                  <option value="ALL">All Reasons</option>
                  <option value="BRANCH_TRANSFER">Transfer to Branch</option>
                  <option value="FAULTY_REPLACEMENT">Customer Replacement</option>
                  <option value="FAULTY_DEFECT">Faulty / Damaged Device</option>
                  <option value="REPOSSESSED">Repossession / Recovery</option>
                  <option value="PENDING_CLAIM">Stock Claim</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    From Date
                  </label>
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="w-full h-11 text-xs px-3 rounded-xl border border-slate-300 bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    To Date
                  </label>
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="w-full h-11 text-xs px-3 rounded-xl border border-slate-300 bg-white"
                  />
                </div>
              </div>
            </div>

            <div className="p-4 border-t border-slate-100 bg-slate-50/70 flex items-center gap-2">
              <button
                type="button"
                onClick={clearAllFilters}
                className="px-4 h-11 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setFilterSheetOpen(false)}
                className="flex-1 h-11 text-sm font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm cursor-pointer"
              >
                Show {filteredEntries.length} Record{filteredEntries.length === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
