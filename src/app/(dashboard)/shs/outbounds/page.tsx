'use client';

// ============================================================
// PSMI System — SHS Branch Outbounds & Records (/shs/outbounds)
// ============================================================

import { useState, useEffect, useMemo, useTransition } from 'react';
import Link from 'next/link';
import {
  Truck,
  Search,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Calendar,
  ShieldAlert,
  Package,
  X,
} from 'lucide-react';
import {
  getBranchOutboundsLogAction,
  getBranchSummaries,
  getAllotmentTransferDetailsAction,
} from '@/actions/shs/integrity-engine';
import {
  approveUnmatchedAllotmentAction,
  previewBulkOutboundsAction,
  bulkApproveOutboundsAction,
  getPassthroughPoolOverviewAction,
  adjustPassthroughPoolAction,
  type PartShortage,
  type BulkOutboundsPreviewResult,
} from '@/actions/shs/reconciliation-bridge';
import type {
  PassthroughPoolBalanceRow,
} from '@/lib/shs/auto-outbound-bridge';
import type {
  BranchOutboundRecord,
  BranchLastOutboundSummary,
  BranchStockSummary,
  AllotmentTransferDetailModalData,
} from '@/lib/types/shs';
import { ModalWrapper } from '../../components/modal-wrapper';
import { useUser } from '../../components/user-context';

const ITEMS_PER_PAGE = 12;

function formatBranchLabel(branch: string): string {
  const clean = String(branch || '').trim();
  if (!clean) return 'Unknown Branch';
  if (clean.toLowerCase() === 'lagos hq') return 'Lagos HQ';
  return `${clean} Branch`;
}

function getStatusBadgeClasses(status: 'HEALTHY' | 'LOW_STOCK' | 'CRITICAL'): string {
  if (status === 'HEALTHY') return 'bg-emerald-100 text-emerald-700';
  if (status === 'LOW_STOCK') return 'bg-amber-100 text-amber-700';
  return 'bg-red-100 text-red-700';
}

export default function ShsBranchOutboundsPage() {
  const { isAdmin } = useUser();
  const [isPending, startTransition] = useTransition();

  const [recordedOutbounds, setRecordedOutbounds] = useState<BranchOutboundRecord[]>([]);
  const [pendingOutbounds, setPendingOutbounds] = useState<BranchOutboundRecord[]>([]);
  const [branchLastSent, setBranchLastSent] = useState<BranchLastOutboundSummary[]>([]);
  const [summaries, setSummaries] = useState<BranchStockSummary[]>([]);
  const [passthroughBalances, setPassthroughBalances] = useState<PassthroughPoolBalanceRow[]>([]);
  const [passthroughReady, setPassthroughReady] = useState(false);
  const [showPassthroughPool, setShowPassthroughPool] = useState(false);
  const [clearingSku, setClearingSku] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Filters & Pagination for Recorded Outbounds (Top Section)
  const [selectedBranch, setSelectedBranch] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [recordedPage, setRecordedPage] = useState(1);

  // Pagination for Pending/Issue Outbounds & Reorders (Bottom Section)
  const [pendingPage, setPendingPage] = useState(1);
  const [reorderPage, setReorderPage] = useState(1);

  // Allotment Transfer Details Modal State (when clicking an Allotment No)
  const [inspectingAllotNo, setInspectingAllotNo] = useState<string | null>(null);
  const [allotmentDetail, setAllotmentDetail] =
    useState<AllotmentTransferDetailModalData | null>(null);
  const [isLoadingAllotmentDetail, setIsLoadingAllotmentDetail] = useState(false);
  const [modalSnQuery, setModalSnQuery] = useState('');

  // Admin Approval Modal State
  const [selectedForApproval, setSelectedForApproval] = useState<BranchOutboundRecord | null>(
    null
  );
  const [modalShortages, setModalShortages] = useState<PartShortage[] | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Bulk Catch-Up State (Admin-only, post 29/09/2026)
  const [selectedPendingNos, setSelectedPendingNos] = useState<string[]>([]);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkPreviewLoading, setBulkPreviewLoading] = useState(false);
  const [bulkPreview, setBulkPreview] = useState<BulkOutboundsPreviewResult | null>(null);
  const [bulkAutoInboundParts, setBulkAutoInboundParts] = useState(true);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{
    done: number;
    total: number;
    synced: number;
    alreadyDispatched: number;
    failed: number;
  } | null>(null);

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [logData, summaryData, poolData] = await Promise.all([
        getBranchOutboundsLogAction(),
        getBranchSummaries(),
        getPassthroughPoolOverviewAction().catch(() => ({
          ok: false,
          tableReady: false,
          balances: [] as PassthroughPoolBalanceRow[],
          recentEntries: [],
        })),
      ]);
      setRecordedOutbounds(logData.recordedOutbounds);
      setPendingOutbounds(logData.pendingOrIssueOutbounds);
      setBranchLastSent(logData.branchLastSent);
      setSummaries(summaryData);
      setPassthroughReady(Boolean(poolData.tableReady));
      setPassthroughBalances(poolData.balances || []);
    } catch (err) {
      console.error('Failed to load branch outbound records:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleClearPassthroughSku = async (row: PassthroughPoolBalanceRow) => {
    if (!isAdmin || row.balance <= 0) return;
    setClearingSku(row.sku);
    try {
      const res = await adjustPassthroughPoolAction({
        sku: row.sku,
        quantity: row.balance,
        reason: 'Cleared via /shs/outbounds (returned stock physically shelved in Main Warehouse)',
      });
      if (res.ok) {
        setFeedback({
          type: 'success',
          message: `Cleared ${row.balance} × ${row.sku} from CRM Pass-Through Pool.`,
        });
        await loadData();
      } else {
        setFeedback({
          type: 'error',
          message: res.error || 'Failed to adjust pass-through pool.',
        });
      }
    } finally {
      setClearingSku(null);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // Reset pagination when filter changes
  useEffect(() => {
    setRecordedPage(1);
  }, [selectedBranch, searchQuery]);

  const handleOpenAllotmentModal = async (allotNo: string) => {
    setInspectingAllotNo(allotNo);
    setAllotmentDetail(null);
    setModalSnQuery('');
    setIsLoadingAllotmentDetail(true);
    try {
      const details = await getAllotmentTransferDetailsAction(allotNo);
      setAllotmentDetail(details);
    } catch (err) {
      console.error('Failed to load allotment transfer details:', err);
    } finally {
      setIsLoadingAllotmentDetail(false);
    }
  };

  const handleCloseAllotmentModal = () => {
    setInspectingAllotNo(null);
    setAllotmentDetail(null);
    setModalSnQuery('');
  };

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

  const filteredRecorded = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return recordedOutbounds.filter((o) => {
      if (
        selectedBranch !== 'ALL' &&
        o.to_branch.toLowerCase() !== selectedBranch.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        o.allot_no.toLowerCase().includes(q) ||
        o.to_branch.toLowerCase().includes(q) ||
        o.receiver.toLowerCase().includes(q) ||
        o.formatted_date.toLowerCase().includes(q) ||
        o.sku_summary.toLowerCase().includes(q)
      );
    });
  }, [recordedOutbounds, selectedBranch, searchQuery]);

  const totalRecordedPages = Math.max(1, Math.ceil(filteredRecorded.length / ITEMS_PER_PAGE));
  const paginatedRecorded = useMemo(() => {
    const start = (recordedPage - 1) * ITEMS_PER_PAGE;
    return filteredRecorded.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredRecorded, recordedPage]);

  const filteredPending = useMemo(() => {
    if (selectedBranch === 'ALL') return pendingOutbounds;
    return pendingOutbounds.filter(
      (o) => o.to_branch.toLowerCase() === selectedBranch.toLowerCase()
    );
  }, [pendingOutbounds, selectedBranch]);

  const totalPendingPages = Math.max(1, Math.ceil(filteredPending.length / ITEMS_PER_PAGE));
  const paginatedPending = useMemo(() => {
    const start = (pendingPage - 1) * ITEMS_PER_PAGE;
    return filteredPending.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredPending, pendingPage]);

  const lastSentByBranchMap = useMemo(() => {
    const m = new Map<string, BranchLastOutboundSummary>();
    for (const b of branchLastSent) {
      m.set(b.branch.toLowerCase(), b);
    }
    return m;
  }, [branchLastSent]);

  const totalReorderPages = Math.max(1, Math.ceil(summaries.length / ITEMS_PER_PAGE));
  const paginatedReorders = useMemo(() => {
    const start = (reorderPage - 1) * ITEMS_PER_PAGE;
    return summaries.slice(start, start + ITEMS_PER_PAGE);
  }, [summaries, reorderPage]);

  const approvablePending = useMemo(
    () => filteredPending.filter((o) => !o.hasIssue),
    [filteredPending]
  );

  const selectedPendingSet = useMemo(() => new Set(selectedPendingNos), [selectedPendingNos]);

  const toggleSelectPending = (allotNo: string) => {
    setSelectedPendingNos((prev) =>
      prev.includes(allotNo) ? prev.filter((x) => x !== allotNo) : [...prev, allotNo]
    );
  };

  const toggleSelectAllPending = () => {
    const allNos = approvablePending.map((o) => o.allot_no);
    if (allNos.length > 0 && allNos.every((n) => selectedPendingSet.has(n))) {
      setSelectedPendingNos([]);
    } else {
      setSelectedPendingNos(allNos);
    }
  };

  const openBulkCatchUpModal = async (targetNos?: string[]) => {
    if (!isAdmin) return;
    const nos =
      targetNos && targetNos.length > 0
        ? targetNos
        : selectedPendingNos.length > 0
          ? selectedPendingNos
          : approvablePending.map((o) => o.allot_no);
    if (nos.length === 0) return;
    setSelectedPendingNos(nos);
    setBulkModalOpen(true);
    setBulkPreview(null);
    setBulkProgress(null);
    setBulkPreviewLoading(true);
    try {
      const preview = await previewBulkOutboundsAction(nos);
      setBulkPreview(preview);
    } catch (err: any) {
      setBulkPreview({
        ok: false,
        error: err?.message || 'Failed preparing bulk outbound preview.',
        totalSelected: nos.length,
        readyCount: 0,
        alreadyDispatchedCount: 0,
        unresolvableCount: 0,
        totalUnits: 0,
        totalParts: 0,
        pendingSerialsToConvert: 0,
        alreadyDispatchedAllots: [],
        unresolvableAllots: [],
        partShortages: [],
      });
    } finally {
      setBulkPreviewLoading(false);
    }
  };

  const runBulkCatchUpApproval = async () => {
    if (!isAdmin || selectedPendingNos.length === 0 || bulkRunning) return;
    setBulkRunning(true);
    setFeedback(null);

    const waveSize = 8;
    const total = selectedPendingNos.length;
    let done = 0;
    let synced = 0;
    let alreadyDispatched = 0;
    let failed = 0;
    const allFailures: Array<{ allotNo: string; message: string }> = [];

    setBulkProgress({ done: 0, total, synced: 0, alreadyDispatched: 0, failed: 0 });

    try {
      for (let i = 0; i < total; i += waveSize) {
        const wave = selectedPendingNos.slice(i, i + waveSize);
        const isFinalWave = i + waveSize >= total;
        const res = await bulkApproveOutboundsAction({
          allotNos: wave,
          autoInboundMissingParts: bulkAutoInboundParts,
          isFinalWave,
        });
        if (!res.ok) {
          failed += wave.length;
          allFailures.push({ allotNo: wave[0], message: res.error || 'Batch failed' });
        } else {
          synced += res.synced;
          alreadyDispatched += res.alreadyDispatched;
          failed += res.failed;
          allFailures.push(...res.failures);
        }
        done = Math.min(total, i + wave.length);
        setBulkProgress({ done, total, synced, alreadyDispatched, failed });
      }

      setBulkModalOpen(false);
      setSelectedPendingNos([]);
      setFeedback({
        type: failed > 0 && synced === 0 ? 'error' : 'success',
        message:
          `Bulk catch-up complete: ${synced} recorded in PSMI /outbound` +
          (alreadyDispatched > 0 ? `, ${alreadyDispatched} deduplicated (already dispatched)` : '') +
          (failed > 0 ? `, ${failed} skipped/failed (${allFailures[0]?.allotNo}: ${allFailures[0]?.message})` : '.'),
      });
      await loadData();
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'Bulk outbound approval interrupted.',
      });
    } finally {
      setBulkRunning(false);
    }
  };

  const openApprovalModal = (record: BranchOutboundRecord) => {
    setModalShortages(null);
    setModalError(null);
    setSelectedForApproval(record);
  };

  const closeApprovalModal = () => {
    if (isPending) return;
    setSelectedForApproval(null);
    setModalShortages(null);
    setModalError(null);
  };

  const handleAdminProcessOutbound = (
    allotNo: string,
    autoInboundMissingParts = false
  ) => {
    if (!isAdmin) return;
    setModalError(null);
    startTransition(async () => {
      try {
        const res = await approveUnmatchedAllotmentAction(allotNo, {
          autoInboundMissingParts,
        });
        if (res.needsInboundConfirmation && res.shortages?.length) {
          setModalShortages(res.shortages);
          setModalError(null);
          return;
        }
        if (res.success) {
          setModalShortages(null);
          setModalError(null);
          setSelectedForApproval(null);
          setSelectedPendingNos((prev) => prev.filter((x) => x !== allotNo));
          setFeedback({
            type: 'success',
            message: res.message,
          });
          await loadData();
        } else {
          setModalError(res.message || 'Failed to process outbound shipment.');
          setFeedback({
            type: 'error',
            message: res.message || 'Failed to process outbound shipment.',
          });
        }
      } catch (err: any) {
        const msg = err?.message || 'Failed to process outbound shipment.';
        setModalError(msg);
        setFeedback({
          type: 'error',
          message: msg,
        });
      }
    });
  };

  return (
    <div className="space-y-6">
      {/* ── Floating Feedback Toast (Always visible regardless of scroll depth) ── */}
      {feedback && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-40 max-w-md p-4 rounded-xl border shadow-lg text-sm font-medium flex items-start justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
              : 'bg-red-50 text-red-900 border-red-300'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss feedback"
            className="p-1 text-slate-500 hover:text-slate-800 rounded-lg cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ── Last Outbound Date per Branch Quick Selector ──────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Calendar className="w-5 h-5 text-slate-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Last Outbound Date by Branch
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {selectedBranch !== 'ALL' && (
              <button
                type="button"
                onClick={() => setSelectedBranch('ALL')}
                className="px-3 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer"
              >
                Showing: {selectedBranch} Branch (Clear Filter ×)
              </button>
            )}
            <button
              type="button"
              onClick={loadData}
              disabled={isLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2.5 overflow-x-auto pb-1.5 scrollbar-thin">
          <button
            type="button"
            onClick={() => setSelectedBranch('ALL')}
            className={`shrink-0 text-left px-4 py-2.5 rounded-xl border transition cursor-pointer ${
              selectedBranch === 'ALL'
                ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                : 'bg-slate-50 hover:bg-slate-100 text-slate-800 border-slate-200'
            }`}
          >
            <div className="text-xs font-bold">All Branches</div>
            <div
              className={`text-xs mt-0.5 tabular-nums ${
                selectedBranch === 'ALL' ? 'text-slate-300' : 'text-slate-500'
              }`}
            >
              {recordedOutbounds.length.toLocaleString()} total shipments
            </div>
          </button>

          {branchLastSent.map((b) => {
            const active = selectedBranch.toLowerCase() === b.branch.toLowerCase();
            return (
              <button
                key={b.branch}
                type="button"
                onClick={() => setSelectedBranch(active ? 'ALL' : b.branch)}
                className={`shrink-0 text-left px-4 py-2.5 rounded-xl border transition cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                    : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-bold">{b.branch}</span>
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      active ? 'text-emerald-300' : 'text-emerald-700'
                    }`}
                  >
                    {b.last_formatted_date}
                  </span>
                </div>
                <div
                  className={`text-xs mt-0.5 tabular-nums ${
                    active ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  Last: {b.last_units} units, {b.last_parts} acc • {b.total_shipments} sent
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* ── CRM Pass-Through Pool Summary (Returned Accessories Guard) ── */}
      {passthroughReady && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Package className="w-4 h-4 text-indigo-600" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  CRM Central Warehouse Pass-Through Pool (Accessories)
                </h2>
                <p className="text-xs text-slate-500">
                  Returned accessories sent from branches into Central Warehouse in CRM are consumed here first before deducting physical Main Warehouse PSMI stock.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-indigo-50 text-indigo-700 px-3 py-1 text-xs font-semibold tabular-nums">
                {passthroughBalances.reduce((s, b) => s + b.balance, 0).toLocaleString()} qty buffered
              </span>
              <button
                type="button"
                onClick={() => setShowPassthroughPool((v) => !v)}
                className="px-3 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition cursor-pointer"
              >
                {showPassthroughPool ? 'Hide Breakdown' : 'View Breakdown'}
              </button>
            </div>
          </div>

          {showPassthroughPool && (
            <div className="mt-4 pt-3 border-t border-slate-100">
              {passthroughBalances.filter((b) => b.balance > 0).length === 0 ? (
                <p className="text-xs text-slate-500">
                  No buffered accessory returns currently sitting in the CRM Pass-Through Pool.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {passthroughBalances
                    .filter((b) => b.balance > 0)
                    .map((row) => (
                      <div
                        key={row.sku}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-mono font-semibold text-slate-900 truncate">
                            {row.sku}
                          </div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            In: {row.credited} • Consumed: {row.debited}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-sm font-bold text-indigo-700 tabular-nums">
                            {row.balance}
                          </span>
                          {isAdmin && (
                            <button
                              type="button"
                              disabled={clearingSku === row.sku}
                              onClick={() => handleClearPassthroughSku(row)}
                              title="Clear pool balance if these accessories were physically received into Main Warehouse via PSMI Inbound"
                              className="px-2 py-1 text-[11px] font-semibold bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded-md cursor-pointer disabled:opacity-50"
                            >
                              {clearingSku === row.sku ? '...' : 'Clear'}
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── SECTION 1 (TOP): Recorded Branch Outbounds Log ───── */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Truck className="w-5 h-5 text-slate-800" />
            <h1 className="text-lg font-semibold text-slate-900">
              Recorded Branch Outbounds
            </h1>
            <span className="rounded-full bg-slate-100 px-3 py-0.5 text-xs font-semibold text-slate-700 font-mono tabular-nums">
              {filteredRecorded.length.toLocaleString()} Records
            </span>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <select
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              aria-label="Filter outbounds by branch"
              className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
            >
              <option value="ALL">All Branches ({branchLastSent.length})</option>
              {branchLastSent.map((b) => (
                <option key={b.branch} value={b.branch}>
                  {b.branch} (Last: {b.last_formatted_date})
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search date (06/11/2026), branch, allot #..."
                aria-label="Search outbound records"
                className="w-full sm:w-64 pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="p-8 space-y-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : filteredRecorded.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No recorded outbound shipments match your current filter.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="p-4">Date Sent</th>
                    <th className="p-4">Destination Branch</th>
                    <th className="p-4">Recipient (SCR)</th>
                    <th className="p-4">Allotment No</th>
                    <th className="p-4">Quantities Sent</th>
                    <th className="p-4">Items Breakdown</th>
                    <th className="p-4">Record Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm text-slate-700">
                  {paginatedRecorded.map((o) => (
                    <tr key={o.allot_no} className="hover:bg-slate-50/80 transition-colors">
                      <td className="p-4 whitespace-nowrap tabular-nums">
                        <div className="font-mono font-bold text-slate-900">
                          {o.formatted_date}
                        </div>
                        <div className="text-xs text-slate-500 font-mono">
                          {o.allot_time.slice(11, 16) || 'Recorded'}
                        </div>
                      </td>
                      <td className="p-4">
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-900">
                          {formatBranchLabel(o.to_branch)}
                        </span>
                      </td>
                      <td className="p-4">
                        <div className="font-medium text-slate-900">{o.receiver}</div>
                        <div className="text-xs text-slate-500">From {o.sender}</div>
                      </td>
                      <td className="p-4">
                        <button
                          type="button"
                          onClick={() => handleOpenAllotmentModal(o.allot_no)}
                          className="font-mono font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200/80 px-2.5 py-1 rounded-lg transition cursor-pointer"
                          title="Click to inspect transfer serial numbers and accessories"
                        >
                          {o.allot_no}
                        </button>
                      </td>
                      <td className="p-4 whitespace-nowrap tabular-nums">
                        <span className="font-bold text-slate-900">
                          {o.units_count.toLocaleString()} SHS units
                        </span>
                        {o.parts_count > 0 && (
                          <span className="text-xs text-slate-500 block">
                            + {o.parts_count.toLocaleString()} accessories
                          </span>
                        )}
                      </td>
                      <td className="p-4 text-xs font-mono text-slate-600 max-w-xs truncate">
                        {o.sku_summary}
                      </td>
                      <td className="p-4 whitespace-nowrap">
                        {o.alreadyDispatched ? (
                          <span className="rounded-full px-3 py-1 text-xs font-semibold bg-emerald-100 text-emerald-700">
                            Synced to PSMI
                          </span>
                        ) : (
                          <span className="rounded-full px-3 py-1 text-xs font-semibold bg-slate-100 text-slate-700">
                            Recorded in Ledger
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalRecordedPages > 1 && (
              <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {recordedPage} of {totalRecordedPages} (
                  {filteredRecorded.length.toLocaleString()} recorded outbounds)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setRecordedPage((p) => Math.max(1, p - 1))}
                    disabled={recordedPage === 1}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-md font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Previous
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setRecordedPage((p) => Math.min(totalRecordedPages, p + 1))
                    }
                    disabled={recordedPage === totalRecordedPages}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-md font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* ── SECTION 2 (BOTTOM): Unprocessed / Issue Outbounds ─── */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-5 h-5 text-amber-600" />
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-slate-900">
                  Pending &amp; Unprocessed Outbounds (Post 29/09/2026)
                </h2>
                <span className="rounded-full bg-amber-100 px-3 py-0.5 text-xs font-semibold text-amber-800 font-mono tabular-nums">
                  {filteredPending.length} Pending
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                HQ dispatches containing New SHS (P80, P150, P260, P510, ASTAR), AC180, or accessories (including Lagos HQ) stage here as Pending for Admin review. Legacy-only transfers are excluded.
              </p>
            </div>
          </div>

          {isAdmin ? (
            approvablePending.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isPending || bulkRunning}
                  onClick={toggleSelectAllPending}
                  className="px-3 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition cursor-pointer disabled:opacity-50"
                >
                  {approvablePending.every((o) => selectedPendingSet.has(o.allot_no))
                    ? 'Clear Selection'
                    : `Select All Pending (${approvablePending.length})`}
                </button>
                <button
                  type="button"
                  disabled={isPending || bulkRunning}
                  onClick={() => openBulkCatchUpModal()}
                  className="px-3.5 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg shadow-xs transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {selectedPendingNos.length > 0
                    ? `Bulk Approve Selected (${selectedPendingNos.length})`
                    : `Bulk Catch-Up All (${approvablePending.length})`}
                </button>
              </div>
            )
          ) : (
            <span className="rounded-lg bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
              Outbound approval is restricted to Admins
            </span>
          )}
        </div>

        {filteredPending.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            All post-cutoff outbound shipments have been processed.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b border-slate-200">
                  <tr>
                    {isAdmin && <th className="p-4 w-10">Sel</th>}
                    <th className="p-4">Date Sent</th>
                    <th className="p-4">Allotment No</th>
                    <th className="p-4">Destination Branch &amp; Recipient</th>
                    <th className="p-4">Shipment Items</th>
                    <th className="p-4">Status / Issue</th>
                    <th className="p-4 text-right">Admin Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm text-slate-700">
                  {paginatedPending.map((o) => (
                    <tr key={o.allot_no} className="hover:bg-slate-50/80 transition-colors">
                      {isAdmin && (
                        <td className="p-4">
                          <input
                            type="checkbox"
                            disabled={o.hasIssue || bulkRunning}
                            checked={selectedPendingSet.has(o.allot_no)}
                            onChange={() => toggleSelectPending(o.allot_no)}
                            aria-label={`Select allotment ${o.allot_no}`}
                            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-40"
                          />
                        </td>
                      )}
                      <td className="p-4 whitespace-nowrap font-mono font-bold text-slate-900 tabular-nums">
                        {o.formatted_date}
                      </td>
                      <td className="p-4">
                        <button
                          type="button"
                          onClick={() => handleOpenAllotmentModal(o.allot_no)}
                          className="font-mono font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200/80 px-2.5 py-1 rounded-lg transition cursor-pointer"
                          title="Click to inspect transfer serial numbers and accessories"
                        >
                          {o.allot_no}
                        </button>
                      </td>
                      <td className="p-4">
                        <div className="font-semibold text-slate-900">
                          {formatBranchLabel(o.to_branch)}
                        </div>
                        <div className="text-xs text-slate-500">
                          Recipient: {o.receiver}
                        </div>
                      </td>
                      <td className="p-4 tabular-nums">
                        <span className="font-semibold text-slate-900">
                          {o.units_count} units
                        </span>
                        {o.parts_count > 0 && (
                          <span className="text-xs text-slate-500 ml-1.5">
                            + {o.parts_count} accessories
                          </span>
                        )}
                      </td>
                      <td className="p-4">
                        {o.hasIssue ? (
                          <div>
                            <span className="rounded-full px-3 py-1 text-xs font-semibold bg-red-100 text-red-700">
                              Issue Needs Review
                            </span>
                            {o.issueReason && (
                              <p className="text-xs text-red-600 mt-1">{o.issueReason}</p>
                            )}
                          </div>
                        ) : (
                          <span className="rounded-full px-3 py-1 text-xs font-semibold bg-amber-100 text-amber-700">
                            Yet to Process into PSMI
                          </span>
                        )}
                      </td>
                      <td className="p-4 text-right whitespace-nowrap">
                        {isAdmin ? (
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => openApprovalModal(o)}
                            className="px-3.5 py-1.5 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-lg transition cursor-pointer disabled:opacity-50"
                          >
                            Process Outbound
                          </button>
                        ) : (
                          <span className="text-xs font-medium text-slate-400">
                            Admin Only
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPendingPages > 1 && (
              <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {pendingPage} of {totalPendingPages} ({filteredPending.length}{' '}
                  unprocessed shipments)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingPage((p) => Math.max(1, p - 1))}
                    disabled={pendingPage === 1}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-md font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Previous
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingPage((p) => Math.min(totalPendingPages, p + 1))
                    }
                    disabled={pendingPage === totalPendingPages}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-md font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* ── SECTION 3 (BOTTOM): Automated Reorder Recommendations ─ */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-lg font-semibold text-slate-900">
            Automated Reorder Recommendations
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b border-slate-200">
              <tr>
                <th className="p-4">Branch</th>
                <th className="p-4">Last Stock Sent Date</th>
                <th className="p-4">Current Stock</th>
                <th className="p-4">30-Day Sales</th>
                <th className="p-4">Estimated Days Left</th>
                <th className="p-4">Status</th>
                <th className="p-4 text-right">Suggested Replenishment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm text-slate-700">
              {paginatedReorders.map((s) => {
                const lastSent = lastSentByBranchMap.get(s.branch.toLowerCase());
                return (
                  <tr key={s.branch} className="hover:bg-slate-50/80 transition-colors">
                    <td className="p-4 font-semibold text-slate-900">{s.branch}</td>
                    <td className="p-4 font-mono text-slate-700 tabular-nums">
                      {lastSent ? lastSent.last_formatted_date : '—'}
                    </td>
                    <td className="p-4 font-semibold text-slate-900 tabular-nums">
                      {s.total_units.toLocaleString()} units
                    </td>
                    <td className="p-4 tabular-nums">{s.sales_rate_30d} sales</td>
                    <td className="p-4 tabular-nums">{s.days_of_stock_left} days</td>
                    <td className="p-4">
                      <span
                        className={`rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide ${getStatusBadgeClasses(
                          s.replenishment_status
                        )}`}
                      >
                        {s.replenishment_status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="p-4 text-right font-semibold text-slate-900 tabular-nums">
                      {s.suggested_replenishment_qty > 0
                        ? `+${s.suggested_replenishment_qty} units`
                        : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {totalReorderPages > 1 && (
          <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="tabular-nums">
              Page {reorderPage} of {totalReorderPages} ({summaries.length} branches)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setReorderPage((p) => Math.max(1, p - 1))}
                disabled={reorderPage === 1}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-md font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Previous
              </button>
              <button
                type="button"
                onClick={() =>
                  setReorderPage((p) => Math.min(totalReorderPages, p + 1))
                }
                disabled={reorderPage === totalReorderPages}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-200 rounded-md font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── MODAL 1: Allotment Transfer Details (SNs & Accessories) ── */}
      <ModalWrapper
        isOpen={Boolean(inspectingAllotNo)}
        onClose={handleCloseAllotmentModal}
        maxWidth="max-w-3xl"
      >
        <div className="p-6 space-y-5 max-h-[85vh] overflow-y-auto">
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4">
            <div className="flex items-center gap-3">
              <span className="p-2.5 bg-slate-100 rounded-xl border border-slate-200 text-slate-900">
                <Package className="w-5 h-5" />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="text-lg font-bold text-slate-900 font-mono">
                    {inspectingAllotNo}
                  </h3>
                  {allotmentDetail && (
                    <span className="rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5 text-xs font-semibold">
                      {allotmentDetail.status}
                    </span>
                  )}
                </div>
                {allotmentDetail && (
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    Sent on {allotmentDetail.formatted_date} ({allotmentDetail.allot_time}) •{' '}
                    From <strong>{allotmentDetail.sender}</strong> to{' '}
                    <strong>{allotmentDetail.receiver}</strong> (
                    {allotmentDetail.to_branch} Branch)
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={handleCloseAllotmentModal}
              aria-label="Close transfer details modal"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {isLoadingAllotmentDetail ? (
            <div className="py-12 text-center space-y-3">
              <RefreshCw className="w-6 h-6 animate-spin text-slate-500 mx-auto" />
              <p className="text-sm text-slate-500">
                Loading serial numbers and accessories for {inspectingAllotNo}...
              </p>
            </div>
          ) : !allotmentDetail ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No detailed item records found for allotment {inspectingAllotNo}.
            </div>
          ) : (
            <div className="space-y-5">
              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                  <span className="text-xs text-slate-500 block">Destination Branch</span>
                  <span className="text-sm font-bold text-slate-900 mt-0.5 block truncate">
                    {allotmentDetail.to_branch} Branch
                  </span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                  <span className="text-xs text-slate-500 block">Recipient (SCR)</span>
                  <span className="text-sm font-bold text-slate-900 mt-0.5 block truncate">
                    {allotmentDetail.receiver}
                  </span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                  <span className="text-xs text-slate-500 block">Serialized SHS Units</span>
                  <span className="text-lg font-bold text-slate-900 tabular-nums mt-0.5 block">
                    {allotmentDetail.units_count.toLocaleString()} units
                  </span>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                  <span className="text-xs text-slate-500 block">Accessories & Panels</span>
                  <span className="text-lg font-bold text-slate-900 tabular-nums mt-0.5 block">
                    {allotmentDetail.accessories_count.toLocaleString()} pcs
                  </span>
                </div>
              </div>

              {/* Accessories & Solar Panels Breakdown */}
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Accessories & Solar Panels ({allotmentDetail.accessories_count.toLocaleString()}{' '}
                  pcs)
                </h4>
                {allotmentDetail.accessories.length === 0 ? (
                  <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    No non-serialized accessories in this transfer.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {allotmentDetail.accessories.map((acc) => (
                      <div
                        key={acc.sku}
                        className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 truncate">
                            {acc.label}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                            {acc.sku}
                          </div>
                        </div>
                        <span className="rounded-lg bg-white border border-slate-200 px-3 py-1 text-xs font-bold text-slate-900 tabular-nums shrink-0">
                          {acc.quantity.toLocaleString()} pcs
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Serialized SHS Units Table */}
              <div className="space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Serialized SHS Units & Batteries (
                    {filteredModalDevices.length.toLocaleString()} of{' '}
                    {allotmentDetail.devices.length.toLocaleString()})
                  </h4>
                  {allotmentDetail.devices.length > 5 && (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={modalSnQuery}
                        onChange={(e) => setModalSnQuery(e.target.value)}
                        placeholder="Filter SN or SKU..."
                        aria-label="Filter serial numbers in transfer"
                        className="w-full sm:w-52 pl-8 pr-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900"
                      />
                    </div>
                  )}
                </div>

                {allotmentDetail.devices.length === 0 ? (
                  <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                    No serialized SHS units in this transfer.
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="max-h-72 overflow-y-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="bg-slate-50 text-slate-500 font-semibold uppercase tracking-wider border-b border-slate-200 sticky top-0">
                          <tr>
                            <th className="py-2.5 px-3.5">#</th>
                            <th className="py-2.5 px-3.5">Serial Number (SN)</th>
                            <th className="py-2.5 px-3.5">PayGo ID</th>
                            <th className="py-2.5 px-3.5">Model / Description</th>
                            <th className="py-2.5 px-3.5">SKU</th>
                            <th className="py-2.5 px-3.5 text-right">Audit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 text-slate-700 bg-white">
                          {filteredModalDevices.map((dev, idx) => (
                            <tr
                              key={`${dev.sn}-${idx}`}
                              className="hover:bg-slate-50 transition-colors"
                            >
                              <td className="py-2 px-3.5 text-slate-400 tabular-nums">
                                {idx + 1}
                              </td>
                              <td className="py-2 px-3.5 font-mono font-bold text-slate-900">
                                {dev.sn}
                              </td>
                              <td className="py-2 px-3.5 font-mono text-slate-600">
                                {dev.paygo_no || '—'}
                              </td>
                              <td className="py-2 px-3.5 font-medium text-slate-900">
                                {dev.label}
                              </td>
                              <td className="py-2 px-3.5 font-mono text-slate-500">
                                {dev.sku}
                              </td>
                              <td className="py-2 px-3.5 text-right">
                                <Link
                                  href={`/shs/audit?sn=${encodeURIComponent(dev.sn)}`}
                                  className="px-2.5 py-1 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-900 hover:text-white rounded-md transition inline-block"
                                >
                                  Trace →
                                </Link>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex justify-end pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={handleCloseAllotmentModal}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </ModalWrapper>

      {/* ── MODAL 2: Admin Automatic Outbound Approval Modal ──── */}
      <ModalWrapper
        isOpen={Boolean(selectedForApproval && isAdmin)}
        onClose={closeApprovalModal}
        maxWidth="max-w-lg"
      >
        {selectedForApproval && (
          <div className="p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-semibold text-slate-900">
                Process Outbound Shipment (Admin)
              </h3>
              <button
                type="button"
                onClick={closeApprovalModal}
                disabled={isPending}
                aria-label="Close modal"
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500">Allotment Number</span>
                <span className="font-mono font-semibold text-slate-900">
                  {selectedForApproval.allot_no}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Date Sent</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {selectedForApproval.formatted_date}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Destination Branch</span>
                <span className="font-semibold text-slate-900">
                  {formatBranchLabel(selectedForApproval.to_branch)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Recipient (SCR)</span>
                <span className="font-medium text-slate-900">
                  {selectedForApproval.receiver}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-200/80">
                <span className="text-slate-500">Shipment Contents</span>
                <span className="font-semibold text-slate-900 tabular-nums">
                  {selectedForApproval.units_count} SHS units •{' '}
                  {selectedForApproval.parts_count} accessories
                </span>
              </div>
            </div>

            {modalShortages && modalShortages.length > 0 && (
              <div
                role="alert"
                className="p-3.5 rounded-xl border bg-amber-50 border-amber-300 text-amber-950 space-y-2.5"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-semibold">
                      Main Warehouse Accessory Shortage
                    </p>
                    <p className="text-xs text-amber-800 mt-0.5">
                      Main Warehouse does not have enough stock for the accessory SKU(s) below.
                      Confirm below to auto-inbound the shortfall into Main Warehouse and record this outbound.
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto bg-white border border-amber-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-amber-100/70 text-amber-900">
                      <tr>
                        <th className="px-2.5 py-1.5 font-semibold">Part SKU</th>
                        <th className="px-2.5 py-1.5 font-semibold text-right">Need</th>
                        <th className="px-2.5 py-1.5 font-semibold text-right">In Main WH</th>
                        <th className="px-2.5 py-1.5 font-semibold text-right">Shortfall</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-100">
                      {modalShortages.map((item) => (
                        <tr key={item.sku}>
                          <td className="px-2.5 py-1.5 font-mono font-medium text-slate-900">
                            {item.sku}
                          </td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums">
                            {item.requestedQty}
                          </td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums">
                            {item.availableQty}
                          </td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums font-semibold text-red-700">
                            +{item.shortfall}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {modalError && (
              <div
                role="alert"
                className="p-3.5 rounded-xl border bg-red-50 border-red-200 text-red-800 text-xs flex items-start gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={closeApprovalModal}
                disabled={isPending}
                className="flex-1 py-2.5 px-4 text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              {modalShortages && modalShortages.length > 0 ? (
                <button
                  type="button"
                  disabled={isPending || !isAdmin}
                  onClick={() => handleAdminProcessOutbound(selectedForApproval.allot_no, true)}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg transition cursor-pointer disabled:opacity-50"
                >
                  {isPending && <RefreshCw className="w-4 h-4 animate-spin" />}
                  {isPending ? 'Processing...' : 'Auto-Inbound & Dispatch'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isPending || !isAdmin}
                  onClick={() => handleAdminProcessOutbound(selectedForApproval.allot_no, false)}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition cursor-pointer disabled:opacity-50"
                >
                  {isPending && <RefreshCw className="w-4 h-4 animate-spin" />}
                  {isPending ? 'Processing...' : 'Confirm Inbound → Outbound'}
                </button>
              )}
            </div>
          </div>
        )}
      </ModalWrapper>

      {/* ── MODAL 3: Bulk Catch-Up Admin Approval Modal ───────── */}
      <ModalWrapper
        isOpen={Boolean(bulkModalOpen && isAdmin)}
        onClose={() => {
          if (!bulkRunning) setBulkModalOpen(false);
        }}
        maxWidth="max-w-lg"
      >
        <div className="p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Bulk Catch-Up — Approve HQ Outbounds
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Reviews {selectedPendingNos.length} pending HQ shipment(s) since 29/09/2026 before recording them in PSMI /outbound.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBulkModalOpen(false)}
              disabled={bulkRunning}
              aria-label="Close modal"
              className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition cursor-pointer disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {bulkPreviewLoading ? (
            <div className="py-8 text-center space-y-2 text-sm text-slate-500">
              <RefreshCw className="w-5 h-5 animate-spin mx-auto text-indigo-600" />
              <p>Checking deduplication, Main Warehouse stock &amp; PENDING_SERIAL placeholders...</p>
            </div>
          ) : bulkPreview && !bulkPreview.ok ? (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
              {bulkPreview.error || 'Failed to preview bulk outbounds.'}
            </div>
          ) : bulkPreview ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-slate-500">Ready to Record</div>
                  <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                    {bulkPreview.readyCount} shipments
                  </div>
                  <div className="text-slate-500 tabular-nums">
                    {bulkPreview.totalUnits.toLocaleString()} units • {bulkPreview.totalParts.toLocaleString()} acc
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                  <div className="text-emerald-700">Auto-Deduplicated</div>
                  <div className="text-lg font-bold text-emerald-900 tabular-nums mt-0.5">
                    {bulkPreview.alreadyDispatchedCount} skipped
                  </div>
                  <div className="text-emerald-700">
                    Already dispatched in /outbound
                  </div>
                </div>
              </div>

              {bulkPreview.pendingSerialsToConvert > 0 && (
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-900">
                  <strong>{bulkPreview.pendingSerialsToConvert}</strong> matching{' '}
                  <code>PENDING_SERIAL</code> placeholder(s) in Main Warehouse will be converted to real serials automatically.
                </div>
              )}

              {bulkPreview.partShortages.length > 0 && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2 text-xs text-amber-950">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    Main Warehouse accessory shortfall ({bulkPreview.partShortages.length} SKU
                    {bulkPreview.partShortages.length === 1 ? '' : 's'})
                  </div>
                  <div className="max-h-28 overflow-y-auto space-y-1 font-mono text-[11px] bg-white/80 rounded-lg p-2 border border-amber-200/80">
                    {bulkPreview.partShortages.map((s) => (
                      <div key={s.sku} className="flex justify-between gap-2">
                        <span>{s.sku}</span>
                        <span>
                          need {s.requestedQty}, have {s.availableQty} (short {s.shortfall})
                        </span>
                      </div>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 font-medium cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={bulkAutoInboundParts}
                      disabled={bulkRunning}
                      onChange={(e) => setBulkAutoInboundParts(e.target.checked)}
                      className="h-4 w-4 rounded border-amber-400 text-amber-700"
                    />
                    Auto-inbound missing accessories into Main Warehouse before dispatching
                  </label>
                </div>
              )}

              {bulkProgress && (
                <div className="p-3.5 rounded-xl bg-slate-900 text-white space-y-2 text-xs">
                  <div className="flex justify-between font-semibold tabular-nums">
                    <span>Recording HQ outbounds...</span>
                    <span>
                      {bulkProgress.done} / {bulkProgress.total}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-700 overflow-hidden">
                    <div
                      className="h-full bg-emerald-400 transition-all duration-300"
                      style={{
                        width: `${Math.round((bulkProgress.done / Math.max(1, bulkProgress.total)) * 100)}%`,
                      }}
                    />
                  </div>
                  <div className="text-slate-300 tabular-nums">
                    Synced: {bulkProgress.synced} • Deduplicated: {bulkProgress.alreadyDispatched} • Failed: {bulkProgress.failed}
                  </div>
                </div>
              )}

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setBulkModalOpen(false)}
                  disabled={bulkRunning}
                  className="flex-1 py-2.5 px-4 text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition cursor-pointer disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    bulkRunning ||
                    (bulkPreview.readyCount === 0 && bulkPreview.alreadyDispatchedCount === 0)
                  }
                  onClick={runBulkCatchUpApproval}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition cursor-pointer disabled:opacity-50"
                >
                  {bulkRunning && <RefreshCw className="w-4 h-4 animate-spin" />}
                  {bulkRunning
                    ? 'Processing...'
                    : `Approve & Record (${bulkPreview.readyCount + bulkPreview.alreadyDispatchedCount})`}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </ModalWrapper>
    </div>
  );
}
