'use client';

// ============================================================
// PSMI System — Phase 3: Mobile-First Branch /scan Module
// ============================================================
// - Home: 2 clear action cards (Send Out / Receive)
// - Send Out: Interactive breadcrumb + 3 calm steps:
//   1. Destination: Fused BranchCombobox + Confirm button
//   2. Reason: "Select Reason" modal -> progressive Order # / Notes
//   3. Manifest: Continuous multi-SKU camera scan + MultiAccessorySheet
// - Receive: Fused BranchCombobox + continuous scan + MultiAccessorySheet
//   + Incoming Dispatched Shipments & Claiming Receipts
// ============================================================

import { useState, useEffect, useCallback, useMemo, useRef, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  Camera,
  Send,
  PackageCheck,
  ShieldAlert,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  X,
  ArrowLeft,
  ArrowRight,
  Building2,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Package,
  Layers,
  History,
  FileText,
  FileSpreadsheet,
} from 'lucide-react';
import { BluettiCameraScanner } from '@/components/shs/bluetti-camera-scanner';
import {
  BranchCombobox,
  ReasonSelectorModal,
  MultiAccessorySheet,
  SCAN_REASON_OPTIONS,
} from '@/components/shs/scan-controls';
import { isPaygoBarcode } from '@/lib/shs/barcode-classifier';
import {
  downloadShipmentSlipPdf,
  downloadShipmentSlipExcel,
} from '@/lib/shs/scan-exports';
import type { ScanHistoryEntry } from '@/actions/shs/scan-history';
import {
  getScanBootstrapAction,
  submitBranchSendOutAction,
  confirmIncomingShipmentAction,
  submitReceiveClaimBatchAction,
  resolvePendingClaimAction,
  type IncomingShipmentSummary,
  type PendingClaimRow,
} from '@/actions/shs/scan';
import type { ReturnReason } from '@/lib/types/database';
import { useUser } from '../components/user-context';

type ScanLocationOption = { id: string; name: string; type: string };
type ScanProductOption = { sku: string; model_name: string };

type ScanMode = 'home' | 'send' | 'receive';
type SendStep = 1 | 2 | 3;

function parseSerialLines(raw: string) {
  const tokens = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s.length >= 4);
  const seen = new Set<string>();
  const valid: string[] = [];
  let ignoredDuplicates = 0;
  let ignoredPaygo = 0;

  for (const tok of tokens) {
    if (isPaygoBarcode(tok)) {
      ignoredPaygo += 1;
      continue;
    }
    if (seen.has(tok)) {
      ignoredDuplicates += 1;
      continue;
    }
    seen.add(tok);
    valid.push(tok);
  }
  return { valid, ignoredDuplicates, ignoredPaygo };
}

function BranchScanPageInner() {
  const searchParams = useSearchParams();
  const { isAdmin } = useUser();

  const [mode, setMode] = useState<ScanMode>(() => {
    const m = searchParams.get('mode');
    if (m === 'send' || m === 'receive') return m;
    return 'home';
  });

  // Crisp directional Apple-style transitions
  const [navDirection, setNavDirection] = useState<'forward' | 'back'>('forward');
  const [isExiting, setIsExiting] = useState(false);
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const navigateAnimated = useCallback(
    (direction: 'forward' | 'back', applyState: () => void) => {
      if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current);
      setIsExiting(true);
      transitionTimerRef.current = setTimeout(() => {
        setNavDirection(direction);
        applyState();
        setIsExiting(false);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }, 200);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current);
    };
  }, []);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [lastDispatchedSlip, setLastDispatchedSlip] = useState<ScanHistoryEntry | null>(null);

  const [locations, setLocations] = useState<ScanLocationOption[]>([]);
  const [accessoryProducts, setAccessoryProducts] = useState<ScanProductOption[]>([]);
  const [incomingShipments, setIncomingShipments] = useState<IncomingShipmentSummary[]>([]);
  const [pendingClaims, setPendingClaims] = useState<PendingClaimRow[]>([]);
  const [myLocationName, setMyLocationName] = useState<string | null>(null);

  const [operatingLocationId, setOperatingLocationId] = useState<string>('');

  // ── Send Out Wizard State ──
  const [sendStep, setSendStep] = useState<SendStep>(1);
  const [toLocationId, setToLocationId] = useState('');
  const [reason, setReason] = useState<ReturnReason | ''>('');
  const [reasonModalOpen, setReasonModalOpen] = useState(false);
  const [faultyWasSold, setFaultyWasSold] = useState<boolean | null>(null);
  const [linkedOrderNo, setLinkedOrderNo] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [sendNotes, setSendNotes] = useState('');
  const [serialsText, setSerialsText] = useState('');
  const [sendManualOpen, setSendManualOpen] = useState(false);
  const [accessoriesDraft, setAccessoriesDraft] = useState<Array<{ sku: string; qty: number }>>([]);

  // ── Unified Receive State ──
  const [receiveFromId, setReceiveFromId] = useState('');
  const [receiveSerialsText, setReceiveSerialsText] = useState('');
  const [receiveManualOpen, setReceiveManualOpen] = useState(false);
  const [receiveAccessories, setReceiveAccessories] = useState<Array<{ sku: string; qty: number }>>(
    []
  );
  const [receiveClaimNotes, setReceiveClaimNotes] = useState('');

  const [receivedQtyMap, setReceivedQtyMap] = useState<Record<string, number>>({});
  const [receiveNotesMap, setReceiveNotesMap] = useState<Record<string, string>>({});

  // Shared modals
  const [cameraOpenFor, setCameraOpenFor] = useState<null | 'send' | 'receive'>(null);
  const [accessorySheetFor, setAccessorySheetFor] = useState<null | 'send' | 'receive'>(null);

  useEffect(() => {
    const m = searchParams.get('mode');
    if (m === 'send' || m === 'receive') setMode(m);
  }, [searchParams]);

  const loadBootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getScanBootstrapAction();
      if (!res.ok) {
        setBanner({ type: 'error', message: res.error || 'Failed to load scan workspace' });
        return;
      }
      setLocations(res.locations);
      setAccessoryProducts(res.accessoryProducts || []);
      setIncomingShipments(res.incomingShipments);
      setPendingClaims(res.pendingClaims);
      setMyLocationName(res.user.locationName);
      if (res.user.locationId) {
        setOperatingLocationId(res.user.locationId);
      } else if (res.locations.length > 0 && !operatingLocationId) {
        setOperatingLocationId(res.locations[0].id);
      }

      const initQty: Record<string, number> = {};
      for (const sh of res.incomingShipments) {
        for (const acc of sh.accessories) {
          initQty[acc.id] = acc.received_qty ?? acc.sent_qty;
        }
      }
      setReceivedQtyMap(initQty);
    } finally {
      setLoading(false);
    }
  }, [operatingLocationId]);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  const otherLocations = useMemo(
    () => locations.filter((l) => l.id !== operatingLocationId),
    [locations, operatingLocationId]
  );

  const accessoryNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of accessoryProducts) map.set(p.sku, p.model_name);
    return map;
  }, [accessoryProducts]);

  const selectedDestinationName = useMemo(
    () => locations.find((l) => l.id === toLocationId)?.name || '',
    [locations, toLocationId]
  );

  const selectedReasonMeta = useMemo(
    () => SCAN_REASON_OPTIONS.find((r) => r.value === reason) || null,
    [reason]
  );

  const orderNoRequired = useMemo(() => {
    if (!selectedReasonMeta) return false;
    if (selectedReasonMeta.requiresOrderNo === true) return true;
    if (selectedReasonMeta.requiresOrderNo === 'conditional') return faultyWasSold === true;
    return false;
  }, [selectedReasonMeta, faultyWasSold]);

  const canProceedFromReason = useMemo(() => {
    if (!reason) return false;
    if (reason === 'FAULTY_DEFECT' && faultyWasSold === null) return false;
    if (orderNoRequired && !linkedOrderNo.trim()) return false;
    return true;
  }, [reason, faultyWasSold, orderNoRequired, linkedOrderNo]);

  const parsedSendSerials = useMemo(() => parseSerialLines(serialsText), [serialsText]);
  const parsedReceiveSerials = useMemo(
    () => parseSerialLines(receiveSerialsText),
    [receiveSerialsText]
  );

  const sendAccessoryUnitsTotal = useMemo(
    () => accessoriesDraft.reduce((sum, a) => sum + a.qty, 0),
    [accessoriesDraft]
  );
  const receiveAccessoryUnitsTotal = useMemo(
    () => receiveAccessories.reduce((sum, a) => sum + a.qty, 0),
    [receiveAccessories]
  );

  const scannedReceiveSet = useMemo(
    () => new Set(parsedReceiveSerials.valid),
    [parsedReceiveSerials.valid]
  );

  const openClaimCount = useMemo(
    () => pendingClaims.filter((c) => c.status === 'PENDING_CLAIM').length,
    [pendingClaims]
  );
  const receiveBadgeCount = incomingShipments.length + openClaimCount;

  const mergeAccessoryIntoList = (
    setter: React.Dispatch<React.SetStateAction<Array<{ sku: string; qty: number }>>>,
    sku: string,
    deltaQty: number
  ) => {
    const cleanQty = Math.max(1, Math.floor(deltaQty) || 1);
    setter((prev) => {
      const idx = prev.findIndex((x) => x.sku === sku);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + cleanQty };
        return next;
      }
      return [...prev, { sku, qty: cleanQty }];
    });
  };

  const updateAccessoryQty = (
    setter: React.Dispatch<React.SetStateAction<Array<{ sku: string; qty: number }>>>,
    sku: string,
    nextQty: number
  ) => {
    if (nextQty <= 0) {
      setter((prev) => prev.filter((x) => x.sku !== sku));
    } else {
      setter((prev) => prev.map((x) => (x.sku === sku ? { ...x, qty: nextQty } : x)));
    }
  };

  const resetSendWizard = () => {
    setSendStep(1);
    setToLocationId('');
    setReason('');
    setFaultyWasSold(null);
    setLinkedOrderNo('');
    setCustomerName('');
    setSendNotes('');
    setSerialsText('');
    setAccessoriesDraft([]);
  };

  const handleDispatchSendOut = async () => {
    if (!operatingLocationId || !toLocationId || !reason) return;
    setBusy(true);
    setBanner(null);
    try {
      const serialsSnapshot = [...parsedSendSerials.valid];
      const accessoriesSnapshot = accessoriesDraft.map((a) => ({
        sku: a.sku,
        sent_qty: a.qty,
        received_qty: null,
        discrepancy_qty: 0,
      }));
      const fromName =
        myLocationName || locations.find((l) => l.id === operatingLocationId)?.name || 'Branch';
      const toName = selectedDestinationName || 'Destination';

      const res = await submitBranchSendOutAction({
        fromLocationId: operatingLocationId,
        toLocationId,
        reason,
        serialNumbers: serialsSnapshot,
        accessories: accessoriesDraft,
        customerName: orderNoRequired ? customerName : '',
        linkedOrderNo: orderNoRequired ? linkedOrderNo : '',
        notes: sendNotes,
      });
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        setLastDispatchedSlip({
          id: res.trackingNumber || `slip-${Date.now()}`,
          entryType: 'SHIPMENT',
          trackingNumber: res.trackingNumber || 'DISPATCH',
          timestamp: new Date().toISOString(),
          receivedAt: null,
          fromLocationId: operatingLocationId,
          fromLocationName: fromName,
          toLocationId,
          toLocationName: toName,
          scrName: fromName,
          receivedByName: null,
          reason,
          status: 'IN_TRANSIT',
          customerName: orderNoRequired ? customerName || null : null,
          linkedOrderNo: orderNoRequired ? linkedOrderNo || null : null,
          notes: sendNotes || null,
          serials: serialsSnapshot,
          accessories: accessoriesSnapshot,
        });
        navigateAnimated('back', () => {
          resetSendWizard();
          setMode('home');
        });
        await loadBootstrap();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReceive = async (shipment: IncomingShipmentSummary) => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await confirmIncomingShipmentAction({
        transactionId: shipment.id,
        receivedAccessories: shipment.accessories.map((a) => ({
          id: a.id,
          receivedQty: receivedQtyMap[a.id] ?? a.sent_qty,
        })),
        notes: receiveNotesMap[shipment.id] || '',
      });
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await loadBootstrap();
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitReceiveClaim = async () => {
    if (!operatingLocationId || !receiveFromId) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await submitReceiveClaimBatchAction({
        fromLocationId: receiveFromId,
        claimingLocationId: operatingLocationId,
        serials: parsedReceiveSerials.valid,
        accessories: receiveAccessories,
        notes: receiveClaimNotes,
      });
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) {
        setReceiveSerialsText('');
        setReceiveAccessories([]);
        setReceiveClaimNotes('');
        await loadBootstrap();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResolveClaim = async (claimId: string, decision: 'APPROVE' | 'REJECT') => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await resolvePendingClaimAction(claimId, decision);
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await loadBootstrap();
    } finally {
      setBusy(false);
    }
  };

  const currentBranchLabel =
    myLocationName || locations.find((l) => l.id === operatingLocationId)?.name || 'Branch';

  const viewKey = mode === 'send' ? `send-${sendStep}` : mode;
  const viewAnimClass = isExiting
    ? 'apple-fade-out'
    : navDirection === 'forward'
      ? 'apple-page-forward'
      : 'apple-page-back';

  return (
    <div className="w-full max-w-3xl mx-auto space-y-5 pb-14">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {mode !== 'home' && (
            <button
              type="button"
              onClick={() => {
                navigateAnimated('back', () => {
                  if (mode === 'send' && sendStep > 1) {
                    setSendStep((s) => (s - 1) as SendStep);
                  } else {
                    setMode('home');
                    setBanner(null);
                  }
                });
              }}
              className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer shrink-0 active:scale-95 transition"
              aria-label="Go back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 truncate">
              {mode === 'home'
                ? `${currentBranchLabel} — Scan`
                : mode === 'send'
                  ? 'Send Out Stock'
                  : 'Receive & Claims'}
            </h1>
            <p className="text-xs text-slate-500 truncate">
              {mode === 'home'
                ? 'Select an action to begin.'
                : mode === 'send'
                  ? `Dispatching from ${currentBranchLabel}`
                  : `Receiving at ${currentBranchLabel}`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Link
            href="/scan/history"
            className="p-2 sm:px-3 sm:py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
            title="View Scan History"
          >
            <History className="w-3.5 h-3.5 text-indigo-600" />
            <span className="hidden sm:inline">History</span>
          </Link>
          <button
            type="button"
            onClick={loadBootstrap}
            disabled={loading}
            className="p-2 sm:px-3 sm:py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Admin Branch Switcher */}
      {isAdmin && (
        <div className="p-3 rounded-xl border border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center gap-2 text-xs min-w-0">
          <div className="flex items-center gap-1.5 shrink-0">
            <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="font-semibold text-slate-700">Operating Branch:</span>
          </div>
          <select
            value={operatingLocationId}
            onChange={(e) => setOperatingLocationId(e.target.value)}
            className="w-full sm:flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
          >
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.type})
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span className="break-words">{banner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="cursor-pointer shrink-0"
            aria-label="Dismiss message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Post-Dispatch 1-Click Slip Download Card */}
      {lastDispatchedSlip && (
        <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="min-w-0">
            <p className="font-bold text-emerald-950">
              Dispatch Slip Ready: <span className="font-mono">{lastDispatchedSlip.trackingNumber}</span>
            </p>
            <p className="text-emerald-800 text-[11px] mt-0.5">
              Download to share via WhatsApp or email with Operations / receiving branch.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => downloadShipmentSlipPdf(lastDispatchedSlip)}
              className="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-900 font-bold hover:bg-emerald-100 inline-flex items-center gap-1 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-red-600" />
              PDF Slip
            </button>
            <button
              type="button"
              onClick={() => downloadShipmentSlipExcel(lastDispatchedSlip)}
              className="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-900 font-bold hover:bg-emerald-100 inline-flex items-center gap-1 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Excel
            </button>
            <button
              type="button"
              onClick={() => setLastDispatchedSlip(null)}
              className="p-1 text-emerald-700 hover:text-emerald-950 cursor-pointer"
              aria-label="Dismiss slip bar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ── ANIMATED VIEWPORT ── */}
      <div key={viewKey} className={`${viewAnimClass} min-w-0`}>
        {/* ============================================================
            MODE 1: HOME — TWO CLEAR ACTION CARDS
           ============================================================ */}
        {mode === 'home' && (
          <div className="space-y-4 pt-1">
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
              <p>
                <strong className="text-slate-900">HQ Returns &amp; Faulty Stock:</strong> Routine
                SHS transfers sync automatically from Bluetti CRM. Use{' '}
                <strong className="text-slate-900">Branch Scan</strong> to send{' '}
                <strong>repossessed</strong> or <strong>faulty / defective</strong> units back to
                HQ, or to confirm incoming physical deliveries.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => {
                navigateAnimated('forward', () => {
                  resetSendWizard();
                  setBanner(null);
                  setMode('send');
                });
              }}
              className="group p-6 rounded-2xl bg-indigo-600 hover:bg-indigo-700 active:scale-[0.985] text-white shadow-md text-left flex flex-col justify-between gap-6 transition cursor-pointer"
            >
              <div className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center">
                <Send className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-lg font-bold tracking-tight">Send Out</span>
                  <ArrowRight className="w-5 h-5 group-hover:translate-x-1 transition-transform" />
                </div>
                <p className="text-xs text-indigo-100 mt-1">
                  Return repossessed or faulty devices to HQ, or dispatch items to another branch.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                navigateAnimated('forward', () => {
                  setBanner(null);
                  setMode('receive');
                });
              }}
              className="group p-6 rounded-2xl bg-white hover:border-emerald-400 active:scale-[0.985] border border-slate-200 text-slate-900 shadow-sm text-left flex flex-col justify-between gap-6 transition cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center">
                  <PackageCheck className="w-5 h-5" />
                </div>
                {receiveBadgeCount > 0 && (
                  <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
                    {receiveBadgeCount} pending
                  </span>
                )}
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-lg font-bold tracking-tight">Receive</span>
                  <ArrowRight className="w-5 h-5 text-slate-400 group-hover:text-emerald-600 group-hover:translate-x-1 transition-transform" />
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Confirm incoming faulty/repossessed returns at HQ, verify branch deliveries, or
                  approve claims.
                </p>
              </div>
            </button>
            </div>
          </div>
        )}

        {/* ============================================================
            MODE 2: SEND OUT (BREADCRUMB + 3 STEPS)
           ============================================================ */}
        {mode === 'send' && (
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 sm:p-6 space-y-5 min-w-0">
            {/* Interactive Breadcrumb Trail */}
            <nav
              aria-label="Send out progress"
              className="flex flex-wrap items-center gap-1.5 text-xs pb-3 border-b border-slate-100"
            >
              <button
                type="button"
                onClick={() => navigateAnimated('back', () => setMode('home'))}
                className="text-slate-400 hover:text-slate-700 font-medium cursor-pointer"
              >
                Scan
              </button>
              <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              <button
                type="button"
                onClick={() => {
                  if (sendStep !== 1) navigateAnimated('back', () => setSendStep(1));
                }}
                className={`font-semibold transition cursor-pointer ${
                  sendStep === 1
                    ? 'text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md'
                    : 'text-slate-600 hover:text-indigo-700'
                }`}
              >
                {selectedDestinationName || 'Destination'}
              </button>

              {sendStep >= 2 && (
                <>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                  <button
                    type="button"
                    onClick={() => {
                      if (sendStep > 2) navigateAnimated('back', () => setSendStep(2));
                    }}
                    className={`font-semibold transition cursor-pointer ${
                      sendStep === 2
                        ? 'text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md'
                        : 'text-slate-600 hover:text-indigo-700'
                    }`}
                  >
                    {selectedReasonMeta?.label || 'Reason'}
                  </button>
                </>
              )}

              {sendStep === 3 && (
                <>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                  <span className="font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md">
                    Manifest
                  </span>
                </>
              )}
            </nav>

            {/* ── STEP 1: DESTINATION (SINGLE FUSED COMBOBOX + CONFIRM) ── */}
            {sendStep === 1 && (
              <div className="space-y-5 min-w-0">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Where are you sending this stock?
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Type a branch name or select from the list, then confirm below.
                  </p>
                </div>

                <BranchCombobox
                  label="Destination Branch or Warehouse"
                  placeholder="Type to search or tap to browse..."
                  options={otherLocations}
                  value={toLocationId}
                  onChange={setToLocationId}
                  accent="indigo"
                />

                <div className="pt-2">
                  <button
                    type="button"
                    disabled={!toLocationId}
                    onClick={() => navigateAnimated('forward', () => setSendStep(2))}
                    className="w-full py-3.5 px-5 text-sm font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white shadow-sm inline-flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-40"
                  >
                    {selectedDestinationName
                      ? `Confirm ${selectedDestinationName} & Continue`
                      : 'Select a Destination to Continue'}
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                </div>
              </div>
            )}

            {/* ── STEP 2: REASON MODAL + PROGRESSIVE DETAILS ── */}
            {sendStep === 2 && (
              <div className="space-y-5 min-w-0">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Why are you sending this?</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Choose a reason to reveal the required dispatch fields.
                  </p>
                </div>

                {/* Trigger button for Reason Modal */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Dispatch Reason
                  </label>
                  <button
                    type="button"
                    onClick={() => setReasonModalOpen(true)}
                    className={`w-full px-3.5 py-3 rounded-xl border text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                      selectedReasonMeta
                        ? 'border-indigo-400 bg-indigo-50/40 text-indigo-950'
                        : 'border-slate-300 bg-white text-slate-400 hover:border-slate-400'
                    }`}
                  >
                    <div className="min-w-0">
                      <p
                        className={`text-sm font-semibold truncate ${
                          selectedReasonMeta ? 'text-slate-900' : 'text-slate-400'
                        }`}
                      >
                        {selectedReasonMeta ? selectedReasonMeta.label : 'Select reason...'}
                      </p>
                      {selectedReasonMeta && (
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          {selectedReasonMeta.description}
                        </p>
                      )}
                    </div>
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  </button>
                </div>

                {/* Conditional Sold/Unsold toggle for Faulty Device */}
                {reason === 'FAULTY_DEFECT' && (
                  <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 space-y-2.5 apple-page-forward">
                    <p className="text-xs font-bold text-amber-950">
                      Was this faulty device already sold to a customer?
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setFaultyWasSold(true)}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold border cursor-pointer transition ${
                          faultyWasSold === true
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white text-slate-700 border-slate-300'
                        }`}
                      >
                        Yes (Sold)
                      </button>
                      <button
                        type="button"
                        onClick={() => setFaultyWasSold(false)}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold border cursor-pointer transition ${
                          faultyWasSold === false
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white text-slate-700 border-slate-300'
                        }`}
                      >
                        No (Unsold / DOA)
                      </button>
                    </div>
                  </div>
                )}

                {/* Contextual Details revealed AFTER confirming Reason */}
                {reason && (reason !== 'FAULTY_DEFECT' || faultyWasSold !== null) && (
                  <div className="space-y-3.5 pt-1 apple-page-forward">
                    {orderNoRequired && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            CRM Order Number <span className="text-red-600">*</span>
                          </label>
                          <input
                            type="text"
                            value={linkedOrderNo}
                            onChange={(e) => setLinkedOrderNo(e.target.value)}
                            placeholder="e.g. NG2026..."
                            className="w-full font-mono text-sm px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Customer Name (optional)
                          </label>
                          <input
                            type="text"
                            value={customerName}
                            onChange={(e) => setCustomerName(e.target.value)}
                            placeholder="Customer full name"
                            className="w-full text-sm px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                          />
                        </div>
                      </>
                    )}
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Notes (optional)
                      </label>
                      <textarea
                        rows={2}
                        value={sendNotes}
                        onChange={(e) => setSendNotes(e.target.value)}
                        placeholder={
                          orderNoRequired
                            ? 'Condition, fault details, or missing accessories...'
                            : 'Dispatch note, driver details, or waybill info...'
                        }
                        className="w-full text-sm px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                      />
                    </div>
                  </div>
                )}

                <div className="pt-1">
                  <button
                    type="button"
                    disabled={!canProceedFromReason}
                    onClick={() => navigateAnimated('forward', () => setSendStep(3))}
                    className="w-full py-3.5 px-6 text-sm font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white inline-flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-40"
                  >
                    Continue to Scan Manifest
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* ── STEP 3: MULTI-UNIT, MULTI-SKU, MULTI-ACCESSORY MANIFEST ── */}
            {sendStep === 3 && (
              <div className="space-y-5 min-w-0">
                {linkedOrderNo.trim() && (
                  <div className="flex items-center justify-between text-xs px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200">
                    <span className="text-slate-600 font-medium">Linked Order</span>
                    <span className="font-mono font-bold text-slate-900">
                      {linkedOrderNo.trim()}
                    </span>
                  </div>
                )}

                {/* Primary Action Row: Continuous Camera Scan + Multi-Select Accessories Sheet */}
                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setCameraOpenFor('send')}
                    className="w-full py-5 px-5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 active:scale-[0.985] text-white shadow-md flex flex-col items-center justify-center gap-1.5 transition cursor-pointer"
                  >
                    <div className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center">
                      <Camera className="w-6 h-6" />
                    </div>
                    <span className="text-base font-bold">Scan Barcodes (Continuous)</span>
                    <span className="text-xs text-indigo-100 text-center">
                      Scan multiple devices across any SKUs + accessory boxes without closing the
                      camera
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setAccessorySheetFor('send')}
                    className="w-full py-3 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <Package className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span>
                      {accessoriesDraft.length > 0
                        ? `Edit / Add More Accessories (${accessoriesDraft.length} SKUs • ${sendAccessoryUnitsTotal} units)`
                        : 'Add Accessories Manually'}
                    </span>
                  </button>
                </div>

                {/* Compact Manual Serial Entry */}
                <div className="border-t border-slate-100 pt-2">
                  <button
                    type="button"
                    onClick={() => setSendManualOpen((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 hover:text-slate-800 py-1 cursor-pointer"
                  >
                    <span className="text-left">
                      Or type / paste multiple serial numbers manually
                    </span>
                    {sendManualOpen ? (
                      <ChevronUp className="w-4 h-4 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 shrink-0" />
                    )}
                  </button>
                  {sendManualOpen && (
                    <textarea
                      rows={4}
                      value={serialsText}
                      onChange={(e) => setSerialsText(e.target.value)}
                      placeholder="Paste or type serial numbers (one per line)..."
                      className="mt-2 w-full font-mono text-xs p-3 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  )}
                </div>

                {/* LIVE SHIPMENT MANIFEST (CART) */}
                <div className="border-t border-slate-200 pt-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-slate-500" />
                      Shipment Manifest
                    </h3>
                    <span className="text-xs font-semibold text-slate-500 tabular-nums">
                      {parsedSendSerials.valid.length} device
                      {parsedSendSerials.valid.length === 1 ? '' : 's'} • {sendAccessoryUnitsTotal}{' '}
                      acc.
                    </span>
                  </div>

                  {parsedSendSerials.valid.length === 0 && accessoriesDraft.length === 0 ? (
                    <div className="py-6 px-4 rounded-xl border border-dashed border-slate-200 text-center text-xs text-slate-500">
                      Your shipment manifest is empty. Tap <strong>Scan Barcodes</strong> to scan
                      devices continuously, or <strong>Add Accessories</strong> above.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {/* Serialized Units List */}
                      {parsedSendSerials.valid.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                            <span className="font-semibold text-slate-700">
                              Serialized Units ({parsedSendSerials.valid.length})
                            </span>
                            <div className="flex items-center gap-2">
                              {parsedSendSerials.ignoredDuplicates > 0 && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-semibold">
                                  {parsedSendSerials.ignoredDuplicates} dup
                                </span>
                              )}
                              {parsedSendSerials.ignoredPaygo > 0 && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-semibold">
                                  {parsedSendSerials.ignoredPaygo} PayGo
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => setSerialsText('')}
                                className="text-[11px] font-semibold text-slate-400 hover:text-red-600 cursor-pointer"
                              >
                                Clear all
                              </button>
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                            {parsedSendSerials.valid.map((sn) => (
                              <span
                                key={sn}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-mono text-xs text-slate-800 max-w-full break-all"
                              >
                                {sn}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSerialsText(
                                      parsedSendSerials.valid.filter((x) => x !== sn).join('\n')
                                    )
                                  }
                                  className="text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                                  aria-label={`Remove ${sn}`}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Accessories List with Live Inline Steppers */}
                      {accessoriesDraft.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-slate-700">
                              Accessories ({accessoriesDraft.length} SKUs •{' '}
                              {sendAccessoryUnitsTotal} units)
                            </span>
                            <button
                              type="button"
                              onClick={() => setAccessorySheetFor('send')}
                              className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-0.5 cursor-pointer"
                            >
                              <Plus className="w-3 h-3" /> Add more
                            </button>
                          </div>
                          <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 bg-white">
                            {accessoriesDraft.map((a) => (
                              <div
                                key={a.sku}
                                className="px-3 py-2.5 flex items-center justify-between gap-2 min-w-0"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="font-mono text-xs font-bold text-slate-900 truncate">
                                    {a.sku}
                                  </p>
                                  {accessoryNameMap.get(a.sku) && (
                                    <p className="text-[11px] text-slate-500 truncate">
                                      {accessoryNameMap.get(a.sku)}
                                    </p>
                                  )}
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <div className="flex items-center border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateAccessoryQty(setAccessoriesDraft, a.sku, a.qty - 1)
                                      }
                                      className="w-7 h-7 text-xs font-bold text-slate-600 hover:bg-slate-200 cursor-pointer"
                                    >
                                      −
                                    </button>
                                    <span className="w-8 text-center text-xs font-bold text-slate-900 tabular-nums">
                                      {a.qty}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateAccessoryQty(setAccessoriesDraft, a.sku, a.qty + 1)
                                      }
                                      className="w-7 h-7 text-xs font-bold text-slate-600 hover:bg-slate-200 cursor-pointer"
                                    >
                                      +
                                    </button>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateAccessoryQty(setAccessoriesDraft, a.sku, 0)
                                    }
                                    className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                                    aria-label={`Remove ${a.sku}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Dispatch CTA */}
                <button
                  type="button"
                  disabled={
                    busy || (parsedSendSerials.valid.length === 0 && accessoriesDraft.length === 0)
                  }
                  onClick={handleDispatchSendOut}
                  className="w-full py-3.5 px-5 text-sm font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white shadow-sm inline-flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-40"
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    {busy
                      ? 'Dispatching...'
                      : `Dispatch to ${selectedDestinationName} (${parsedSendSerials.valid.length + sendAccessoryUnitsTotal} total items)`}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            MODE 3: UNIFIED RECEIVE & CLAIMS
           ============================================================ */}
        {mode === 'receive' && (
          <div className="space-y-5 min-w-0">
            {/* Breadcrumb */}
            <nav aria-label="Receive breadcrumb" className="flex items-center gap-1.5 text-xs px-1">
              <button
                type="button"
                onClick={() => navigateAnimated('back', () => setMode('home'))}
                className="text-slate-400 hover:text-slate-700 font-medium cursor-pointer"
              >
                Scan
              </button>
              <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
                Receive &amp; Claims
              </span>
            </nav>

            {/* TOP CARD: Scan to Receive / Create Claim Request */}
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 sm:p-6 space-y-4 min-w-0">
              <div>
                <h2 className="text-base font-bold text-slate-900">Scan Received Stock</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Pick the branch you received stock from, then scan multiple devices and
                  accessories to submit a claiming request.
                </p>
              </div>

              <BranchCombobox
                label="Received From Branch *"
                placeholder="Type branch name or tap to browse..."
                options={otherLocations}
                value={receiveFromId}
                onChange={setReceiveFromId}
                accent="emerald"
              />

              {/* Primary Action Row */}
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={!receiveFromId}
                  onClick={() => setCameraOpenFor('receive')}
                  className="w-full py-5 px-5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.985] text-white shadow-md flex flex-col items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-40"
                >
                  <div className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center">
                    <Camera className="w-6 h-6" />
                  </div>
                  <span className="text-sm font-bold">
                    {receiveFromId
                      ? 'Scan Received Barcodes (Continuous)'
                      : 'Select Branch Above to Scan'}
                  </span>
                  <span className="text-[11px] text-emerald-100 text-center">
                    Scan multiple devices across SKUs + accessory boxes in one session
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!receiveFromId}
                  onClick={() => setAccessorySheetFor('receive')}
                  className="w-full py-3 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-40"
                >
                  <Package className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    {receiveAccessories.length > 0
                      ? `Edit / Add Accessories (${receiveAccessories.length} SKUs • ${receiveAccessoryUnitsTotal} units)`
                      : 'Add Received Accessories Manually'}
                  </span>
                </button>
              </div>

              {/* Scanned Serial Chips */}
              {parsedReceiveSerials.valid.length > 0 && (
                <div className="flex flex-wrap gap-1.5 p-2.5 rounded-xl bg-slate-50 border border-slate-200 max-h-40 overflow-y-auto">
                  {parsedReceiveSerials.valid.map((sn) => (
                    <span
                      key={sn}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-mono text-xs text-slate-800 max-w-full break-all"
                    >
                      {sn}
                      <button
                        type="button"
                        onClick={() =>
                          setReceiveSerialsText(
                            parsedReceiveSerials.valid.filter((x) => x !== sn).join('\n')
                          )
                        }
                        className="text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {/* Compact Manual Serial Input */}
              <div>
                <button
                  type="button"
                  onClick={() => setReceiveManualOpen((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 hover:text-slate-800 py-1 cursor-pointer"
                >
                  <span className="text-left">Or type / paste serial numbers manually</span>
                  {receiveManualOpen ? (
                    <ChevronUp className="w-4 h-4 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 shrink-0" />
                  )}
                </button>
                {receiveManualOpen && (
                  <textarea
                    rows={3}
                    value={receiveSerialsText}
                    onChange={(e) => setReceiveSerialsText(e.target.value)}
                    placeholder="Type or paste serial numbers (one per line)..."
                    className="mt-2 w-full font-mono text-xs p-3 rounded-xl border border-slate-300"
                  />
                )}
              </div>

              {/* Added Accessories with Inline Steppers */}
              {receiveAccessories.length > 0 && (
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 bg-white">
                  {receiveAccessories.map((a) => (
                    <div
                      key={a.sku}
                      className="px-3 py-2 flex items-center justify-between gap-2 min-w-0"
                    >
                      <span className="font-mono text-xs font-bold text-slate-900 truncate">
                        {a.sku}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="flex items-center border border-slate-200 rounded-lg overflow-hidden bg-slate-50">
                          <button
                            type="button"
                            onClick={() =>
                              updateAccessoryQty(setReceiveAccessories, a.sku, a.qty - 1)
                            }
                            className="w-7 h-7 text-xs font-bold text-slate-600 hover:bg-slate-200 cursor-pointer"
                          >
                            −
                          </button>
                          <span className="w-8 text-center text-xs font-bold tabular-nums">
                            {a.qty}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              updateAccessoryQty(setReceiveAccessories, a.sku, a.qty + 1)
                            }
                            className="w-7 h-7 text-xs font-bold text-slate-600 hover:bg-slate-200 cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => updateAccessoryQty(setReceiveAccessories, a.sku, 0)}
                          className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <input
                type="text"
                value={receiveClaimNotes}
                onChange={(e) => setReceiveClaimNotes(e.target.value)}
                placeholder="Optional note (e.g. arrived via bus / driver name)..."
                className="w-full text-xs px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white"
              />

              <button
                type="button"
                disabled={
                  busy ||
                  !receiveFromId ||
                  (parsedReceiveSerials.valid.length === 0 && receiveAccessories.length === 0)
                }
                onClick={handleSubmitReceiveClaim}
                className="w-full py-3 px-4 text-sm font-bold rounded-xl bg-slate-900 hover:bg-slate-800 text-white cursor-pointer disabled:opacity-40"
              >
                {busy
                  ? 'Submitting...'
                  : `Submit Claiming Request (${parsedReceiveSerials.valid.length + receiveAccessoryUnitsTotal} items)`}
              </button>
            </div>

            {/* INCOMING DISPATCHED SHIPMENTS */}
            {incomingShipments.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 sm:p-5 space-y-3 min-w-0">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <PackageCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  Incoming Dispatched Shipments ({incomingShipments.length})
                </h2>

                <div className="divide-y divide-slate-200">
                  {incomingShipments.map((sh) => (
                    <div key={sh.id} className="py-4 first:pt-1 last:pb-0 space-y-3 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono text-sm font-bold text-slate-900 break-all">
                            {sh.tracking_number}
                          </span>
                          <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-100 text-indigo-800">
                            {sh.return_reason === 'BRANCH_TRANSFER'
                              ? 'Transfer to Branch'
                              : sh.return_reason || 'Transfer to Branch'}
                          </span>
                          <p className="text-xs text-slate-600 mt-0.5">
                            From <strong>{sh.from_location_name}</strong> →{' '}
                            <strong>{sh.to_location_name}</strong>
                          </p>
                        </div>
                        <span className="text-[11px] font-bold text-amber-800 bg-amber-100 px-2.5 py-1 rounded-full shrink-0">
                          IN_TRANSIT
                        </span>
                      </div>

                      {sh.serials.length > 0 && (
                        <div className="space-y-1.5">
                          <p className="text-[11px] font-semibold text-slate-600">
                            Expected Serialized Units ({sh.serials.length}):
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {sh.serials.map((sn) => {
                              const matched = scannedReceiveSet.has(sn.toUpperCase());
                              return (
                                <span
                                  key={sn}
                                  className={`px-2 py-0.5 rounded font-mono text-[11px] border break-all ${
                                    matched
                                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800 font-bold'
                                      : 'bg-slate-50 border-slate-200 text-slate-700'
                                  }`}
                                >
                                  {matched ? '✓ ' : ''}
                                  {sn}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {sh.accessories.length > 0 && (
                        <div className="space-y-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
                          <p className="text-[11px] font-semibold text-slate-600">
                            Confirm Received Accessory Quantities (shortfalls auto-flag):
                          </p>
                          {sh.accessories.map((a) => (
                            <div
                              key={a.id}
                              className="flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-mono font-semibold text-slate-800 break-all">
                                {a.sku} (Sent: {a.sent_qty})
                              </span>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="text-slate-500">Received:</span>
                                <input
                                  type="number"
                                  min={0}
                                  value={receivedQtyMap[a.id] ?? a.sent_qty}
                                  onChange={(e) =>
                                    setReceivedQtyMap((m) => ({
                                      ...m,
                                      [a.id]: Math.max(0, Number(e.target.value) || 0),
                                    }))
                                  }
                                  className="w-16 px-2 py-1 rounded-lg border border-slate-300 bg-white text-center font-bold"
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <input
                          type="text"
                          value={receiveNotesMap[sh.id] || ''}
                          onChange={(e) =>
                            setReceiveNotesMap((m) => ({ ...m, [sh.id]: e.target.value }))
                          }
                          placeholder="Optional receipt notes..."
                          className="flex-1 min-w-0 text-xs px-3 py-2 rounded-lg border border-slate-300 bg-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleConfirmReceive(sh)}
                          className="px-4 py-2 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          Confirm &amp; Lock Receipt
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* CLAIMING RECEIPTS LIST */}
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 sm:p-5 space-y-3 min-w-0">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                Claiming Receipts ({pendingClaims.length})
              </h2>

              {pendingClaims.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">
                  No claiming receipts yet. Scan received items above to create one.
                </p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {pendingClaims.map((c) => {
                    const canResolve =
                      c.status === 'PENDING_CLAIM' &&
                      (isAdmin || c.from_location_id === operatingLocationId);

                    return (
                      <div key={c.id} className="py-3 first:pt-1 last:pb-0 space-y-2 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-mono text-xs font-bold text-slate-900 break-all">
                              {c.serial_number}
                            </p>
                            <p className="text-[11px] text-slate-600 mt-0.5">
                              From <strong>{c.from_location_name}</strong> → Claimed by{' '}
                              <strong>{c.to_location_name}</strong>
                            </p>
                            {c.notes && (
                              <p className="text-[11px] text-slate-500 mt-0.5 break-words">
                                {c.notes}
                              </p>
                            )}
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                              c.status === 'PENDING_CLAIM'
                                ? 'bg-amber-100 text-amber-800'
                                : c.status === 'APPROVED'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-red-100 text-red-800'
                            }`}
                          >
                            {c.status === 'PENDING_CLAIM' ? 'PENDING' : c.status}
                          </span>
                        </div>

                        {canResolve && (
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleResolveClaim(c.id, 'APPROVE')}
                              className="flex-1 py-2 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer disabled:opacity-50"
                            >
                              Approve Transfer
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleResolveClaim(c.id, 'REJECT')}
                              className="flex-1 py-2 text-xs font-bold rounded-lg border border-red-300 bg-white hover:bg-red-50 text-red-700 cursor-pointer disabled:opacity-50"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Reason Selector Modal */}
      <ReasonSelectorModal
        isOpen={reasonModalOpen}
        initialValue={reason}
        onClose={() => setReasonModalOpen(false)}
        onConfirm={(selected) => {
          setReason(selected);
          if (selected !== 'FAULTY_DEFECT') setFaultyWasSold(null);
          setReasonModalOpen(false);
        }}
      />

      {/* Multi-Select Accessories Sheet */}
      <MultiAccessorySheet
        isOpen={accessorySheetFor !== null}
        products={accessoryProducts}
        currentItems={accessorySheetFor === 'send' ? accessoriesDraft : receiveAccessories}
        onClose={() => setAccessorySheetFor(null)}
        onSave={(items) => {
          if (accessorySheetFor === 'send') {
            setAccessoriesDraft(items);
          } else if (accessorySheetFor === 'receive') {
            setReceiveAccessories(items);
          }
        }}
      />

      {/* Smart Continuous Camera Scanner Modal */}
      <BluettiCameraScanner
        isOpen={cameraOpenFor !== null}
        title={
          cameraOpenFor === 'send'
            ? `Scan Out → ${selectedDestinationName || 'Destination'}`
            : 'Scan Received Stock'
        }
        subtitle={
          cameraOpenFor === 'send'
            ? `${parsedSendSerials.valid.length} unit(s) • ${sendAccessoryUnitsTotal} acc. in manifest — keep scanning`
            : `${parsedReceiveSerials.valid.length} unit(s) • ${receiveAccessoryUnitsTotal} acc. scanned — keep scanning`
        }
        existingSerials={
          cameraOpenFor === 'send' ? parsedSendSerials.valid : parsedReceiveSerials.valid
        }
        nonSerializedProducts={accessoryProducts}
        onClose={() => setCameraOpenFor(null)}
        onScanSerial={(sn) => {
          if (cameraOpenFor === 'send') {
            setSerialsText((prev) => (prev.trim() ? `${prev.trim()}\n${sn}` : sn));
          } else if (cameraOpenFor === 'receive') {
            setReceiveSerialsText((prev) => (prev.trim() ? `${prev.trim()}\n${sn}` : sn));
          }
        }}
        onScanNonSerializedSku={(product, qty) => {
          if (cameraOpenFor === 'send') {
            mergeAccessoryIntoList(setAccessoriesDraft, product.sku, qty);
          } else if (cameraOpenFor === 'receive') {
            mergeAccessoryIntoList(setReceiveAccessories, product.sku, qty);
          }
        }}
      />
    </div>
  );
}


export default function BranchScanPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs text-slate-400">Loading scanner...</div>}>
      <BranchScanPageInner />
    </Suspense>
  );
}
