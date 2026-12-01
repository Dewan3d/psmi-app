'use client';

// ============================================================
// PSMI System — SHS Ledgers (/shs/ledgers)
// ============================================================

import { useState, useTransition, useEffect } from 'react';
import {
  Zap,
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Users,
  Truck,
  ChevronRight,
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

  return (
    <div className="space-y-6">
      {isViewer && (
        <div
          role="status"
          className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-800 flex items-center gap-2.5"
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
          <span>
            You are signed in with a read-only <strong>Viewer</strong> role.
          </span>
        </div>
      )}

      {shortageWarning && (
        <div
          role="alert"
          className="p-4 rounded-xl border bg-amber-50 border-amber-300 text-amber-950 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold">
                  Main Warehouse Stock Shortage for Allotment #{shortageWarning.allotNo}
                </p>
                <p className="text-xs text-amber-800 mt-0.5">
                  Review the non-serialized parts shortfall below before confirming auto-inbound.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShortageWarning(null)}
              aria-label="Dismiss shortage warning"
              className="p-1 text-amber-700 hover:text-amber-950 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="overflow-x-auto bg-white border border-amber-200 rounded-lg">
            <table className="w-full text-xs text-left">
              <thead className="bg-amber-100/70 text-amber-900">
                <tr>
                  <th className="px-3 py-2 font-semibold">Part SKU</th>
                  <th className="px-3 py-2 font-semibold text-right">Requested</th>
                  <th className="px-3 py-2 font-semibold text-right">Available (Main Warehouse)</th>
                  <th className="px-3 py-2 font-semibold text-right">Shortfall</th>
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
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-300 bg-white text-amber-900 hover:bg-amber-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={() => handleApproveAllotment(shortageWarning.allotNo, true)}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
            >
              {isPending ? 'Processing...' : 'Confirm Auto-Inbound & Dispatch'}
            </button>
          </div>
        </div>
      )}

      {/* ── Phase 0: Cloud CRM Auto-Sync API Panel ───────────── */}
      <CloudAutoSyncPanel isAdmin={isAdmin} />

      {/* ── Automated Double-Entry Ledger Control Card ────────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <span className="p-2.5 bg-slate-100 border border-slate-200 rounded-xl text-slate-900 shrink-0">
            <Zap className="w-5 h-5" />
          </span>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-lg font-semibold text-slate-900">
              Automated Double-Entry Ledger Control
            </h1>
            <span className="rounded-full bg-emerald-100 px-3 py-0.5 text-xs font-semibold text-emerald-700 font-mono">
              Playwright Worker
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {/* Transfer Scraper Controls */}
          {scraperStatus?.isRunning ? (
            <button
              type="button"
              onClick={() => setIsScraperModalOpen(true)}
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition inline-flex items-center gap-2 shadow-sm cursor-pointer"
            >
              <RefreshCw className="w-4 h-4 animate-spin" />
              View Transfer Scraper
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRunScraper}
              disabled={isPending || isViewer}
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition inline-flex items-center gap-2 shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw
                className={`w-4 h-4 ${activeAction === 'scraper' ? 'animate-spin' : ''}`}
              />
              {scraperStatus?.stage === 'PAUSED' ? 'Resume Auto-Scraper' : 'Run Auto-Scraper'}
            </button>
          )}

          {scraperStatus && !scraperStatus.isRunning && scraperStatus.stage !== 'IDLE' && (
            <button
              type="button"
              onClick={() => setIsScraperModalOpen(true)}
              className="px-3.5 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-medium rounded-lg transition cursor-pointer"
            >
              Transfers ({scraperStatus.percent}%)
            </button>
          )}

          {/* After-Sales Scraper Controls */}
          {aftersalesStatus?.isRunning ? (
            <button
              type="button"
              onClick={() => setIsAftersalesModalOpen(true)}
              className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition inline-flex items-center gap-2 shadow-sm cursor-pointer"
            >
              <RefreshCw className="w-4 h-4 animate-spin" />
              Aftersales Scraper Live
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRunAftersalesScraper}
              disabled={isPending || isViewer}
              className="px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-sm font-medium rounded-lg transition inline-flex items-center gap-2 shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw
                className={`w-4 h-4 ${activeAction === 'aftersales' ? 'animate-spin' : ''}`}
              />
              {aftersalesStatus?.stage === 'PAUSED'
                ? 'Resume After-Sales'
                : 'Scrape After-Sales'}
            </button>
          )}

          {aftersalesStatus && !aftersalesStatus.isRunning && aftersalesStatus.stage !== 'IDLE' && (
            <button
              type="button"
              onClick={() => setIsAftersalesModalOpen(true)}
              className="px-3.5 py-2.5 bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 text-sm font-medium rounded-lg transition cursor-pointer"
            >
              After-Sales ({aftersalesStatus.progress} records)
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsResetModalOpen(true)}
            disabled={isPending || isViewer}
            className="px-4 py-2.5 bg-white hover:bg-red-50 border border-red-200 text-red-700 text-sm font-medium rounded-lg transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Reset All SHS Data
          </button>
        </div>
      </div>

      {/* ── Feedback Banner ───────────────────────────────────── */}
      {uploadFeedback && (
        <div
          role="status"
          className={`p-4 rounded-xl border text-sm font-medium flex items-center justify-between gap-3 ${
            uploadFeedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : uploadFeedback.type === 'error'
              ? 'bg-red-50 text-red-800 border-red-200'
              : 'bg-blue-50 text-blue-800 border-blue-200'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {uploadFeedback.type === 'success' && (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            )}
            {uploadFeedback.type === 'error' && (
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
            )}
            <span>{uploadFeedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setUploadFeedback(null)}
            aria-label="Dismiss feedback"
            className="p-1 text-slate-500 hover:text-slate-800 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ── Upload Cards Grid ─────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm flex flex-col justify-between gap-5">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-slate-100 rounded-xl text-slate-900">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                1. Staff Roster
              </h2>
              <code className="font-mono text-xs text-slate-500">dsa_roster.xlsx</code>
            </div>
          </div>
          <label
            className={`relative flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-900 text-sm font-medium rounded-lg transition focus-within:ring-2 focus-within:ring-slate-900 focus-within:ring-offset-2 ${
              isPending || isViewer ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            {activeAction === 'roster' ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            <span>{activeAction === 'roster' ? 'Uploading Roster...' : 'Choose Roster File'}</span>
            <input
              type="file"
              accept=".xlsx,.xls"
              onChange={handleRosterUpload}
              disabled={isPending || isViewer}
              className="sr-only"
            />
          </label>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm flex flex-col justify-between gap-5">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-slate-100 rounded-xl text-slate-900">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                2. Transfer Ledger
              </h2>
              <code className="font-mono text-xs text-slate-500">transfer_ledger.xlsx</code>
            </div>
          </div>
          <label
            className={`relative flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition focus-within:ring-2 focus-within:ring-slate-900 focus-within:ring-offset-2 ${
              isPending || isViewer ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            {activeAction === 'transfers' ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            <span>
              {activeAction === 'transfers' ? 'Syncing Transfers...' : 'Choose Transfer Ledger'}
            </span>
            <input
              type="file"
              accept=".xlsx,.xls"
              onChange={handleTransfersUpload}
              disabled={isPending || isViewer}
              className="sr-only"
            />
          </label>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm flex flex-col justify-between gap-5">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-slate-100 rounded-xl text-slate-900">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                3. Sales Ledger
              </h2>
              <code className="font-mono text-xs text-slate-500">sales_ledger.xlsx</code>
            </div>
          </div>
          <label
            className={`relative flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-900 text-sm font-medium rounded-lg transition focus-within:ring-2 focus-within:ring-slate-900 focus-within:ring-offset-2 ${
              isPending || isViewer ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            {activeAction === 'sales' ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            <span>{activeAction === 'sales' ? 'Ingesting Sales...' : 'Choose Sales Ledger'}</span>
            <input
              type="file"
              accept=".xlsx,.xls"
              onChange={handleSalesUpload}
              disabled={isPending || isViewer}
              className="sr-only"
            />
          </label>
        </div>
      </div>

      {/* ── Direct Allotment Approval Card (Admin Only) ───────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-slate-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Manual Allotment Inbound & Outbound Dispatch
            </h2>
          </div>
          {!isAdmin && (
            <span className="rounded-lg bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
              Admin Only
            </span>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleApproveAllotment(reviewAllotNo);
          }}
          className="relative flex flex-col sm:flex-row gap-2.5 max-w-lg"
        >
          <input
            id="manual-allot-input"
            type="text"
            placeholder="e.g., RK202610120045"
            value={reviewAllotNo}
            onChange={(e) => setReviewAllotNo(e.target.value)}
            disabled={isPending || !isAdmin}
            className="flex-1 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-mono placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:bg-white disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={isPending || !reviewAllotNo.trim() || !isAdmin}
            className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            {activeAction === 'approve' ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <ChevronRight className="w-4 h-4" />
            )}
            <span>Verify & Dispatch</span>
          </button>
        </form>
      </div>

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
            <h3 className="text-base font-semibold text-slate-900">Bluetti CRM Transfer Scraper Worker</h3>
            <p className="text-xs text-slate-500">Automated Playwright background runner synchronizing allotment transfer orders from CRM.</p>
          </div>
          <div className="flex items-center justify-between text-xs bg-slate-50 p-3 rounded-lg border border-slate-200">
            <span className="text-slate-600 font-medium">Worker Status</span>
            <span
              className={`px-2 py-0.5 rounded-full font-bold uppercase text-[10px] tracking-wider ${
                scraperStatus?.isRunning
                  ? 'bg-emerald-100 text-emerald-800 animate-pulse'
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
              <span className="font-bold text-slate-900">
                {scraperStatus?.percent || 0}%
              </span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden border border-slate-200">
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
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>Real-Time Worker Activity</span>
            </div>
            <p className="text-emerald-400 leading-relaxed break-words">
              {scraperStatus?.message || 'Connecting to scraper daemon...'}
            </p>
            {scraperStatus?.error && (
              <p className="text-red-400 mt-2 text-xs leading-relaxed">
                Error: {scraperStatus.error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200">
            <span className="text-xs text-slate-400">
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
                  className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-xs font-semibold rounded-lg transition cursor-pointer disabled:opacity-50"
                >
                  Pause Scraper
                </button>
              )}
              {!scraperStatus?.isRunning && scraperStatus?.stage !== 'COMPLETED' && (
                <button
                  type="button"
                  onClick={handleRunScraper}
                  disabled={isPending || isViewer}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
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
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition cursor-pointer"
              >
                {scraperStatus?.isRunning ? 'Minimize & Keep Running' : 'Close'}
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
            <h3 className="text-base font-semibold text-slate-900">CRM After-Sales Replacements Scraper</h3>
            <p className="text-xs text-slate-500">Scrapes &apos;Replacement Instead of Repair&apos; swaps from CRM, synchronizes new SN debits and defect logs.</p>
          </div>
          <div className="flex items-center justify-between text-xs bg-slate-50 p-3 rounded-lg border border-slate-200">
            <span className="text-slate-600 font-medium">After-Sales Worker Status</span>
            <span
              className={`px-2 py-0.5 rounded-full font-bold uppercase text-[10px] tracking-wider ${
                aftersalesStatus?.isRunning
                  ? 'bg-blue-100 text-blue-800 animate-pulse'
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
              <span className="font-bold text-slate-900">
                {aftersalesStatus?.percent || 0}%
              </span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden border border-slate-200">
              <div
                className={`h-full transition-all duration-300 rounded-full ${
                  aftersalesStatus?.stage === 'COMPLETED'
                    ? 'bg-emerald-600'
                    : aftersalesStatus?.stage === 'ERROR'
                    ? 'bg-red-600'
                    : 'bg-blue-600'
                }`}
                style={{ width: `${Math.min(100, Math.max(5, aftersalesStatus?.percent || 5))}%` }}
              />
            </div>
          </div>

          <div className="bg-slate-900 text-slate-200 rounded-xl p-4 font-mono text-xs space-y-1 border border-slate-800">
            <div className="text-slate-400 text-xs uppercase tracking-wider mb-1 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
              <span>Real-Time After-Sales Worker Activity</span>
            </div>
            <p className="text-blue-400 leading-relaxed break-words">
              {aftersalesStatus?.message || 'Connecting to aftersales scraper daemon...'}
            </p>
            {aftersalesStatus?.error && (
              <p className="text-red-400 mt-2 text-xs leading-relaxed">
                Error: {aftersalesStatus.error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200">
            <span className="text-xs text-slate-400">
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
                  className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-xs font-semibold rounded-lg transition cursor-pointer disabled:opacity-50"
                >
                  Pause Scraper
                </button>
              )}
              {!aftersalesStatus?.isRunning && aftersalesStatus?.stage !== 'COMPLETED' && (
                <button
                  type="button"
                  onClick={handleRunAftersalesScraper}
                  disabled={isPending || isViewer}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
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
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-lg transition cursor-pointer"
              >
                {aftersalesStatus?.isRunning ? 'Minimize & Keep Running' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      </ModalWrapper>
    </div>
  );
}
