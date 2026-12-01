'use client';

// ============================================================
// PSMI System — Phase 1: Ground Zero Baseline (/shs/ground-zero)
// ============================================================

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import {
  ShieldCheck,
  Upload,
  Download,
  ScanBarcode,
  Lock,
  Unlock,
  AlertTriangle,
  CheckCircle2,
  Package,
  RefreshCw,
  Search,
  X,
  ArrowRightLeft,
  ArrowRight,
  Inbox,
  ShieldAlert,
  Camera,
} from 'lucide-react';
import { BluettiCameraScanner } from '@/components/shs/bluetti-camera-scanner';
import {
  getGroundZeroOverviewAction,
  importGroundZeroExcelAction,
  runVerifyModeScanAction,
  saveVerifyModeSessionAction,
  getVerifyModeSessionsAction,
  approveVerifyModeSessionAction,
  getUnclaimedPoolAction,
  assignUnclaimedSerialAction,
  lockGroundZeroBaselineAction,
  unlockGroundZeroBaselineAction,
  runOngoingSerialGuardAction,
  getSerialGuardAlertsAction,
  resolveSerialGuardAlertAction,
  type GroundZeroOverview,
  type GroundZeroBaselineRow,
  type VerifyClassificationResult,
} from '@/actions/shs/ground-zero';
import { useUser } from '../../components/user-context';

type ActiveTab = 'matrix' | 'verify' | 'unclaimed' | 'lock';

export default function GroundZeroBaselinePage() {
  const { isAdmin, isScr } = useUser();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('matrix');
  const [overview, setOverview] = useState<GroundZeroOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Matrix filters
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [skuSearch, setSkuSearch] = useState('');
  const [inspectingRow, setInspectingRow] = useState<GroundZeroBaselineRow | null>(null);

  // Verify Mode state
  const [verifyBranch, setVerifyBranch] = useState('');
  const [verifySku, setVerifySku] = useState('');
  const [scanInput, setScanInput] = useState('');
  const [verifyNotes, setVerifyNotes] = useState('');
  const [verifyResult, setVerifyResult] = useState<VerifyClassificationResult | null>(null);
  const [verifySessions, setVerifySessions] = useState<any[]>([]);
  const [showAllVerifySkus, setShowAllVerifySkus] = useState(false);
  const [lastSavedSku, setLastSavedSku] = useState<string | null>(null);
  const [verifyCameraOpen, setVerifyCameraOpen] = useState(false);

  // Unclaimed Pool state
  const [unclaimedRows, setUnclaimedRows] = useState<any[]>([]);
  const [unclaimedTotal, setUnclaimedTotal] = useState(0);
  const [unclaimedSearch, setUnclaimedSearch] = useState('');
  const [assignBranchMap, setAssignBranchMap] = useState<Record<string, string>>({});

  // Lock & Serial Guard state
  const [asOfDateInput, setAsOfDateInput] = useState(() => {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 16);
  });
  const [lockNotes, setLockNotes] = useState('');
  const [serialAlerts, setSerialAlerts] = useState<any[]>([]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const ov = await getGroundZeroOverviewAction();
      setOverview(ov);
      if (ov.config?.as_of_date) {
        const d = new Date(ov.config.as_of_date);
        d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
        setAsOfDateInput(d.toISOString().slice(0, 16));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    const s = await getVerifyModeSessionsAction();
    setVerifySessions(s);
  }, []);

  const loadUnclaimed = useCallback(async (search = '') => {
    const res = await getUnclaimedPoolAction({ search, page: 1 });
    setUnclaimedRows(res.rows);
    setUnclaimedTotal(res.total);
  }, []);

  const loadAlerts = useCallback(async () => {
    const a = await getSerialGuardAlertsAction();
    setSerialAlerts(a);
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  // SCR users are scoped strictly to Verify Mode for their assigned branch
  useEffect(() => {
    if (isScr) {
      setActiveTab('verify');
    }
  }, [isScr]);

  useEffect(() => {
    if (overview?.migrationNeeded) return;
    if (activeTab === 'verify') loadSessions();
    if (activeTab === 'unclaimed') loadUnclaimed(unclaimedSearch);
    if (activeTab === 'lock') loadAlerts();
  }, [activeTab, overview?.migrationNeeded, loadSessions, loadUnclaimed, loadAlerts, unclaimedSearch]);

  const uniqueBranches = useMemo(() => {
    if (!overview) return [];
    return Array.from(new Set(overview.rows.map((r) => r.branch))).sort();
  }, [overview]);

  useEffect(() => {
    if (isScr && uniqueBranches.length === 1 && !verifyBranch) {
      setVerifyBranch(uniqueBranches[0]);
    }
  }, [isScr, uniqueBranches, verifyBranch]);

  const branchSerializedRows = useMemo(() => {
    if (!overview || !verifyBranch) return [];
    return overview.rows
      .filter((r) => r.branch === verifyBranch && r.is_serialized)
      .sort((a, b) => {
        const rank = (s: string) =>
          s === 'SHORTFALL' ? 0 : s === 'SURPLUS' ? 1 : s === 'MATCHED' ? 2 : 3;
        const rDiff = rank(a.status) - rank(b.status);
        return rDiff !== 0 ? rDiff : a.sku.localeCompare(b.sku);
      });
  }, [overview, verifyBranch]);

  const flaggedBranchRows = useMemo(
    () => branchSerializedRows.filter((r) => r.status === 'SHORTFALL' || r.status === 'SURPLUS'),
    [branchSerializedRows]
  );

  const visibleVerifyQueueRows = useMemo(
    () => (showAllVerifySkus || flaggedBranchRows.length === 0 ? branchSerializedRows : flaggedBranchRows),
    [showAllVerifySkus, flaggedBranchRows, branchSerializedRows]
  );

  const selectedVerifyRow = useMemo(
    () => branchSerializedRows.find((r) => r.sku === verifySku) || null,
    [branchSerializedRows, verifySku]
  );

  const submittedSkuSet = useMemo(() => {
    const s = new Set<string>();
    for (const sess of verifySessions) {
      if (sess.branch === verifyBranch && (sess.status === 'PENDING_REVIEW' || sess.status === 'APPROVED')) {
        s.add(sess.sku);
      }
    }
    return s;
  }, [verifySessions, verifyBranch]);

  const liveParsedScan = useMemo(() => {
    const rawTokens = scanInput
      .split(/[\s,;]+/)
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length >= 4);
    const seen = new Set<string>();
    const unique: string[] = [];
    let duplicates = 0;
    for (const tok of rawTokens) {
      if (seen.has(tok)) {
        duplicates += 1;
      } else {
        seen.add(tok);
        unique.push(tok);
      }
    }
    return { unique, duplicates };
  }, [scanInput]);

  const nextFlaggedSku = useMemo(() => {
    return (
      flaggedBranchRows.find(
        (r) => r.sku !== verifySku && !submittedSkuSet.has(r.sku)
      ) || null
    );
  }, [flaggedBranchRows, verifySku, submittedSkuSet]);

  const handleSelectVerifySku = (nextSku: string) => {
    if (nextSku === verifySku) return;
    if (scanInput.trim().length > 0) {
      const ok = window.confirm(
        `You have ${liveParsedScan.unique.length} unsaved scanned serial(s) for ${verifySku || 'the current SKU'}. Switch to ${nextSku} and clear them?`
      );
      if (!ok) return;
    }
    setVerifySku(nextSku);
    setScanInput('');
    setVerifyNotes('');
    setVerifyResult(null);
    setLastSavedSku(null);
  };

  const handleRemoveScannedSerial = (snToRemove: string) => {
    const remaining = liveParsedScan.unique.filter((s) => s !== snToRemove);
    setScanInput(remaining.join('\n'));
    setVerifyResult(null);
  };

  const filteredMatrixRows = useMemo(() => {
    if (!overview) return [];
    const q = skuSearch.trim().toLowerCase();
    return overview.rows.filter((r) => {
      if (branchFilter !== 'ALL' && r.branch !== branchFilter) return false;
      if (statusFilter === 'ACCESSORIES' && r.is_serialized) return false;
      if (statusFilter === 'FLAGGED' && !(r.is_serialized && (r.status === 'SHORTFALL' || r.status === 'SURPLUS'))) {
        return false;
      }
      if (
        statusFilter !== 'ALL' &&
        statusFilter !== 'ACCESSORIES' &&
        statusFilter !== 'FLAGGED' &&
        r.status !== statusFilter
      ) {
        return false;
      }
      if (q && !r.sku.toLowerCase().includes(q) && !r.branch.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [overview, branchFilter, statusFilter, skuSearch]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setBanner(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await importGroundZeroExcelAction(fd);
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await loadOverview();
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleExportRowExcel = (row: GroundZeroBaselineRow) => {
    const sheetRows = row.confirmed_serials.map((s) => ({
      '#': s.num,
      Branch: row.branch,
      SKU: row.sku,
      'Serial Number': s.sn,
      Holder: s.holder,
      Role: s.role,
      Source: s.source,
      'Physical Target (P)': row.physical_qty,
      'System Count (N)': row.system_qty,
      Variance: row.variance,
    }));
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(
      sheetRows.length > 0
        ? sheetRows
        : [{ Branch: row.branch, SKU: row.sku, Note: '0 serial numbers currently in system' }]
    );
    XLSX.utils.book_append_sheet(wb, ws, 'Numbered Serials');
    XLSX.writeFile(wb, `GroundZero_${row.branch}_${row.sku}.xlsx`);
  };

  const handleExportAllFlaggedExcel = () => {
    if (!overview) return;
    const flagged = overview.rows.filter(
      (r) => r.is_serialized && (r.status === 'SHORTFALL' || r.status === 'SURPLUS')
    );
    const summaryRows = flagged.map((r) => ({
      Branch: r.branch,
      SKU: r.sku,
      Status: r.status,
      'Physical (P)': r.physical_qty,
      'System (N)': r.system_qty,
      'Variance (N - P)': r.variance,
    }));
    const detailRows: any[] = [];
    for (const r of flagged) {
      for (const s of r.confirmed_serials) {
        detailRows.push({
          Branch: r.branch,
          SKU: r.sku,
          Status: r.status,
          '#': s.num,
          'Serial Number': s.sn,
          Holder: s.holder,
          Role: s.role,
          Source: s.source,
        });
      }
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Flagged Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detailRows), 'Numbered Serial Lists');
    XLSX.writeFile(wb, `GroundZero_Flagged_Matrix_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleJumpToVerify = (row: GroundZeroBaselineRow) => {
    setVerifyBranch(row.branch);
    setVerifySku(row.sku);
    setScanInput('');
    setVerifyResult(null);
    setActiveTab('verify');
  };

  const handleClassifyScan = async () => {
    if (!verifyBranch || !verifySku) {
      setBanner({ type: 'error', message: 'Select a Branch and SKU first.' });
      return;
    }
    const tokens = scanInput
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setBusy(true);
    setBanner(null);
    try {
      const res = await runVerifyModeScanAction({
        branch: verifyBranch,
        sku: verifySku,
        scannedSerials: tokens,
      });
      if (res.success && res.result) {
        setVerifyResult(res.result);
      } else {
        setBanner({ type: 'error', message: res.message || 'Classification failed.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveVerifySession = async () => {
    if (!verifyResult) return;
    setBusy(true);
    try {
      const savedSku = verifyResult.sku;
      const res = await saveVerifyModeSessionAction({
        result: verifyResult,
        notes: verifyNotes,
      });
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        setScanInput('');
        setVerifyNotes('');
        setVerifyResult(null);
        setLastSavedSku(savedSku);
        await Promise.all([loadSessions(), loadOverview()]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApproveSession = async (sessionId: string) => {
    setBusy(true);
    try {
      const res = await approveVerifyModeSessionAction(sessionId);
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        await Promise.all([loadSessions(), loadOverview()]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAssignUnclaimed = async (sn: string) => {
    const targetBranch = assignBranchMap[sn];
    if (!targetBranch) {
      setBanner({ type: 'error', message: 'Choose a destination branch first.' });
      return;
    }
    setBusy(true);
    try {
      const res = await assignUnclaimedSerialAction(sn, targetBranch);
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        await Promise.all([loadUnclaimed(unclaimedSearch), loadOverview()]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleLockBaseline = async () => {
    setBusy(true);
    try {
      const res = await lockGroundZeroBaselineAction({
        asOfDate: asOfDateInput,
        notes: lockNotes,
      });
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await loadOverview();
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockBaseline = async () => {
    setBusy(true);
    try {
      const res = await unlockGroundZeroBaselineAction();
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await loadOverview();
    } finally {
      setBusy(false);
    }
  };

  const handleRunSerialGuard = async () => {
    setBusy(true);
    try {
      const res = await runOngoingSerialGuardAction();
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      await Promise.all([loadAlerts(), loadOverview()]);
    } finally {
      setBusy(false);
    }
  };

  const isLocked = Boolean(overview?.config?.is_locked);

  return (
    <div className="space-y-6 apple-page-back">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700">
            {isScr ? <ScanBarcode className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
          </div>
          <div>
            {isScr ? (
              <>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold text-slate-900">
                    {verifyBranch ? `${verifyBranch} — Stock Verification` : 'Branch Stock Verification'}
                  </h1>
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                    Verify Mode
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Pick a flagged product below, scan every physical box currently on your shelf, and submit to HQ for reconciliation.
                </p>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <h1 className="text-xl font-bold text-slate-900">Ground Zero Baseline</h1>
                  {isLocked ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                      <Lock className="w-3 h-3" /> LOCKED
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                      DRAFT / DRY-RUN
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Import verified physical counts from your Branch Summary Excel, compare numbered CRM serials against physical counts, verify exceptions, and lock your opening baseline.
                </p>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls"
            onChange={handleFileUpload}
            className="hidden"
          />
          {isAdmin && (
            <button
              type="button"
              disabled={busy || isLocked || overview?.migrationNeeded}
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white inline-flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              {busy ? 'Importing...' : 'Import Branch Summary (.xlsx)'}
            </button>
          )}
          <button
            type="button"
            disabled={!overview || overview.rows.length === 0}
            onClick={handleExportAllFlaggedExcel}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export Flagged Excel
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={loadOverview}
            className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Migration Needed Banner */}
      {overview?.migrationNeeded && (
        <div className="p-4 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs space-y-1.5">
          <p className="font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-700" />
            Phase 1 SQL Migration Required
          </p>
          <p>
            Run <code>psmi-app/supabase/migrations/20261128_phase1_ground_zero_baseline.sql</code>{' '}
            in your Supabase SQL Editor, then click <strong>Refresh</strong> above.
          </p>
        </div>
      )}

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-lg border text-xs font-medium flex items-center justify-between gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{banner.message}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* KPI Summary Strip: Compact progress bar for SCR, full 6-card overview for Admin */}
      {!overview?.migrationNeeded && isScr && (
        <div className="p-4 rounded-xl border border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="font-semibold text-slate-900">
              Verification Progress:{' '}
              <span className="text-indigo-700 tabular-nums">
                {flaggedBranchRows.filter((r) => submittedSkuSet.has(r.sku)).length} /{' '}
                {flaggedBranchRows.length} flagged SKUs submitted
              </span>
            </span>
            <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 font-semibold">
              {overview?.counts.shortfalls ?? 0} Extra Physical (Shortfalls)
            </span>
            <span className="px-2 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-800 font-semibold">
              {overview?.counts.surpluses ?? 0} Missing from Shelf (Surpluses)
            </span>
          </div>
          {flaggedBranchRows.length > 0 && (
            <div className="w-full sm:w-44 h-2 rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full bg-emerald-600 transition-all"
                style={{
                  width: `${Math.round(
                    (flaggedBranchRows.filter((r) => submittedSkuSet.has(r.sku)).length /
                      flaggedBranchRows.length) *
                      100
                  )}%`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {!overview?.migrationNeeded && !isScr && (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="p-3.5 rounded-xl border border-slate-200 bg-white">
            <p className="text-[11px] font-semibold text-slate-500">Branches</p>
            <p className="text-2xl font-bold text-slate-900 mt-0.5 tabular-nums">
              {overview?.counts.branches ?? 0}
            </p>
            <p className="text-[11px] text-slate-400 truncate">
              {overview?.config?.source_filename || 'No sheet imported yet'}
            </p>
          </div>
          <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/50">
            <p className="text-[11px] font-semibold text-emerald-700">Matched (N = P)</p>
            <p className="text-2xl font-bold text-emerald-900 mt-0.5 tabular-nums">
              {overview?.counts.matched ?? 0}
            </p>
            <p className="text-[11px] text-emerald-700">
              +{overview?.counts.verified ?? 0} verified/locked
            </p>
          </div>
          <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/50">
            <p className="text-[11px] font-semibold text-amber-700">Shortfalls (N &lt; P)</p>
            <p className="text-2xl font-bold text-amber-900 mt-0.5 tabular-nums">
              {overview?.counts.shortfalls ?? 0}
            </p>
            <p className="text-[11px] text-amber-700">Unlisted boxes to scan</p>
          </div>
          <div className="p-3.5 rounded-xl border border-red-200 bg-red-50/50">
            <p className="text-[11px] font-semibold text-red-700">Surpluses (N &gt; P)</p>
            <p className="text-2xl font-bold text-red-900 mt-0.5 tabular-nums">
              {overview?.counts.surpluses ?? 0}
            </p>
            <p className="text-[11px] text-red-700">Missing boxes to move</p>
          </div>
          <div className="p-3.5 rounded-xl border border-slate-200 bg-white">
            <p className="text-[11px] font-semibold text-slate-500">Unclaimed Pool</p>
            <p className="text-2xl font-bold text-slate-900 mt-0.5 tabular-nums">
              {overview?.counts.unclaimed ?? 0}
            </p>
            <p className="text-[11px] text-slate-400">Non-branch &amp; surplus SNs</p>
          </div>
          <div className="p-3.5 rounded-xl border border-slate-200 bg-white">
            <p className="text-[11px] font-semibold text-slate-500">Pending Reviews</p>
            <p className="text-2xl font-bold text-slate-900 mt-0.5 tabular-nums">
              {overview?.counts.pendingVerifications ?? 0}
            </p>
            <p className="text-[11px] text-slate-400">
              {overview?.counts.openAlerts ?? 0} serial guard alerts
            </p>
          </div>
        </div>
      )}

      {/* Tabs Card */}
      {!overview?.migrationNeeded && (
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          {!isScr && (
            <div className="p-3.5 border-b border-slate-200 flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'matrix', label: '1. Ground Zero Matrix', icon: Package },
                  { id: 'verify', label: '2. Verify Mode (Exception Scan)', icon: ScanBarcode },
                  { id: 'unclaimed', label: `3. Unclaimed Pool (${overview?.counts.unclaimed ?? 0})`, icon: Inbox },
                  { id: 'lock', label: '4. Lock & Serial Guard', icon: Lock },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer transition ${
                      activeTab === tab.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>
          )}

          {/* TAB 1: GROUND ZERO MATRIX */}
          {activeTab === 'matrix' && (
            <div>
              <div className="p-3.5 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center gap-2">
                <select
                  value={branchFilter}
                  onChange={(e) => setBranchFilter(e.target.value)}
                  className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="ALL">All Branches ({uniqueBranches.length})</option>
                  {uniqueBranches.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="FLAGGED">Flagged Only (N ≠ P)</option>
                  <option value="SHORTFALL">Shortfall (N &lt; P)</option>
                  <option value="SURPLUS">Surplus (N &gt; P)</option>
                  <option value="MATCHED">Matched (N = P)</option>
                  <option value="VERIFIED">Verified</option>
                  <option value="ACCESSORIES">Accessories Only</option>
                </select>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={skuSearch}
                    onChange={(e) => setSkuSearch(e.target.value)}
                    placeholder="Filter SKU or branch..."
                    className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white w-56"
                  />
                </div>
                <span className="ml-auto text-xs text-slate-500">
                  Showing <strong>{filteredMatrixRows.length}</strong> rows
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Branch</th>
                      <th className="px-4 py-2.5 font-semibold">SKU</th>
                      <th className="px-4 py-2.5 font-semibold">Type</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Physical (P)</th>
                      <th className="px-4 py-2.5 font-semibold text-right">System SNs (N)</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Variance</th>
                      <th className="px-4 py-2.5 font-semibold">Status</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredMatrixRows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                          {overview && overview.rows.length === 0
                            ? 'Click "Import BRANCH SUMARRY 2 (.xlsx)" above to generate your Numbered Ground Zero Matrix.'
                            : 'No rows match the selected filters.'}
                        </td>
                      </tr>
                    ) : (
                      filteredMatrixRows.map((row) => (
                        <tr key={row.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-semibold text-slate-900">{row.branch}</td>
                          <td className="px-4 py-2.5 font-mono text-slate-800">{row.sku}</td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                row.is_serialized
                                  ? 'bg-indigo-50 text-indigo-700'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {row.is_serialized ? 'Serialized' : 'Accessory'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right font-bold tabular-nums text-slate-900">
                            {row.physical_qty}
                          </td>
                          <td className="px-4 py-2.5 text-right font-bold tabular-nums text-slate-700">
                            {row.system_qty}
                          </td>
                          <td
                            className={`px-4 py-2.5 text-right font-bold tabular-nums ${
                              row.variance === 0
                                ? 'text-emerald-700'
                                : row.variance < 0
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {row.variance > 0 ? `+${row.variance}` : row.variance}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                row.status === 'MATCHED' || row.status === 'VERIFIED' || row.status === 'LOCKED'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : row.status === 'SHORTFALL'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-red-100 text-red-800'
                              }`}
                            >
                              {row.status}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                            {row.is_serialized && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setInspectingRow(row)}
                                  className="px-2 py-1 text-[11px] font-semibold rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer"
                                >
                                  1..{row.confirmed_serials.length} List
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleExportRowExcel(row)}
                                  className="px-2 py-1 text-[11px] font-semibold rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer"
                                >
                                  Excel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleJumpToVerify(row)}
                                  className="px-2 py-1 text-[11px] font-semibold rounded bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
                                >
                                  Verify
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 2: VERIFY MODE (GUIDED SPLIT WORKSPACE) */}
          {activeTab === 'verify' && (
            <div className="p-5 space-y-6">
              {/* Branch selector for Admins (SCR is auto-locked to their assigned branch) */}
              {!isScr && (
                <div className="flex flex-wrap items-center gap-3 pb-4 border-b border-slate-200">
                  <label className="text-xs font-semibold text-slate-700">Branch to Verify:</label>
                  <select
                    value={verifyBranch}
                    onChange={(e) => {
                      setVerifyBranch(e.target.value);
                      setVerifySku('');
                      setScanInput('');
                      setVerifyNotes('');
                      setVerifyResult(null);
                      setLastSavedSku(null);
                    }}
                    className="text-xs px-3 py-1.5 rounded-lg border border-slate-300 bg-white min-w-[200px]"
                  >
                    <option value="">Select branch...</option>
                    {uniqueBranches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Full-Width SKU Verification List (each SKU opens its own dedicated page) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      SKUs Needing Verification ({flaggedBranchRows.length})
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Tap any product below to open its dedicated scan &amp; verification page.
                    </p>
                  </div>
                  {branchSerializedRows.length > flaggedBranchRows.length && (
                    <button
                      type="button"
                      onClick={() => setShowAllVerifySkus((v) => !v)}
                      className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer shrink-0"
                    >
                      {showAllVerifySkus
                        ? `Flagged Only (${flaggedBranchRows.length})`
                        : `Show All (${branchSerializedRows.length})`}
                    </button>
                  )}
                </div>

                {!verifyBranch ? (
                  <div className="p-8 rounded-xl border border-dashed border-slate-300 text-center text-xs text-slate-400">
                    Select a branch above to load its flagged SKUs.
                  </div>
                ) : visibleVerifyQueueRows.length === 0 ? (
                  <div className="p-8 rounded-xl border border-emerald-200 bg-emerald-50/60 text-center text-xs text-emerald-800">
                    All serialized SKUs for <strong>{verifyBranch}</strong> match physical counts!
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {visibleVerifyQueueRows.map((row) => {
                      const isSubmitted = submittedSkuSet.has(row.sku);
                      const diff = Math.abs(row.variance);
                      const plainReason =
                        row.status === 'SHORTFALL'
                          ? `${diff} extra physical box${diff === 1 ? '' : 'es'} not in CRM`
                          : row.status === 'SURPLUS'
                            ? `${diff} CRM serial${diff === 1 ? '' : 's'} missing from shelf`
                            : row.status === 'VERIFIED' || row.status === 'LOCKED'
                              ? 'Verified'
                              : 'Counts match (spot-check optional)';

                      return (
                        <Link
                          key={row.id}
                          href={`/shs/ground-zero/${encodeURIComponent(row.sku)}?branch=${encodeURIComponent(verifyBranch)}`}
                          className="group block p-4 rounded-xl border border-slate-200 bg-white hover:border-indigo-400 hover:shadow-md transition"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-mono text-xs font-bold text-slate-900 break-all group-hover:text-indigo-700">
                              {row.sku}
                            </span>
                            {row.status === 'VERIFIED' || row.status === 'LOCKED' ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-800 shrink-0">
                                Verified
                              </span>
                            ) : isSubmitted ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-100 text-blue-800 shrink-0">
                                Submitted
                              </span>
                            ) : row.status === 'SHORTFALL' ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 shrink-0">
                                Shortfall
                              </span>
                            ) : row.status === 'SURPLUS' ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-100 text-red-800 shrink-0">
                                Surplus
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 shrink-0">
                                Matched
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-600 mt-1.5">{plainReason}</p>
                          <div className="flex items-center justify-between text-[11px] mt-3 pt-2 border-t border-slate-100 text-slate-500">
                            <span>
                              Scan <strong className="text-slate-900">{row.physical_qty}</strong>{' '}
                              box{row.physical_qty === 1 ? '' : 'es'} (CRM: {row.system_qty})
                            </span>
                            <span className="inline-flex items-center gap-1 font-semibold text-indigo-600 group-hover:translate-x-0.5 transition-transform">
                              Verify <ArrowRight className="w-3.5 h-3.5" />
                            </span>
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Saved Sessions Table */}
              <div className="border-t border-slate-200 pt-5 space-y-2.5">
                <h3 className="text-xs font-bold text-slate-900">
                  Saved Verify Mode Sessions ({verifySessions.length})
                </h3>
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2">Branch / SKU</th>
                        <th className="px-3 py-2">Scanned By</th>
                        <th className="px-3 py-2">Breakdown</th>
                        <th className="px-3 py-2">Status</th>
                        {isAdmin && <th className="px-3 py-2 text-right">Admin Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {verifySessions.length === 0 ? (
                        <tr>
                          <td
                            colSpan={isAdmin ? 5 : 4}
                            className="px-3 py-6 text-center text-slate-400"
                          >
                            No Verify Mode sessions saved yet.
                          </td>
                        </tr>
                      ) : (
                        verifySessions.map((s) => (
                          <tr key={s.id}>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-slate-900">{s.branch}</div>
                              <div className="font-mono text-[11px] text-slate-500">{s.sku}</div>
                            </td>
                            <td className="px-3 py-2 text-slate-600">{s.scanned_by || '—'}</td>
                            <td className="px-3 py-2">
                              <div className="flex flex-wrap gap-1 text-[10px] font-semibold">
                                <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                                  Matched: {(s.matched_serials || []).length}
                                </span>
                                {(s.found_in_unclaimed || []).length > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                    Unclaimed: {(s.found_in_unclaimed || []).length}
                                  </span>
                                )}
                                {(s.found_in_other_branch || []).length > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                                    Other Branch: {(s.found_in_other_branch || []).length}
                                  </span>
                                )}
                                {(s.unknown_serials || []).length > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-purple-50 text-purple-800 border border-purple-200">
                                    Unknown: {(s.unknown_serials || []).length}
                                  </span>
                                )}
                                {(s.not_found_serials || []).length > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-red-50 text-red-800 border border-red-200">
                                    Missing: {(s.not_found_serials || []).length}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                  s.status === 'APPROVED'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {s.status === 'APPROVED' ? 'Approved' : 'Pending Review'}
                              </span>
                            </td>
                            {isAdmin && (
                              <td className="px-3 py-2 text-right">
                                {s.status === 'PENDING_REVIEW' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleApproveSession(s.id)}
                                    className="px-3 py-1 text-[11px] font-semibold rounded bg-slate-900 text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                                  >
                                    Approve &amp; Apply
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: UNCLAIMED POOL */}
          {activeTab === 'unclaimed' && (
            <div>
              <div className="p-3.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={unclaimedSearch}
                    onChange={(e) => setUnclaimedSearch(e.target.value)}
                    placeholder="Search serial, SKU, or holder..."
                    className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white w-64"
                  />
                </div>
                <span className="text-xs text-slate-500">
                  Total Unclaimed: <strong>{unclaimedTotal.toLocaleString()}</strong>
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Serial Number</th>
                      <th className="px-4 py-2.5 font-semibold">SKU</th>
                      <th className="px-4 py-2.5 font-semibold">Previous Holder / Source</th>
                      <th className="px-4 py-2.5 font-semibold">Reason</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Assign to Branch</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unclaimedRows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                          No unclaimed serial numbers found.
                        </td>
                      </tr>
                    ) : (
                      unclaimedRows.map((u) => (
                        <tr key={u.serial_number} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                            {u.serial_number}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-700">{u.sku}</td>
                          <td className="px-4 py-2.5 text-slate-600">
                            {u.source_holder || '—'} ({u.source_branch || 'Other'})
                          </td>
                          <td className="px-4 py-2.5 text-amber-800">{u.reason}</td>
                          <td className="px-4 py-2.5 text-right">
                            {isAdmin && (
                              <div className="inline-flex items-center gap-1.5">
                                <select
                                  value={assignBranchMap[u.serial_number] || ''}
                                  onChange={(e) =>
                                    setAssignBranchMap((m) => ({
                                      ...m,
                                      [u.serial_number]: e.target.value,
                                    }))
                                  }
                                  className="text-xs px-2 py-1 rounded border border-slate-300 bg-white"
                                >
                                  <option value="">Branch...</option>
                                  {uniqueBranches.map((b) => (
                                    <option key={b} value={b}>
                                      {b}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleAssignUnclaimed(u.serial_number)}
                                  className="px-2.5 py-1 text-[11px] font-semibold rounded bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                                >
                                  Assign
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: LOCK & SERIAL GUARD */}
          {activeTab === 'lock' && (
            <div className="p-5 space-y-6">
              <div className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Global Ground Zero As-Of Date &amp; Lock
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Once locked, pre-cutoff history is archived and only CRM movements after this timestamp update live branch balances.
                    </p>
                  </div>
                  {isLocked ? (
                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                      LOCKED
                    </span>
                  ) : (
                    <span className="px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
                      UNLOCKED
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Official Ground Zero As-Of Date &amp; Time
                    </label>
                    <input
                      type="datetime-local"
                      value={asOfDateInput}
                      disabled={isLocked}
                      onChange={(e) => setAsOfDateInput(e.target.value)}
                      className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 bg-white disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Lock Notes (optional)
                    </label>
                    <input
                      type="text"
                      value={lockNotes}
                      disabled={isLocked}
                      onChange={(e) => setLockNotes(e.target.value)}
                      placeholder="e.g. Weekend sales freeze Nov 29, 2026"
                      className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 bg-white disabled:opacity-60"
                    />
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex items-center gap-2">
                    {!isLocked ? (
                      <button
                        type="button"
                        disabled={busy || !overview || overview.rows.length === 0}
                        onClick={handleLockBaseline}
                        className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        Lock Ground Zero Baseline &amp; Go Live
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleUnlockBaseline}
                        className="px-4 py-2 text-xs font-semibold rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Unlock className="w-3.5 h-3.5" />
                        Unlock Baseline
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Ongoing Serial Guard */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 text-amber-600" />
                      Ongoing Serial Guard Alerts ({serialAlerts.length})
                    </h3>
                    <p className="text-xs text-slate-500">
                      Flags any post-cutoff sale referencing a serial number not in any branch wallet or recorded at a different branch.
                    </p>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleRunSerialGuard}
                      className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white cursor-pointer disabled:opacity-50"
                    >
                      Run Serial Guard Check Now
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2">Serial Number</th>
                        <th className="px-3 py-2">Event / Ref</th>
                        <th className="px-3 py-2">Alert Type</th>
                        <th className="px-3 py-2">Recorded → Event Branch</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {serialAlerts.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-3 py-6 text-center text-slate-400">
                            No serial guard alerts recorded.
                          </td>
                        </tr>
                      ) : (
                        serialAlerts.map((a) => (
                          <tr key={a.id}>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                              {a.serial_number}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-700">
                              {a.event_type} • {a.reference_no}
                            </td>
                            <td className="px-3 py-2 text-amber-800 font-semibold">
                              {a.alert_type}
                            </td>
                            <td className="px-3 py-2 text-slate-600">
                              {a.recorded_branch || 'None'} → {a.event_branch || 'Unknown'}
                            </td>
                            <td className="px-3 py-2">{a.status}</td>
                            <td className="px-3 py-2 text-right space-x-1">
                              {a.status === 'OPEN' && isAdmin && (
                                <>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await resolveSerialGuardAlertAction(a.id, 'RESOLVED');
                                      await loadAlerts();
                                    }}
                                    className="px-2 py-1 text-[11px] font-semibold rounded bg-emerald-600 text-white cursor-pointer"
                                  >
                                    Resolve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await resolveSerialGuardAlertAction(a.id, 'DISMISSED');
                                      await loadAlerts();
                                    }}
                                    className="px-2 py-1 text-[11px] font-semibold rounded border border-slate-300 text-slate-700 cursor-pointer"
                                  >
                                    Dismiss
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Numbered Serial List (1..N) Modal */}
      {inspectingRow && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {inspectingRow.branch} — <span className="font-mono">{inspectingRow.sku}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Physical Target (P): <strong>{inspectingRow.physical_qty}</strong> • System
                  Serials (N): <strong>{inspectingRow.system_qty}</strong> • Ordered SCR → TSE →
                  DSA
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectingRow(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto">
              {inspectingRow.confirmed_serials.length === 0 ? (
                <p className="text-center text-xs text-slate-400 py-8">
                  0 unsold serial numbers currently recorded in CRM/PSMI for this Branch × SKU.
                </p>
              ) : (
                <table className="w-full text-xs text-left border border-slate-200 rounded-lg overflow-hidden">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Serial Number</th>
                      <th className="px-3 py-2">Current Holder</th>
                      <th className="px-3 py-2">Role</th>
                      <th className="px-3 py-2">Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inspectingRow.confirmed_serials.map((s) => (
                      <tr key={`${s.num}-${s.sn}`}>
                        <td className="px-3 py-1.5 text-slate-400 tabular-nums">{s.num}</td>
                        <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">
                          {s.sn}
                        </td>
                        <td className="px-3 py-1.5 text-slate-700">{s.holder}</td>
                        <td className="px-3 py-1.5">
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700">
                            {s.role}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 font-mono text-[11px] text-slate-500">
                          {s.source}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Reusable Bluetti Mobile Camera Scanner for Verify Mode */}
      <BluettiCameraScanner
        isOpen={verifyCameraOpen}
        onClose={() => setVerifyCameraOpen(false)}
        title={
          selectedVerifyRow
            ? `Verify ${selectedVerifyRow.sku} (${liveParsedScan.unique.length}/${selectedVerifyRow.physical_qty})`
            : 'Verify Box Serial Numbers'
        }
        existingSerials={liveParsedScan.unique}
        onScanSerial={(sn) => {
          setScanInput((prev) => (prev.trim() ? `${prev.trim()}\n${sn}` : sn));
          setVerifyResult(null);
        }}
      />
    </div>
  );
}
