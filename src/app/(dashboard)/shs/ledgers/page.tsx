'use client';

// ============================================================
// PSMI System — SHS Ledgers & CRM Sync (/shs/ledgers)
// ============================================================

import { useState, useTransition, useEffect } from 'react';
import {
  Layers,
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Users,
  Truck,
  ChevronDown,
  ChevronUp,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  uploadShsRosterAction,
  uploadShsSalesAction,
  uploadShsTransfersAction,
} from '@/actions/shs/upload-ledgers';
import {
  approveUnmatchedAllotmentAction,
  type PartShortage,
} from '@/actions/shs/reconciliation-bridge';
import { resetShsDatabaseAction } from '@/actions/shs/reset-data';
import {
  startBackgroundScraperAction,
  getScraperStatusAction,
  stopScraperAction,
  syncScrapedCacheToSnapshotsAction,
  type ScraperStatus,
} from '@/actions/shs/run-scraper';
import {
  startAftersalesScraperAction,
  getAftersalesScraperStatusAction,
  stopAftersalesScraperAction,
  syncAftersalesCacheToDatabaseAction,
  type AftersalesScraperStatus,
} from '@/actions/shs/run-aftersales-scraper';
import ConfirmModal from '../../components/confirm-modal';
import { ModalWrapper } from '../../components/modal-wrapper';
import { useUser } from '../../components/user-context';
import CloudAutoSyncPanel from './components/cloud-auto-sync-panel';

type ActionKind = 'roster' | 'transfers' | 'sales' | 'scraper' | 'aftersales' | 'reset' | 'approve' | null;

export default function ShsLedgersPage() {
  const { isAdmin, isViewer } = useUser();
  const [isPending, startTransition] = useTransition();
  const [activeAction, setActiveAction] = useState<ActionKind>(null);
  const [uploadFeedback, setUploadFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const [reviewAllotNo, setReviewAllotNo] = useState('');
  const [shortageWarning, setShortageWarning] = useState<{
    allotNo: string;
    shortages: PartShortage[];
    message: string;
  } | null>(null);
  const [isResetModalOpen, setIsResetModalOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [isScraperModalOpen, setIsScraperModalOpen] = useState(false);
  const [scraperStatus, setScraperStatus] = useState<ScraperStatus | null>(null);

  const [isAftersalesModalOpen, setIsAftersalesModalOpen] = useState(false);
  const [aftersalesStatus, setAftersalesStatus] = useState<AftersalesScraperStatus | null>(null);

  useEffect(() => {
    getScraperStatusAction()
      .then((status) => setScraperStatus(status))
      .catch(() => {});
    getAftersalesScraperStatusAction()
      .then((status) => setAftersalesStatus(status))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let interval: NodeJS.Timeout | null = null;
    let lastSyncedStage: string | null = null;

    if (isScraperModalOpen) {
      const poll = async () => {
        try {
          const status = await getScraperStatusAction();
          setScraperStatus(status);
          if (
            (status.stage === 'COMPLETED' ||
              status.stage === 'PAUSED' ||
              status.stage === 'ERROR') &&
            lastSyncedStage !== status.stage
          ) {
            lastSyncedStage = status.stage;
            await syncScrapedCacheToSnapshotsAction();
          }
        } catch (e) {
          console.error('Error polling scraper status:', e);
        }
      };
      poll();
      interval = setInterval(poll, 2500);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isScraperModalOpen]);

  useEffect(() => {
    let interval: NodeJS.Timeout | null = null;
    let lastSyncedStage: string | null = null;

    if (isAftersalesModalOpen) {
      const poll = async () => {
        try {
          const status = await getAftersalesScraperStatusAction();
          setAftersalesStatus(status);
          if (
            (status.stage === 'COMPLETED' ||
              status.stage === 'PAUSED' ||
              status.stage === 'ERROR') &&
            lastSyncedStage !== status.stage
          ) {
            lastSyncedStage = status.stage;
            await syncAftersalesCacheToDatabaseAction();
          }
        } catch (e) {
          console.error('Error polling aftersales scraper status:', e);
        }
      };
      poll();
      interval = setInterval(poll, 2500);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isAftersalesModalOpen]);

  const handleRosterUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isViewer) return;

    setActiveAction('roster');
    startTransition(async () => {
      try {
        setUploadFeedback({ type: 'info', message: `Ingesting staff roster (${file.name})...` });
        const fd = new FormData();
        fd.append('file', file);
        const res = await uploadShsRosterAction(fd);
        if (res.success) {
          setUploadFeedback({
            type: 'success',
            message: `Indexed ${res.insertedCount} unique staff members across branches.`,
          });
        } else {
          setUploadFeedback({ type: 'error', message: res.error || 'Roster upload failed.' });
        }
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Unexpected error while uploading staff roster.',
        });
      } finally {
        setActiveAction(null);
      }
    });
  };

  const handleTransfersUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isViewer) return;

    setActiveAction('transfers');
    startTransition(async () => {
      try {
        setUploadFeedback({
          type: 'info',
          message: `Processing transfer ledger (${file.name})...`,
        });
        const fd = new FormData();
        fd.append('file', file);
        const res = await uploadShsTransfersAction(fd);
        if (res.success) {
          setUploadFeedback({
            type: 'success',
            message: `Parsed ${res.totalParsed} allotment orders (${res.newScraped} new orders fetched from Bluetti CRM).`,
          });
        } else {
          setUploadFeedback({ type: 'error', message: res.error || 'Transfer upload failed.' });
        }
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Unexpected error while uploading transfer ledger.',
        });
      } finally {
        setActiveAction(null);
      }
    });
  };

  const handleSalesUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isViewer) return;

    setActiveAction('sales');
    startTransition(async () => {
      try {
        setUploadFeedback({ type: 'info', message: `Parsing sales ledger (${file.name})...` });
        const fd = new FormData();
        fd.append('file', file);
        const res = await uploadShsSalesAction(fd);
        if (res.success) {
          setUploadFeedback({
            type: 'success',
            message: `Indexed ${res.insertedCount} verified sales records across all branches.`,
          });
        } else {
          setUploadFeedback({ type: 'error', message: res.error || 'Sales upload failed.' });
        }
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Unexpected error while uploading sales ledger.',
        });
      } finally {
        setActiveAction(null);
      }
    });
  };

  const handleResetDatabase = () => {
    if (isViewer) return;
    setActiveAction('reset');
    startTransition(async () => {
      try {
        const res = await resetShsDatabaseAction();
        if (res.success) {
          setUploadFeedback({
            type: 'success',
            message: 'SHS database cleared successfully.',
          });
          setIsResetModalOpen(false);
        } else {
          setUploadFeedback({
            type: 'error',
            message: res.message || 'Failed to reset SHS database.',
          });
        }
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Unexpected error while resetting SHS database.',
        });
      } finally {
        setActiveAction(null);
      }
    });
  };

  const handleRunScraper = () => {
    if (isViewer) return;
    setActiveAction('scraper');
    startTransition(async () => {
      try {
        const res = await startBackgroundScraperAction();
        setUploadFeedback({
          type: res.success ? 'success' : 'error',
          message: res.message,
        });
        if (res.success) {
          setIsScraperModalOpen(true);
        }
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Failed to start background scraper worker.',
        });
      } finally {
        setActiveAction(null);
      }
    });
  };

  const handlePauseScraper = () => {
    startTransition(async () => {
      try {
        const res = await stopScraperAction();
        setUploadFeedback({
          type: res.success ? 'success' : 'error',
          message: res.message,
        });
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Failed to pause scraper.',
        });
      }
    });
  };

  const handleRunAftersalesScraper = () => {
    if (isViewer) return;
    setActiveAction('aftersales');
    startTransition(async () => {
      try {
        const res = await startAftersalesScraperAction();
        setUploadFeedback({
          type: res.success ? 'success' : 'error',
          message: res.message,
        });
        if (res.success) {
          setIsAftersalesModalOpen(true);
        }
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Failed to start aftersales scraper.',
        });
      } finally {
        setActiveAction(null);
      }
    });
  };

  const handlePauseAftersalesScraper = () => {
    startTransition(async () => {
      try {
        const res = await stopAftersalesScraperAction();
        setUploadFeedback({
          type: res.success ? 'success' : 'error',
          message: res.message,
        });
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Failed to pause aftersales scraper.',
        });
      }
    });
  };

  const handleApproveAllotment = (
    allotNoToApprove: string,
    autoInboundMissingParts = false
  ) => {
    const cleanAllot = allotNoToApprove.trim();
    if (!cleanAllot || !isAdmin) return;

    setActiveAction('approve');
    startTransition(async () => {
      try {
        const res = await approveUnmatchedAllotmentAction(cleanAllot, {
          autoInboundMissingParts,
        });
        if (res.needsInboundConfirmation && res.shortages?.length) {
          setShortageWarning({
            allotNo: cleanAllot,
            shortages: res.shortages,
            message: res.message,
          });
          return;
        }
        setShortageWarning(null);
        setUploadFeedback({
          type: res.success ? 'success' : 'error',
          message: res.message,
        });
        if (res.success) setReviewAllotNo('');
      } catch (err: any) {
        setUploadFeedback({
          type: 'error',
          message: err?.message || 'Failed to approve and dispatch allotment.',
        });
      } finally {
        setActiveAction(null);
      }
    });
  };

  const manualUploads = [
    {
      id: 'roster' as const,
      title: 'Staff Roster',
      subtitle: 'Branch SCR, TSE, and DSA assignments (.xlsx)',
      icon: Users,
      loadingText: 'Uploading...',
      onChange: handleRosterUpload,
    },
    {
      id: 'transfers' as const,
      title: 'Transfer Ledger',
      subtitle: 'Allotment dispatch & branch transfer sheet (.xlsx)',
      icon: Truck,
      loadingText: 'Syncing...',
      onChange: handleTransfersUpload,
    },
    {
      id: 'sales' as const,
      title: 'Sales Ledger',
      subtitle: 'Customer sales & order settlement sheet (.xlsx)',
      icon: FileSpreadsheet,
      loadingText: 'Ingesting...',
      onChange: handleSalesUpload,
    },
  ];

  const hasRunningLegacyWorker = Boolean(scraperStatus?.isRunning || aftersalesStatus?.isRunning);

  return (
    <div className="space-y-5 pb-12">
      {/* ── Page Header ───────────────────────────────────────── */}
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0 mt-0.5">
          <Layers className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            SHS Ledgers &amp; CRM Sync
          </h1>
          <p className="text-sm text-slate-600 mt-1 max-w-2xl">
            Monitor automated Bluetti CRM synchronization, approve HQ allotment dispatches, or upload fallback Excel ledgers.
          </p>
        </div>
      </div>

      {/* ── Viewer Role Notice ────────────────────────────────── */}
      {isViewer && (
        <div
          role="status"
          className="px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-xs font-medium text-amber-900 flex items-center gap-2.5"
        >
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            You are signed in with a read-only <strong>Viewer</strong> role. Sync triggers and uploads are disabled.
          </span>
        </div>
      )}

      {/* ── Feedback Banner ───────────────────────────────────── */}
      {uploadFeedback && (
        <div
          role="status"
          className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            uploadFeedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
              : uploadFeedback.type === 'error'
                ? 'bg-red-50 text-red-900 border-red-200'
                : 'bg-blue-50 text-blue-900 border-blue-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {uploadFeedback.type === 'success' && (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            {uploadFeedback.type === 'error' && (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{uploadFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setUploadFeedback(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded-md hover:bg-black/5 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ── Zone 1: Primary Cloud CRM Auto-Sync ───────────────── */}
      <CloudAutoSyncPanel isAdmin={isAdmin} />

      {/* ── Zone 2: Operational Dispatch & Fallback Uploads ───── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Manual Allotment Approval & Dispatch */}
        <section
          aria-labelledby="manual-allot-heading"
          className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col justify-between gap-5"
        >
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-800 flex items-center justify-center shrink-0 mt-0.5">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <div>
                  <h2 id="manual-allot-heading" className="text-sm font-bold text-slate-900">
                    Manual Allotment Dispatch
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Verify a specific Bluetti CRM allotment reference and dispatch its stock from Main Warehouse to the receiving branch.
                  </p>
                </div>
              </div>
              {!isAdmin && (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600 shrink-0">
                  Admin only
                </span>
              )}
            </div>

            {shortageWarning && (
              <div
                role="alert"
                className="p-4 rounded-xl border bg-amber-50 border-amber-200 text-amber-950 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-xs font-bold">
                        Warehouse Shortage — Allotment #{shortageWarning.allotNo}
                      </p>
                      <p className="text-xs text-amber-900 mt-0.5">
                        Review the shortfall below before confirming auto-inbound.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShortageWarning(null)}
                    aria-label="Dismiss shortage warning"
                    className="p-1 text-amber-700 hover:text-amber-950 rounded-md cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="overflow-x-auto bg-white border border-amber-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-amber-50 text-amber-950 border-b border-amber-200">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Part SKU</th>
                        <th className="px-3 py-2 font-semibold text-right">Req</th>
                        <th className="px-3 py-2 font-semibold text-right">Avail</th>
                        <th className="px-3 py-2 font-semibold text-right">Short</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-100">
                      {shortageWarning.shortages.map((item) => (
                        <tr key={item.sku}>
                          <td className="px-3 py-2 font-mono font-medium text-slate-900">{item.sku}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{item.requestedQty}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{item.availableQty}</td>
                          <td className="px-3 py-2 text-right tabular-nums font-semibold text-red-700">
                            {item.shortfall}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShortageWarning(null)}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-300 bg-white text-amber-900 hover:bg-amber-100 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => handleApproveAllotment(shortageWarning.allotNo, true)}
                    className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                  >
                    {isPending ? 'Processing...' : 'Confirm Auto-Inbound & Dispatch'}
                  </button>
                </div>
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleApproveAllotment(reviewAllotNo);
            }}
            className="space-y-2"
          >
            <label htmlFor="manual-allot-input" className="block text-xs font-semibold text-slate-700">
              Allotment Reference Number
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="manual-allot-input"
                type="text"
                placeholder="e.g., RK202612010045"
                value={reviewAllotNo}
                onChange={(e) => setReviewAllotNo(e.target.value)}
                disabled={isPending || !isAdmin}
                className="flex-1 px-3.5 py-2 bg-white border border-slate-300 rounded-lg text-xs font-mono text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={isPending || !reviewAllotNo.trim() || !isAdmin}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-1"
              >
                {activeAction === 'approve' && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Verify &amp; Dispatch</span>
              </button>
            </div>
          </form>
        </section>

        {/* Manual Excel Ledger Import (Unified Clean List) */}
        <section
          aria-labelledby="manual-imports-heading"
          className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col"
        >
          <div className="px-5 sm:px-6 pt-5 pb-3.5 border-b border-slate-100">
            <h2 id="manual-imports-heading" className="text-sm font-bold text-slate-900">
              Manual Ledger Uploads
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Optional fallback for backfilling historical CRM spreadsheets when needed.
            </p>
          </div>
          <div className="divide-y divide-slate-100 flex-1">
            {manualUploads.map((item) => {
              const Icon = item.icon;
              const isUploading = activeAction === item.id;
              return (
                <div
                  key={item.id}
                  className="px-5 sm:px-6 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900">{item.title}</p>
                      <p className="text-xs text-slate-500 truncate">{item.subtitle}</p>
                    </div>
                  </div>
                  <label
                    className={`px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 focus-within:ring-2 focus-within:ring-indigo-500 focus-within:ring-offset-1 ${
                      isPending || isViewer ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  >
                    {isUploading ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>{isUploading ? item.loadingText : 'Upload .xlsx'}</span>
                    <input
                      type="file"
                      accept=".xlsx,.xls"
                      onChange={item.onChange}
                      disabled={isPending || isViewer}
                      aria-label={`Upload ${item.title} Excel file`}
                      className="sr-only"
                    />
                  </label>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* ── Zone 3: Collapsible Advanced & Legacy Maintenance ─── */}
      <section className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
          className="w-full px-5 sm:px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50/70 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Terminal className="w-4 h-4 text-slate-600 shrink-0" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-slate-900">
                  Advanced Maintenance &amp; Legacy Local Scrapers
                </span>
                {hasRunningLegacyWorker && (
                  <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                    Worker running
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Local-PC Playwright scraper fallbacks and destructive SHS database reset.
              </p>
            </div>
          </div>
          {advancedOpen ? (
            <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
          )}
        </button>

        {advancedOpen && (
          <div className="border-t border-slate-200 divide-y divide-slate-200">
            {/* Local Playwright Workers */}
            <div className="p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900">
                  Local Playwright Scrapers (Desktop Only)
                </p>
                <p className="text-xs text-slate-600 mt-0.5 max-w-xl">
                  Superseded by Cloud CRM Auto-Sync on Vercel. Only use these when running PSMI locally with the desktop Playwright worker installed.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {scraperStatus?.isRunning ? (
                  <button
                    type="button"
                    onClick={() => setIsScraperModalOpen(true)}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    View Transfer Scraper
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRunScraper}
                    disabled={isPending || isViewer}
                    className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${activeAction === 'scraper' ? 'animate-spin' : ''}`}
                    />
                    {scraperStatus?.stage === 'PAUSED' ? 'Resume Transfer Scraper' : 'Run Transfer Scraper'}
                  </button>
                )}

                {scraperStatus && !scraperStatus.isRunning && scraperStatus.stage !== 'IDLE' && (
                  <button
                    type="button"
                    onClick={() => setIsScraperModalOpen(true)}
                    className="px-3 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer tabular-nums"
                  >
                    Log ({scraperStatus.percent}%)
                  </button>
                )}

                {aftersalesStatus?.isRunning ? (
                  <button
                    type="button"
                    onClick={() => setIsAftersalesModalOpen(true)}
                    className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    View After-Sales Scraper
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRunAftersalesScraper}
                    disabled={isPending || isViewer}
                    className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${activeAction === 'aftersales' ? 'animate-spin' : ''}`}
                    />
                    {aftersalesStatus?.stage === 'PAUSED' ? 'Resume After-Sales' : 'Scrape After-Sales'}
                  </button>
                )}

                {aftersalesStatus && !aftersalesStatus.isRunning && aftersalesStatus.stage !== 'IDLE' && (
                  <button
                    type="button"
                    onClick={() => setIsAftersalesModalOpen(true)}
                    className="px-3 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer tabular-nums"
                  >
                    After-Sales ({aftersalesStatus.progress})
                  </button>
                )}
              </div>
            </div>

            {/* Danger Zone: Reset */}
            <div className="p-5 sm:p-6 bg-red-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-xs font-bold text-red-900">Danger Zone — Reset SHS Tables</p>
                <p className="text-xs text-red-800 mt-0.5">
                  Permanently deletes stored staff rosters, CRM sales, transfer histories, and generated snapshots.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsResetModalOpen(true)}
                disabled={isPending || isViewer}
                className="px-3.5 py-2 bg-white hover:bg-red-50 border border-red-300 text-red-700 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Reset All SHS Data
              </button>
            </div>
          </div>
        )}
      </section>

      {/* ── Reset Confirmation Modal ──────────────────────────── */}
      <ConfirmModal
        isOpen={isResetModalOpen}
        onClose={() => setIsResetModalOpen(false)}
        onConfirm={handleResetDatabase}
        title="Reset All SHS Stock & Custody Records?"
        message="This action will delete all stored staff rosters, sales records, transfer histories, and generated double-entry inventory snapshots. This cannot be undone."
        confirmText="Yes, Reset Everything"
        isDestructive={true}
        isLoading={activeAction === 'reset'}
      />

      {/* ── Transfer Scraper Status Modal ─────────────────────── */}
      <ModalWrapper
        isOpen={isScraperModalOpen}
        onClose={() => setIsScraperModalOpen(false)}
        maxWidth="max-w-xl"
      >
        <div className="p-6 space-y-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">Bluetti CRM Transfer Scraper Worker</h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Local Playwright background runner synchronizing allotment transfer orders from CRM.
            </p>
          </div>
          <div className="flex items-center justify-between text-xs bg-slate-50 p-3 rounded-xl border border-slate-200">
            <span className="text-slate-700 font-medium">Worker Status</span>
            <span
              className={`px-2.5 py-0.5 rounded-full font-semibold text-xs ${
                scraperStatus?.isRunning
                  ? 'bg-emerald-100 text-emerald-800'
                  : scraperStatus?.stage === 'PAUSED'
                    ? 'bg-amber-100 text-amber-800'
                    : scraperStatus?.stage === 'COMPLETED'
                      ? 'bg-blue-100 text-blue-800'
                      : 'bg-slate-200 text-slate-700'
              }`}
            >
              {scraperStatus?.stage || 'IDLE'}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs text-slate-600 tabular-nums">
              <span>
                {scraperStatus?.stage === 'AUTHENTICATING'
                  ? 'Authenticating session...'
                  : `${scraperStatus?.progress || 0} of ${scraperStatus?.total || 0} orders processed`}
              </span>
              <span className="font-bold text-slate-900">{scraperStatus?.percent || 0}%</span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden border border-slate-200">
              <div
                className={`h-full transition-all duration-300 rounded-full ${
                  scraperStatus?.stage === 'COMPLETED'
                    ? 'bg-emerald-600'
                    : scraperStatus?.stage === 'ERROR'
                      ? 'bg-red-600'
                      : 'bg-slate-900'
                }`}
                style={{ width: `${Math.min(100, Math.max(5, scraperStatus?.percent || 5))}%` }}
              />
            </div>
          </div>

          <div className="bg-slate-900 text-slate-200 rounded-xl p-4 font-mono text-xs space-y-1 border border-slate-800">
            <div className="text-slate-400 text-xs uppercase tracking-wider mb-1 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              <span>Real-Time Worker Activity</span>
            </div>
            <p className="text-emerald-300 leading-relaxed break-words">
              {scraperStatus?.message || 'Connecting to scraper daemon...'}
            </p>
            {scraperStatus?.error && (
              <p className="text-red-300 mt-2 text-xs leading-relaxed">
                Error: {scraperStatus.error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200">
            <span className="text-xs text-slate-600">
              {scraperStatus?.isRunning
                ? 'Running in background...'
                : scraperStatus?.stage === 'PAUSED'
                  ? 'Scraper paused — ready to resume'
                  : 'Worker finished'}
            </span>
            <div className="flex items-center gap-2">
              {scraperStatus?.isRunning && (
                <button
                  type="button"
                  onClick={handlePauseScraper}
                  disabled={isViewer}
                  className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 text-xs font-semibold rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  Pause Scraper
                </button>
              )}
              {!scraperStatus?.isRunning && scraperStatus?.stage !== 'COMPLETED' && (
                <button
                  type="button"
                  onClick={handleRunScraper}
                  disabled={isPending || isViewer}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${activeAction === 'scraper' ? 'animate-spin' : ''}`}
                  />
                  Resume Scraper
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsScraperModalOpen(false)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                {scraperStatus?.isRunning ? 'Minimize' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      </ModalWrapper>

      {/* ── After-Sales Scraper Status Modal ───────────────────── */}
      <ModalWrapper
        isOpen={isAftersalesModalOpen}
        onClose={() => setIsAftersalesModalOpen(false)}
        maxWidth="max-w-xl"
      >
        <div className="p-6 space-y-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">CRM After-Sales Replacements Scraper</h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Local Playwright runner for replacement swaps, new SN debits, and defect logs.
            </p>
          </div>
          <div className="flex items-center justify-between text-xs bg-slate-50 p-3 rounded-xl border border-slate-200">
            <span className="text-slate-700 font-medium">After-Sales Worker Status</span>
            <span
              className={`px-2.5 py-0.5 rounded-full font-semibold text-xs ${
                aftersalesStatus?.isRunning
                  ? 'bg-blue-100 text-blue-800'
                  : aftersalesStatus?.stage === 'PAUSED'
                    ? 'bg-amber-100 text-amber-800'
                    : aftersalesStatus?.stage === 'COMPLETED'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-700'
              }`}
            >
              {aftersalesStatus?.stage || 'IDLE'}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs text-slate-600 tabular-nums">
              <span>
                {aftersalesStatus?.stage === 'AUTHENTICATING'
                  ? 'Authenticating session...'
                  : `${aftersalesStatus?.progress || 0} replacement records processed`}
              </span>
              <span className="font-bold text-slate-900">{aftersalesStatus?.percent || 0}%</span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden border border-slate-200">
              <div
                className={`h-full transition-all duration-300 rounded-full ${
                  aftersalesStatus?.stage === 'COMPLETED'
                    ? 'bg-emerald-600'
                    : aftersalesStatus?.stage === 'ERROR'
                      ? 'bg-red-600'
                      : 'bg-indigo-600'
                }`}
                style={{ width: `${Math.min(100, Math.max(5, aftersalesStatus?.percent || 5))}%` }}
              />
            </div>
          </div>

          <div className="bg-slate-900 text-slate-200 rounded-xl p-4 font-mono text-xs space-y-1 border border-slate-800">
            <div className="text-slate-400 text-xs uppercase tracking-wider mb-1 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-400" />
              <span>Real-Time After-Sales Worker Activity</span>
            </div>
            <p className="text-blue-300 leading-relaxed break-words">
              {aftersalesStatus?.message || 'Connecting to aftersales scraper daemon...'}
            </p>
            {aftersalesStatus?.error && (
              <p className="text-red-300 mt-2 text-xs leading-relaxed">
                Error: {aftersalesStatus.error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200">
            <span className="text-xs text-slate-600">
              {aftersalesStatus?.isRunning
                ? 'Running in background...'
                : aftersalesStatus?.stage === 'PAUSED'
                  ? 'Scraper paused — ready to resume'
                  : 'Worker finished'}
            </span>
            <div className="flex items-center gap-2">
              {aftersalesStatus?.isRunning && (
                <button
                  type="button"
                  onClick={handlePauseAftersalesScraper}
                  disabled={isViewer}
                  className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 text-xs font-semibold rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  Pause Scraper
                </button>
              )}
              {!aftersalesStatus?.isRunning && aftersalesStatus?.stage !== 'COMPLETED' && (
                <button
                  type="button"
                  onClick={handleRunAftersalesScraper}
                  disabled={isPending || isViewer}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${activeAction === 'aftersales' ? 'animate-spin' : ''}`}
                  />
                  Resume Scraper
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsAftersalesModalOpen(false)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                {aftersalesStatus?.isRunning ? 'Minimize' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      </ModalWrapper>
    </div>
  );
}
