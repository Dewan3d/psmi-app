'use client';

// ============================================================
// PSMI System — Phase 1: Ground Zero Baseline (/shs/ground-zero)
// ============================================================

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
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
  ArrowRight,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Inbox,
  ListOrdered,
  ShieldAlert,
} from 'lucide-react';
import {
  getGroundZeroOverviewAction,
  importGroundZeroExcelAction,
  refreshGroundZeroLiveCrmAction,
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
} from '@/actions/shs/ground-zero';
import { useUser } from '../../components/user-context';
import { fetchReadJson, getCachedRead } from '@/lib/utils/client-read-cache';

type ActiveTab = 'matrix' | 'verify' | 'unclaimed' | 'lock';
type MatrixStatusFilter = 'ALL' | 'FLAGGED' | 'SHORTFALL' | 'SURPLUS' | 'MATCHED' | 'VERIFIED' | 'ACCESSORIES';
type SortKey = 'branch' | 'sku' | 'physical_qty' | 'system_qty' | 'variance' | 'status';

const PAGE_SIZE = 50;

function formatStatusLabel(status: string): string {
  switch (status) {
    case 'MATCHED':
      return 'Matched';
    case 'VERIFIED':
      return 'Verified';
    case 'LOCKED':
      return 'Locked';
    case 'SHORTFALL':
      return 'Shortfall';
    case 'SURPLUS':
      return 'Surplus';
    case 'NON_PAYGO':
      return 'Non-PAYGO';
    default:
      return status;
  }
}

function getStatusPillClasses(status: string): string {
  if (status === 'MATCHED' || status === 'VERIFIED' || status === 'LOCKED') {
    return 'bg-emerald-100 text-emerald-800';
  }
  if (status === 'SHORTFALL') {
    return 'bg-amber-100 text-amber-800';
  }
  if (status === 'SURPLUS') {
    return 'bg-red-100 text-red-800';
  }
  if (status === 'NON_PAYGO') {
    return 'bg-indigo-50 text-indigo-700';
  }
  return 'bg-slate-100 text-slate-700';
}

function formatAlertTypeLabel(alertType: string): string {
  if (alertType === 'NOT_IN_ANY_WALLET') return 'Not in any wallet';
  if (alertType === 'CROSS_BRANCH_MISMATCH') return 'Cross-branch mismatch';
  return alertType.replace(/_/g, ' ');
}

export default function GroundZeroBaselinePage() {
  const { isAdmin, isScr } = useUser();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('matrix');
  const [overview, setOverview] = useState<GroundZeroOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Matrix filters, sort, pagination & serial inspection modal
  const [branchFilter, setBranchFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<MatrixStatusFilter>('ALL');
  const [skuSearch, setSkuSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('branch');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [inspectingRow, setInspectingRow] = useState<GroundZeroBaselineRow | null>(null);
  const [modalSearch, setModalSearch] = useState('');

  // Verify Mode tab state
  const [verifyBranch, setVerifyBranch] = useState('');
  const [verifySessions, setVerifySessions] = useState<any[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [showAllVerifySkus, setShowAllVerifySkus] = useState(false);

  // Unclaimed Pool tab state
  const [unclaimedRows, setUnclaimedRows] = useState<any[]>([]);
  const [unclaimedTotal, setUnclaimedTotal] = useState(0);
  const [unclaimedLoading, setUnclaimedLoading] = useState(false);
  const [unclaimedSearch, setUnclaimedSearch] = useState('');
  const [assignBranchMap, setAssignBranchMap] = useState<Record<string, string>>({});

  // Lock & Serial Guard tab state
  const [asOfDateInput, setAsOfDateInput] = useState(() => {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 16);
  });
  const [lockNotes, setLockNotes] = useState('');
  const [serialAlerts, setSerialAlerts] = useState<any[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);

  const loadOverview = useCallback(async (bypassCache = false) => {
    const url = '/api/read/shs/ground-zero';
    const applyOverview = (ov: GroundZeroOverview) => {
      setOverview(ov);
      setBanner((prev) => (prev?.type === 'error' ? null : prev));
      if (ov.config?.as_of_date) {
        const d = new Date(ov.config.as_of_date);
        d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
        setAsOfDateInput(d.toISOString().slice(0, 16));
      }
      if (ov.config?.notes) {
        setLockNotes(ov.config.notes);
      }
    };

    if (!bypassCache) {
      const cached = getCachedRead<{ overview: GroundZeroOverview | null }>(url);
      if (cached?.overview) {
        applyOverview(cached.overview);
        setLoading(false);
        fetchReadJson<{ overview: GroundZeroOverview | null }>(url, { bypassCache: true })
          .then((fresh) => {
            if (fresh?.overview) applyOverview(fresh.overview);
          })
          .catch(() => { });
        return;
      }
    }

    setLoading(true);
    try {
      const res = await fetchReadJson<{ overview: GroundZeroOverview | null }>(url, { bypassCache });
      if (res?.overview) {
        applyOverview(res.overview);
      }
    } catch (err: any) {
      setBanner({
        type: 'error',
        message: err?.message || 'Unable to load Ground Zero baseline data. Click Refresh to try again.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const s = await getVerifyModeSessionsAction();
      setVerifySessions(s);
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  const loadUnclaimed = useCallback(async (search = '') => {
    setUnclaimedLoading(true);
    try {
      const res = await getUnclaimedPoolAction({ search, page: 1 });
      setUnclaimedRows(res.rows);
      setUnclaimedTotal(res.total);
    } finally {
      setUnclaimedLoading(false);
    }
  }, []);

  const loadAlerts = useCallback(async () => {
    setAlertsLoading(true);
    try {
      const a = await getSerialGuardAlertsAction();
      setSerialAlerts(a);
    } finally {
      setAlertsLoading(false);
    }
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

  // Close serial inspection modal on Escape
  useEffect(() => {
    if (!inspectingRow) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspectingRow(null);
        setModalSearch('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectingRow]);

  // Reset pagination whenever filters or sort change
  useEffect(() => {
    setPage(1);
  }, [branchFilter, statusFilter, skuSearch, sortKey, sortDir]);

  const uniqueBranches = useMemo(() => {
    if (!overview) return [];
    return Array.from(new Set(overview.rows.map((r) => r.branch))).sort();
  }, [overview]);

  // Auto-select branch for SCR or when switching to Verify Mode with a branch filter active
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

  const submittedSkuSet = useMemo(() => {
    const s = new Set<string>();
    for (const sess of verifySessions) {
      if (sess.branch === verifyBranch && (sess.status === 'PENDING_REVIEW' || sess.status === 'APPROVED')) {
        s.add(sess.sku);
      }
    }
    return s;
  }, [verifySessions, verifyBranch]);

  const filteredMatrixRows = useMemo(() => {
    if (!overview) return [];
    const q = skuSearch.trim().toLowerCase();
    const filtered = overview.rows.filter((r) => {
      if (branchFilter !== 'ALL' && r.branch !== branchFilter) return false;
      if (statusFilter === 'ACCESSORIES' && r.is_serialized) return false;
      if (
        statusFilter === 'FLAGGED' &&
        !(r.is_serialized && (r.status === 'SHORTFALL' || r.status === 'SURPLUS'))
      ) {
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

    const mult = sortDir === 'asc' ? 1 : -1;
    const statusWeight = (s: string) =>
      s === 'SHORTFALL' ? 0 : s === 'SURPLUS' ? 1 : s === 'MATCHED' ? 2 : s === 'VERIFIED' ? 3 : 4;

    return [...filtered].sort((a, b) => {
      switch (sortKey) {
        case 'branch':
          return (a.branch.localeCompare(b.branch) || a.sku.localeCompare(b.sku)) * mult;
        case 'sku':
          return a.sku.localeCompare(b.sku) * mult;
        case 'physical_qty':
          return (a.physical_qty - b.physical_qty) * mult;
        case 'system_qty':
          return (a.system_qty - b.system_qty) * mult;
        case 'variance':
          return (Math.abs(a.variance) - Math.abs(b.variance) || a.variance - b.variance) * mult;
        case 'status':
          return (statusWeight(a.status) - statusWeight(b.status) || a.branch.localeCompare(b.branch)) * mult;
        default:
          return 0;
      }
    });
  }, [overview, branchFilter, statusFilter, skuSearch, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredMatrixRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedMatrixRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredMatrixRows.slice(start, start + PAGE_SIZE);
  }, [filteredMatrixRows, safePage]);

  const filteredModalSerials = useMemo(() => {
    if (!inspectingRow) return [];
    const q = modalSearch.trim().toLowerCase();
    if (!q) return inspectingRow.confirmed_serials;
    return inspectingRow.confirmed_serials.filter(
      (s) =>
        s.sn.toLowerCase().includes(q) ||
        s.holder.toLowerCase().includes(q) ||
        s.role.toLowerCase().includes(q)
    );
  }, [inspectingRow, modalSearch]);

  const totalFlagged = (overview?.counts.shortfalls ?? 0) + (overview?.counts.surpluses ?? 0);
  const hasActiveMatrixFilters =
    branchFilter !== 'ALL' || statusFilter !== 'ALL' || skuSearch.trim().length > 0;

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'variance' || key === 'physical_qty' || key === 'system_qty' ? 'desc' : 'asc');
    }
  };

  const handleMetricSelect = (target: 'ALL' | 'MATCHED' | 'SHORTFALL' | 'SURPLUS' | 'UNCLAIMED' | 'REVIEWS') => {
    if (target === 'UNCLAIMED') {
      setActiveTab('unclaimed');
      return;
    }
    if (target === 'REVIEWS') {
      if ((overview?.counts.pendingVerifications ?? 0) > 0) {
        setActiveTab('verify');
      } else {
        setActiveTab('lock');
      }
      return;
    }
    setActiveTab('matrix');
    setStatusFilter((prev) => (prev === target && target !== 'ALL' ? 'ALL' : target));
  };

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
      if (res.success) await loadOverview(true);
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleExportRowExcel = async (row: GroundZeroBaselineRow) => {
    const XLSX = await import('xlsx');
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

  const handleExportAllFlaggedExcel = async () => {
    if (!overview) return;
    const XLSX = await import('xlsx');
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

  const handleApproveSession = async (sessionId: string) => {
    setBusy(true);
    try {
      const res = await approveVerifyModeSessionAction(sessionId);
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        await Promise.all([loadSessions(), loadOverview(true)]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAssignUnclaimed = async (sn: string) => {
    const targetBranch = assignBranchMap[sn];
    if (!targetBranch) {
      setBanner({ type: 'error', message: 'Choose a destination branch before assigning.' });
      return;
    }
    setBusy(true);
    try {
      const res = await assignUnclaimedSerialAction(sn, targetBranch);
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        await Promise.all([loadUnclaimed(unclaimedSearch), loadOverview(true)]);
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
      if (res.success) await loadOverview(true);
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockBaseline = async () => {
    setBusy(true);
    try {
      const res = await unlockGroundZeroBaselineAction();
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await loadOverview(true);
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshLiveCrm = async () => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await refreshGroundZeroLiveCrmAction();
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await Promise.all([loadOverview(true), loadUnclaimed(unclaimedSearch)]);
    } finally {
      setBusy(false);
    }
  };

  const handleRunSerialGuard = async () => {
    setBusy(true);
    try {
      const res = await runOngoingSerialGuardAction();
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      await Promise.all([loadAlerts(), loadOverview(true)]);
    } finally {
      setBusy(false);
    }
  };

  const isLocked = Boolean(overview?.config?.is_locked);
  const sourceFilename = overview?.config?.source_filename || null;

  return (
    <div className="space-y-5 pb-12">
      {/* ── Page Header ───────────────────────────────────────── */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0 mt-0.5">
            {isScr ? <ScanBarcode className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
          </div>
          <div className="min-w-0">
            {isScr ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl font-bold tracking-tight text-slate-900">
                    {verifyBranch ? `${verifyBranch} — Stock Verification` : 'Branch Stock Verification'}
                  </h1>
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700">
                    Verify Mode
                  </span>
                </div>
                <p className="text-sm text-slate-600 mt-1 max-w-xl">
                  Select a flagged product below, scan physical boxes on your shelf, and submit for HQ reconciliation.
                </p>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-xl font-bold tracking-tight text-slate-900">
                    Ground Zero Baseline
                  </h1>
                  {isLocked ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                      <Lock className="w-3 h-3" />
                      Locked
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                      Draft
                    </span>
                  )}
                </div>
                <p className="text-sm text-slate-600 mt-1 max-w-xl">
                  Compare your physical branch stock sheets directly against Live Active Bluetti CRM stock (excluding inactive staff, closed branches, and non-PAYGO power stations).
                </p>
                {sourceFilename && (
                  <p className="inline-flex items-center gap-1.5 text-xs text-slate-500 mt-1.5">
                    <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="truncate max-w-md" title={sourceFilename}>
                      {sourceFilename}
                    </span>
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls"
            onChange={handleFileUpload}
            className="hidden"
            aria-label="Import branch summary Excel workbook"
          />
          {isAdmin && (
            <>
              <button
                type="button"
                disabled={busy || isLocked || overview?.migrationNeeded}
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white inline-flex items-center gap-1.5 shadow-sm transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1"
              >
                <Upload className="w-3.5 h-3.5" />
                {busy ? 'Working...' : 'Import Excel'}
              </button>
              <button
                type="button"
                disabled={busy || isLocked || overview?.migrationNeeded || !overview || overview.rows.length === 0}
                onClick={handleRefreshLiveCrm}
                title="Recompute variances against the latest Live Active Bluetti CRM custody snapshot"
                className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center gap-1.5 shadow-sm transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                Reconcile vs Live CRM
              </button>
            </>
          )}
          <button
            type="button"
            disabled={!overview || overview.rows.length === 0}
            onClick={handleExportAllFlaggedExcel}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-1"
          >
            <Download className="w-3.5 h-3.5" />
            Export Flagged
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => loadOverview(true)}
            aria-label="Refresh baseline data"
            title="Refresh"
            className="p-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-1"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* ── Migration Needed Notice ────────────────────────────── */}
      {overview?.migrationNeeded && (
        <div
          role="alert"
          className="p-4 rounded-xl border border-amber-200 bg-amber-50 text-amber-950 text-sm space-y-1"
        >
          <p className="font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            Ground Zero SQL migration required
          </p>
          <p className="text-xs text-amber-900">
            Run <code className="font-mono">psmi-app/supabase/migrations/20261128_phase1_ground_zero_baseline.sql</code> in Supabase SQL Editor, then refresh.
          </p>
        </div>
      )}

      {/* ── Feedback Banner ───────────────────────────────────── */}
      {banner && (
        <div
          role="status"
          className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${banner.type === 'success'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
            : 'bg-red-50 border-red-200 text-red-900'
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
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded-md hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ── SCR Progress Strip ────────────────────────────────── */}
      {!overview?.migrationNeeded && isScr && (
        <div className="p-4 rounded-2xl border border-slate-200 bg-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span className="font-semibold text-slate-900">
              Verification Progress:{' '}
              <span className="text-indigo-700 tabular-nums">
                {flaggedBranchRows.filter((r) => submittedSkuSet.has(r.sku)).length} /{' '}
                {flaggedBranchRows.length} flagged SKUs submitted
              </span>
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold">
              {overview?.counts.shortfalls ?? 0} Shortfalls
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-red-100 text-red-800 font-semibold">
              {overview?.counts.surpluses ?? 0} Surpluses
            </span>
          </div>
          {flaggedBranchRows.length > 0 && (
            <div
              className="w-full sm:w-44 h-2 rounded-full bg-slate-100 overflow-hidden"
              role="progressbar"
              aria-valuenow={flaggedBranchRows.filter((r) => submittedSkuSet.has(r.sku)).length}
              aria-valuemax={flaggedBranchRows.length}
            >
              <div
                className="h-full bg-emerald-600 transition-all duration-200"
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

      {/* ── Admin Interactive Operational Summary Strip ────────── */}
      {!overview?.migrationNeeded && !isScr && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          {loading && !overview ? (
            <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-100">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="p-4 space-y-2 animate-pulse">
                  <div className="h-3 w-20 bg-slate-100 rounded" />
                  <div className="h-7 w-14 bg-slate-100 rounded" />
                  <div className="h-3 w-24 bg-slate-100 rounded" />
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80">
              <button
                type="button"
                onClick={() => handleMetricSelect('ALL')}
                className={`p-4 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${activeTab === 'matrix' && statusFilter === 'ALL'
                  ? 'bg-slate-50/90'
                  : 'hover:bg-slate-50/60'
                  }`}
              >
                <span className="text-xs font-medium text-slate-600 block">Branches</span>
                <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
                  {overview?.counts.branches ?? 0}
                </span>
                <span className="text-xs text-slate-500 mt-0.5 block tabular-nums">
                  {overview?.rows.length ?? 0} SKU rows total
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleMetricSelect('MATCHED')}
                className={`p-4 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${activeTab === 'matrix' && statusFilter === 'MATCHED'
                  ? 'bg-emerald-50/50'
                  : 'hover:bg-slate-50/60'
                  }`}
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
                  Matched
                </span>
                <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
                  {overview?.counts.matched ?? 0}
                </span>
                <span className="text-xs text-slate-500 mt-0.5 block tabular-nums">
                  {overview?.counts.verified ?? 0} verified / locked
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleMetricSelect('SHORTFALL')}
                className={`p-4 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${activeTab === 'matrix' && statusFilter === 'SHORTFALL'
                  ? 'bg-amber-50/50'
                  : 'hover:bg-slate-50/60'
                  }`}
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <span className="w-2 h-2 rounded-full bg-amber-500" aria-hidden="true" />
                  Shortfalls
                </span>
                <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
                  {overview?.counts.shortfalls ?? 0}
                </span>
                <span className="text-xs text-slate-500 mt-0.5 block">
                  Physical exceeds CRM
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleMetricSelect('SURPLUS')}
                className={`p-4 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${activeTab === 'matrix' && statusFilter === 'SURPLUS'
                  ? 'bg-red-50/50'
                  : 'hover:bg-slate-50/60'
                  }`}
              >
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <span className="w-2 h-2 rounded-full bg-red-500" aria-hidden="true" />
                  Surpluses
                </span>
                <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
                  {overview?.counts.surpluses ?? 0}
                </span>
                <span className="text-xs text-slate-500 mt-0.5 block">
                  CRM exceeds physical
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleMetricSelect('UNCLAIMED')}
                className={`p-4 text-left col-span-2 lg:col-span-1 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${activeTab === 'unclaimed' ? 'bg-slate-50/90' : 'hover:bg-slate-50/60'
                  }`}
              >
                <span className="text-xs font-medium text-slate-600 block">Unclaimed Pool</span>
                <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
                  {overview?.counts.unclaimed ?? 0}
                </span>
                <span className="text-xs text-slate-500 mt-0.5 block tabular-nums">
                  {overview?.counts.pendingVerifications ?? 0} reviews · {overview?.counts.openAlerts ?? 0} alerts
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── Main Workspace Card ───────────────────────────────── */}
      {!overview?.migrationNeeded && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          {!isScr && (
            <div
              role="tablist"
              aria-label="Ground Zero sections"
              className="px-4 border-b border-slate-200 flex items-center gap-1 overflow-x-auto"
            >
              {(
                [
                  {
                    id: 'matrix',
                    label: 'Baseline Matrix',
                    icon: Package,
                    badge: overview?.rows.length ?? 0,
                  },
                  {
                    id: 'verify',
                    label: 'Verify Mode',
                    icon: ScanBarcode,
                    badge: totalFlagged,
                  },
                  {
                    id: 'unclaimed',
                    label: 'Unclaimed Pool',
                    icon: Inbox,
                    badge: overview?.counts.unclaimed ?? 0,
                  },
                  {
                    id: 'lock',
                    label: 'Lock & Serial Guard',
                    icon: Lock,
                    badge: overview?.counts.openAlerts ?? 0,
                    alertStyle: (overview?.counts.openAlerts ?? 0) > 0,
                  },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                const isAlert = 'alertStyle' in tab && tab.alertStyle;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => {
                      setActiveTab(tab.id);
                      if (tab.id === 'verify' && !verifyBranch && branchFilter !== 'ALL') {
                        setVerifyBranch(branchFilter);
                      }
                    }}
                    className={`relative px-3.5 py-3 text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap border-b-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${isActive
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                      }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{tab.label}</span>
                    {tab.badge > 0 && (
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums ${isAlert
                          ? 'bg-amber-100 text-amber-800'
                          : isActive
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-700'
                          }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* ── TAB 1: BASELINE MATRIX ────────────────────────── */}
          {activeTab === 'matrix' && (
            <div>
              {/* Filter Bar */}
              <div className="p-4 bg-slate-50/70 border-b border-slate-200 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={skuSearch}
                      onChange={(e) => setSkuSearch(e.target.value)}
                      placeholder="Search branch or SKU..."
                      aria-label="Search branch or SKU"
                      className="w-full pl-9 pr-8 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                    />
                    {skuSearch && (
                      <button
                        type="button"
                        onClick={() => setSkuSearch('')}
                        aria-label="Clear search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <select
                    value={branchFilter}
                    onChange={(e) => setBranchFilter(e.target.value)}
                    aria-label="Filter by branch"
                    className="text-xs px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-800 font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="ALL">All Branches ({uniqueBranches.length})</option>
                    {uniqueBranches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>

                  {hasActiveMatrixFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setBranchFilter('ALL');
                        setStatusFilter('ALL');
                        setSkuSearch('');
                      }}
                      className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 px-2 py-1.5 cursor-pointer self-start sm:self-auto"
                    >
                      Reset filters
                    </button>
                  )}

                  <span className="sm:ml-auto text-xs text-slate-600 tabular-nums">
                    Showing <strong className="text-slate-900">{filteredMatrixRows.length}</strong>{' '}
                    {filteredMatrixRows.length === 1 ? 'row' : 'rows'}
                  </span>
                </div>

                {/* Quick Status Filter Pills */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {(
                    [
                      { id: 'ALL', label: 'All' },
                      { id: 'FLAGGED', label: `Flagged (${totalFlagged})` },
                      { id: 'SHORTFALL', label: 'Shortfalls' },
                      { id: 'SURPLUS', label: 'Surpluses' },
                      { id: 'MATCHED', label: 'Matched' },
                      { id: 'VERIFIED', label: 'Verified' },
                      { id: 'ACCESSORIES', label: 'Accessories' },
                    ] as const
                  ).map((chip) => {
                    const active = statusFilter === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => setStatusFilter(chip.id)}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${active
                          ? 'bg-slate-900 text-white'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                          }`}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Loading Skeleton */}
              {loading && !overview ? (
                <div className="p-4 space-y-2.5">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div key={i} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
                  ))}
                </div>
              ) : filteredMatrixRows.length === 0 ? (
                <div className="px-6 py-14 text-center space-y-2">
                  <p className="text-sm font-semibold text-slate-900">
                    {overview && overview.rows.length === 0
                      ? 'No physical count baseline imported yet'
                      : 'No rows match your active filters'}
                  </p>
                  <p className="text-xs text-slate-600 max-w-md mx-auto">
                    {overview && overview.rows.length === 0
                      ? 'Upload your Branch Summary Excel sheet using Import Excel above to generate the numbered serial reconciliation matrix.'
                      : 'Try clearing the branch, status, or search filter to see all baseline SKUs.'}
                  </p>
                  {hasActiveMatrixFilters && (
                    <button
                      type="button"
                      onClick={() => {
                        setBranchFilter('ALL');
                        setStatusFilter('ALL');
                        setSkuSearch('');
                      }}
                      className="mt-2 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      Clear all filters
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50/90 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('branch')}
                              className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                            >
                              Branch
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                          <th className="px-4 py-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('sku')}
                              className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                            >
                              SKU
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                          <th className="px-4 py-3 font-semibold">Type</th>
                          <th className="px-4 py-3 font-semibold text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('physical_qty')}
                              className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer ml-auto"
                            >
                              Physical
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                          <th className="px-4 py-3 font-semibold text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('system_qty')}
                              className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer ml-auto"
                            >
                              System SNs
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                          <th className="px-4 py-3 font-semibold text-right">
                            <button
                              type="button"
                              onClick={() => toggleSort('variance')}
                              className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer ml-auto"
                            >
                              Variance
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                          <th className="px-4 py-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('status')}
                              className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                            >
                              Status
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                          <th className="px-4 py-3 font-semibold text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedMatrixRows.map((row) => {
                          const isFlagged = row.status === 'SHORTFALL' || row.status === 'SURPLUS';
                          const verifyHref = `/shs/ground-zero/${encodeURIComponent(row.sku)}?branch=${encodeURIComponent(row.branch)}`;

                          return (
                            <tr
                              key={row.id}
                              className="hover:bg-slate-50/80 transition-colors"
                            >
                              <td className="px-4 py-3 font-semibold text-slate-900 whitespace-nowrap">
                                {row.branch}
                              </td>
                              <td className="px-4 py-3 font-mono text-slate-800 whitespace-nowrap">
                                {row.sku}
                              </td>
                              <td className="px-4 py-3 whitespace-nowrap">
                                <span
                                  className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${row.is_serialized
                                    ? 'bg-slate-100 text-slate-700'
                                    : 'bg-slate-100 text-slate-600'
                                    }`}
                                >
                                  {row.is_serialized ? 'Serialized' : 'Accessory'}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-900">
                                {row.physical_qty}
                              </td>
                              <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-700">
                                {row.system_qty}
                              </td>
                              <td
                                className={`px-4 py-3 text-right font-bold tabular-nums ${row.variance === 0
                                  ? 'text-emerald-700'
                                  : row.variance < 0
                                    ? 'text-amber-700'
                                    : 'text-red-700'
                                  }`}
                              >
                                {row.variance > 0 ? `+${row.variance}` : row.variance}
                              </td>
                              <td className="px-4 py-3 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${getStatusPillClasses(
                                    row.status
                                  )}`}
                                >
                                  {formatStatusLabel(row.status)}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                {row.is_serialized ? (
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setInspectingRow(row);
                                        setModalSearch('');
                                      }}
                                      className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 transition-colors cursor-pointer tabular-nums"
                                    >
                                      <ListOrdered className="w-3.5 h-3.5 text-slate-500" />
                                      {row.confirmed_serials.length}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleExportRowExcel(row)}
                                      aria-label={`Export ${row.branch} ${row.sku} serials to Excel`}
                                      title="Export Excel"
                                      className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                    </button>
                                    <Link
                                      href={verifyHref}
                                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1 transition-colors ${isFlagged
                                        ? 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm'
                                        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                                        }`}
                                    >
                                      {isFlagged ? 'Verify' : 'Inspect'}
                                    </Link>
                                  </div>
                                ) : (
                                  <span className="text-xs text-slate-500">Quantity only</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Cards */}
                  <div className="md:hidden divide-y divide-slate-200">
                    {paginatedMatrixRows.map((row) => {
                      const isFlagged = row.status === 'SHORTFALL' || row.status === 'SURPLUS';
                      const verifyHref = `/shs/ground-zero/${encodeURIComponent(row.sku)}?branch=${encodeURIComponent(row.branch)}`;

                      return (
                        <div key={row.id} className="p-4 space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-slate-900">{row.branch}</p>
                              <p className="font-mono text-xs text-slate-600 break-all mt-0.5">
                                {row.sku}
                              </p>
                            </div>
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold shrink-0 ${getStatusPillClasses(
                                row.status
                              )}`}
                            >
                              {formatStatusLabel(row.status)}
                            </span>
                          </div>

                          <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 text-center">
                            <div>
                              <span className="text-xs text-slate-500 block">Physical</span>
                              <span className="text-sm font-bold text-slate-900 tabular-nums">
                                {row.physical_qty}
                              </span>
                            </div>
                            <div>
                              <span className="text-xs text-slate-500 block">System</span>
                              <span className="text-sm font-bold text-slate-800 tabular-nums">
                                {row.system_qty}
                              </span>
                            </div>
                            <div>
                              <span className="text-xs text-slate-500 block">Variance</span>
                              <span
                                className={`text-sm font-bold tabular-nums ${row.variance === 0
                                  ? 'text-emerald-700'
                                  : row.variance < 0
                                    ? 'text-amber-700'
                                    : 'text-red-700'
                                  }`}
                              >
                                {row.variance > 0 ? `+${row.variance}` : row.variance}
                              </span>
                            </div>
                          </div>

                          {row.is_serialized && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectingRow(row);
                                  setModalSearch('');
                                }}
                                className="flex-1 py-2.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                              >
                                Serials ({row.confirmed_serials.length})
                              </button>
                              <Link
                                href={verifyHref}
                                className={`flex-1 py-2.5 text-xs font-semibold rounded-lg text-center ${isFlagged
                                  ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                              >
                                {isFlagged ? 'Verify' : 'Inspect'}
                              </Link>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Pagination Footer */}
                  {totalPages > 1 && (
                    <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
                      <span className="tabular-nums">
                        Showing{' '}
                        <strong className="text-slate-900">
                          {(safePage - 1) * PAGE_SIZE + 1}–
                          {Math.min(safePage * PAGE_SIZE, filteredMatrixRows.length)}
                        </strong>{' '}
                        of <strong className="text-slate-900">{filteredMatrixRows.length}</strong>
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={safePage <= 1}
                          onClick={() => setPage((p) => Math.max(1, p - 1))}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          Previous
                        </button>
                        <span className="px-2.5 font-medium tabular-nums">
                          Page {safePage} of {totalPages}
                        </span>
                        <button
                          type="button"
                          disabled={safePage >= totalPages}
                          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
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
          )}

          {/* ── TAB 2: VERIFY MODE ────────────────────────────── */}
          {activeTab === 'verify' && (
            <div className="p-5 space-y-6">
              {!isScr && (
                <div className="flex flex-wrap items-center gap-3 pb-4 border-b border-slate-200">
                  <label htmlFor="verify-branch-select" className="text-xs font-semibold text-slate-700">
                    Branch to verify
                  </label>
                  <select
                    id="verify-branch-select"
                    value={verifyBranch}
                    onChange={(e) => setVerifyBranch(e.target.value)}
                    className="text-xs px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 min-w-[220px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">Select a branch...</option>
                    {uniqueBranches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      SKUs Needing Verification ({flaggedBranchRows.length})
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Select any SKU to open its dedicated camera scan &amp; serial classification page.
                    </p>
                  </div>
                  {branchSerializedRows.length > flaggedBranchRows.length && (
                    <button
                      type="button"
                      onClick={() => setShowAllVerifySkus((v) => !v)}
                      className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer shrink-0"
                    >
                      {showAllVerifySkus
                        ? `Flagged only (${flaggedBranchRows.length})`
                        : `Show all (${branchSerializedRows.length})`}
                    </button>
                  )}
                </div>

                {!verifyBranch ? (
                  <div className="p-10 rounded-xl border border-dashed border-slate-300 text-center text-xs text-slate-600">
                    Choose a branch above to view its flagged SKUs.
                  </div>
                ) : visibleVerifyQueueRows.length === 0 ? (
                  <div className="p-8 rounded-xl border border-emerald-200 bg-emerald-50/60 text-center text-xs text-emerald-900">
                    All serialized SKUs for <strong>{verifyBranch}</strong> match physical counts.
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
                              ? 'Verified and reconciled'
                              : 'Counts match (spot-check optional)';

                      return (
                        <Link
                          key={row.id}
                          href={`/shs/ground-zero/${encodeURIComponent(row.sku)}?branch=${encodeURIComponent(verifyBranch)}`}
                          className="group block p-4 rounded-xl border border-slate-200 bg-white hover:border-indigo-400 hover:shadow-sm transition-all"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-mono text-xs font-bold text-slate-900 break-all group-hover:text-indigo-700">
                              {row.sku}
                            </span>
                            {isSubmitted && row.status !== 'VERIFIED' && row.status !== 'LOCKED' ? (
                              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-800 shrink-0">
                                Submitted
                              </span>
                            ) : (
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-xs font-semibold shrink-0 ${getStatusPillClasses(
                                  row.status
                                )}`}
                              >
                                {formatStatusLabel(row.status)}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 mt-1.5">{plainReason}</p>
                          <div className="flex items-center justify-between text-xs mt-3 pt-2.5 border-t border-slate-100 text-slate-600">
                            <span className="tabular-nums">
                              Physical <strong className="text-slate-900">{row.physical_qty}</strong> · CRM{' '}
                              <strong className="text-slate-900">{row.system_qty}</strong>
                            </span>
                            <span className="inline-flex items-center gap-1 font-semibold text-indigo-700 group-hover:translate-x-0.5 transition-transform">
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
              <div className="border-t border-slate-200 pt-5 space-y-3">
                <h3 className="text-sm font-bold text-slate-900">
                  Saved Verification Sessions ({verifySessions.length})
                </h3>
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Branch / SKU</th>
                        <th className="px-4 py-3 font-semibold">Scanned By</th>
                        <th className="px-4 py-3 font-semibold">Breakdown</th>
                        <th className="px-4 py-3 font-semibold">Status</th>
                        {isAdmin && <th className="px-4 py-3 font-semibold text-right">Action</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {sessionsLoading ? (
                        <tr>
                          <td colSpan={isAdmin ? 5 : 4} className="px-4 py-6">
                            <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                          </td>
                        </tr>
                      ) : verifySessions.length === 0 ? (
                        <tr>
                          <td
                            colSpan={isAdmin ? 5 : 4}
                            className="px-4 py-8 text-center text-slate-600"
                          >
                            No verification sessions submitted yet.
                          </td>
                        </tr>
                      ) : (
                        verifySessions.map((s) => (
                          <tr key={s.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-3">
                              <div className="font-semibold text-slate-900">{s.branch}</div>
                              <div className="font-mono text-xs text-slate-600">{s.sku}</div>
                            </td>
                            <td className="px-4 py-3 text-slate-700">{s.scanned_by || '—'}</td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap gap-1.5 text-xs font-medium">
                                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                                  Matched: {(s.matched_serials || []).length}
                                </span>
                                {(s.found_in_unclaimed || []).length > 0 && (
                                  <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                                    Unclaimed: {(s.found_in_unclaimed || []).length}
                                  </span>
                                )}
                                {(s.found_in_other_branch || []).length > 0 && (
                                  <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800">
                                    Other branch: {(s.found_in_other_branch || []).length}
                                  </span>
                                )}
                                {(s.unknown_serials || []).length > 0 && (
                                  <span className="px-2 py-0.5 rounded-full bg-violet-100 text-violet-800">
                                    Unknown: {(s.unknown_serials || []).length}
                                  </span>
                                )}
                                {(s.not_found_serials || []).length > 0 && (
                                  <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800">
                                    Missing: {(s.not_found_serials || []).length}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${s.status === 'APPROVED'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                                  }`}
                              >
                                {s.status === 'APPROVED' ? 'Approved' : 'Pending review'}
                              </span>
                            </td>
                            {isAdmin && (
                              <td className="px-4 py-3 text-right">
                                {s.status === 'PENDING_REVIEW' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleApproveSession(s.id)}
                                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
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

          {/* ── TAB 3: UNCLAIMED POOL ─────────────────────────── */}
          {activeTab === 'unclaimed' && (
            <div>
              <div className="p-4 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={unclaimedSearch}
                    onChange={(e) => setUnclaimedSearch(e.target.value)}
                    placeholder="Search serial, SKU, or holder..."
                    aria-label="Search unclaimed serial numbers"
                    className="w-full pl-9 pr-8 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  {unclaimedSearch && (
                    <button
                      type="button"
                      onClick={() => setUnclaimedSearch('')}
                      aria-label="Clear unclaimed search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <span className="text-xs text-slate-600 tabular-nums">
                  Total Unclaimed: <strong className="text-slate-900">{unclaimedTotal.toLocaleString()}</strong>
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Serial Number</th>
                      <th className="px-4 py-3 font-semibold">SKU</th>
                      <th className="px-4 py-3 font-semibold">Previous Holder / Source</th>
                      <th className="px-4 py-3 font-semibold">Reason</th>
                      <th className="px-4 py-3 font-semibold text-right">Assign to Branch</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unclaimedLoading ? (
                      <tr>
                        <td colSpan={5} className="p-4">
                          <div className="space-y-2">
                            {Array.from({ length: 5 }).map((_, i) => (
                              <div key={i} className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                            ))}
                          </div>
                        </td>
                      </tr>
                    ) : unclaimedRows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-slate-600">
                          No unclaimed serial numbers found.
                        </td>
                      </tr>
                    ) : (
                      unclaimedRows.map((u) => (
                        <tr key={u.serial_number} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                            {u.serial_number}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-700">{u.sku}</td>
                          <td className="px-4 py-3 text-slate-700">
                            {u.source_holder || '—'}{' '}
                            <span className="text-slate-500">({u.source_branch || 'Other'})</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                              {String(u.reason || '').replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {isAdmin && (
                              <div className="inline-flex items-center gap-1.5">
                                <select
                                  aria-label={`Assign ${u.serial_number} to branch`}
                                  value={assignBranchMap[u.serial_number] || ''}
                                  onChange={(e) =>
                                    setAssignBranchMap((m) => ({
                                      ...m,
                                      [u.serial_number]: e.target.value,
                                    }))
                                  }
                                  className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800"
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
                                  disabled={busy || !assignBranchMap[u.serial_number]}
                                  onClick={() => handleAssignUnclaimed(u.serial_number)}
                                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-40"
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

          {/* ── TAB 4: LOCK & SERIAL GUARD ────────────────────── */}
          {activeTab === 'lock' && (
            <div className="p-5 space-y-6">
              <div className="p-5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Global Ground Zero As-Of Date &amp; Lock
                    </h2>
                    <p className="text-xs text-slate-600 mt-1 max-w-2xl">
                      Locking anchors all live branch balances, Staff Wallets, and `/scan` serial states to this exact cutoff timestamp. Only CRM and `/scan` movements after this date will update balances.
                    </p>
                  </div>
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-semibold ${isLocked
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-800'
                      }`}
                  >
                    {isLocked ? 'Locked' : 'Unlocked'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="gz-as-of-date"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Official Ground Zero As-Of Date &amp; Time
                    </label>
                    <input
                      id="gz-as-of-date"
                      type="datetime-local"
                      value={asOfDateInput}
                      disabled={isLocked}
                      onChange={(e) => setAsOfDateInput(e.target.value)}
                      className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="gz-lock-notes"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      Lock Notes (optional)
                    </label>
                    <input
                      id="gz-lock-notes"
                      type="text"
                      value={lockNotes}
                      disabled={isLocked}
                      onChange={(e) => setLockNotes(e.target.value)}
                      placeholder="e.g. Closing physical stock count Nov 27, 2026"
                      className="w-full text-xs px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-500 disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex items-center gap-2 pt-1">
                    {!isLocked ? (
                      <button
                        type="button"
                        disabled={busy || !overview || overview.rows.length === 0}
                        onClick={handleLockBaseline}
                        className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        Lock Ground Zero Baseline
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
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 text-amber-600" />
                      Ongoing Serial Guard Alerts ({serialAlerts.length})
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Flags post-cutoff sales referencing serials missing from branch wallets or recorded at a different branch.
                    </p>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleRunSerialGuard}
                      className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white cursor-pointer disabled:opacity-50"
                    >
                      Run Serial Guard Check
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 font-semibold">Serial Number</th>
                        <th className="px-4 py-3 font-semibold">Event / Ref</th>
                        <th className="px-4 py-3 font-semibold">Alert Type</th>
                        <th className="px-4 py-3 font-semibold">Recorded → Event Branch</th>
                        <th className="px-4 py-3 font-semibold">Status</th>
                        <th className="px-4 py-3 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {alertsLoading ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-6">
                            <div className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                          </td>
                        </tr>
                      ) : serialAlerts.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-slate-600">
                            No serial guard alerts recorded.
                          </td>
                        </tr>
                      ) : (
                        serialAlerts.map((a) => (
                          <tr key={a.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                              {a.serial_number}
                            </td>
                            <td className="px-4 py-3 font-mono text-slate-700">
                              {a.event_type} · {a.reference_no}
                            </td>
                            <td className="px-4 py-3">
                              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                                {formatAlertTypeLabel(a.alert_type)}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-slate-700">
                              {a.recorded_branch || 'None'} → {a.event_branch || 'Unknown'}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${a.status === 'OPEN'
                                  ? 'bg-red-100 text-red-800'
                                  : 'bg-slate-100 text-slate-700'
                                  }`}
                              >
                                {a.status}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                              {a.status === 'OPEN' && isAdmin && (
                                <>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await resolveSerialGuardAlertAction(a.id, 'RESOLVED');
                                      await loadAlerts();
                                    }}
                                    className="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                                  >
                                    Resolve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await resolveSerialGuardAlertAction(a.id, 'DISMISSED');
                                      await loadAlerts();
                                    }}
                                    className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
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

      {/* ── Numbered Serial List (1..N) Modal ─────────────────── */}
      {inspectingRow && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="serial-modal-title"
          onClick={() => {
            setInspectingRow(null);
            setModalSearch('');
          }}
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 id="serial-modal-title" className="text-sm font-bold text-slate-900">
                  {inspectingRow.branch} — <span className="font-mono">{inspectingRow.sku}</span>
                </h2>
                <p className="text-xs text-slate-600 mt-1 tabular-nums">
                  Physical: <strong className="text-slate-900">{inspectingRow.physical_qty}</strong> · System SNs:{' '}
                  <strong className="text-slate-900">{inspectingRow.system_qty}</strong> · Ordered SCR → TSE → DSA
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleExportRowExcel(inspectingRow)}
                  className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Excel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInspectingRow(null);
                    setModalSearch('');
                  }}
                  aria-label="Close serial list dialog"
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {inspectingRow.confirmed_serials.length > 5 && (
              <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-200">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={modalSearch}
                    onChange={(e) => setModalSearch(e.target.value)}
                    placeholder="Filter by serial number, holder, or role..."
                    aria-label="Filter serial list"
                    className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>
            )}

            <div className="p-5 overflow-y-auto">
              {filteredModalSerials.length === 0 ? (
                <p className="text-center text-xs text-slate-600 py-8">
                  {inspectingRow.confirmed_serials.length === 0
                    ? '0 unsold serial numbers currently recorded in CRM/PSMI for this Branch × SKU.'
                    : 'No serial numbers match your search.'}
                </p>
              ) : (
                <table className="w-full text-xs text-left border border-slate-200 rounded-xl overflow-hidden">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">#</th>
                      <th className="px-3 py-2.5 font-semibold">Serial Number</th>
                      <th className="px-3 py-2.5 font-semibold">Holder</th>
                      <th className="px-3 py-2.5 font-semibold">Role</th>
                      <th className="px-3 py-2.5 font-semibold">Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredModalSerials.map((s) => (
                      <tr key={`${s.num}-${s.sn}`} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 text-slate-500 tabular-nums">{s.num}</td>
                        <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                          {s.sn}
                        </td>
                        <td className="px-3 py-2 text-slate-700">{s.holder}</td>
                        <td className="px-3 py-2">
                          <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700">
                            {s.role}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-slate-600">{s.source}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
