'use client';

// ============================================================
// PSMI System — Dedicated Per-SKU Verify Mode Page
// Route: /shs/ground-zero/[sku]?branch=...
// ============================================================
// Mobile-first, single-task verification workspace for one SKU:
// 1. Hero "Scan Box Barcode" camera CTA
// 2. Compact optional manual serial input
// 3. Live 6-bucket classification & Submit
// 4. Clean "Done" state with "Next Flagged SKU" or "Stop"
// ============================================================

import { useState, useEffect, useCallback, useMemo, Suspense } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  AlertTriangle,
  ScanBarcode,
  RefreshCw,
  X,
  ArrowRight,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { BluettiCameraScanner } from '@/components/shs/bluetti-camera-scanner';
import {
  getGroundZeroOverviewAction,
  runVerifyModeScanAction,
  saveVerifyModeSessionAction,
  getVerifyModeSessionsAction,
  type GroundZeroOverview,
  type VerifyClassificationResult,
} from '@/actions/shs/ground-zero';

function VerifySkuPageInner() {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();

  const sku = decodeURIComponent(String(params?.sku || ''));
  const branchParam = searchParams.get('branch') || '';

  const [overview, setOverview] = useState<GroundZeroOverview | null>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [scanInput, setScanInput] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [verifyNotes, setVerifyNotes] = useState('');
  const [verifyResult, setVerifyResult] = useState<VerifyClassificationResult | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [completed, setCompleted] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, sess] = await Promise.all([
        getGroundZeroOverviewAction(),
        getVerifyModeSessionsAction(),
      ]);
      setOverview(ov);
      setSessions(sess);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    // Reset local scan state whenever SKU param changes (e.g. clicking "Next Flagged SKU")
    setScanInput('');
    setVerifyNotes('');
    setVerifyResult(null);
    setCompleted(false);
    setBanner(null);
  }, [sku, branchParam, loadData]);

  // Resolve branch name
  const branch = useMemo(() => {
    if (branchParam) return branchParam;
    if (!overview) return '';
    const matchingBranches = Array.from(
      new Set(overview.rows.filter((r) => r.sku === sku).map((r) => r.branch))
    );
    if (matchingBranches.length === 1) return matchingBranches[0];
    const allBranches = Array.from(new Set(overview.rows.map((r) => r.branch)));
    return allBranches[0] || '';
  }, [branchParam, overview, sku]);

  const row = useMemo(() => {
    if (!overview || !branch) return null;
    return (
      overview.rows.find(
        (r) =>
          r.branch.toLowerCase() === branch.toLowerCase() &&
          r.sku.toLowerCase() === sku.toLowerCase()
      ) || null
    );
  }, [overview, branch, sku]);

  const submittedSkuSet = useMemo(() => {
    const s = new Set<string>();
    for (const sess of sessions) {
      if (
        sess.branch?.toLowerCase() === branch.toLowerCase() &&
        (sess.status === 'PENDING_REVIEW' || sess.status === 'APPROVED')
      ) {
        s.add(sess.sku);
      }
    }
    return s;
  }, [sessions, branch]);

  const nextFlaggedSku = useMemo(() => {
    if (!overview || !branch) return null;
    const flagged = overview.rows
      .filter(
        (r) =>
          r.branch.toLowerCase() === branch.toLowerCase() &&
          r.is_serialized &&
          (r.status === 'SHORTFALL' || r.status === 'SURPLUS')
      )
      .sort((a, b) => a.sku.localeCompare(b.sku));

    return (
      flagged.find(
        (r) => r.sku.toLowerCase() !== sku.toLowerCase() && !submittedSkuSet.has(r.sku)
      ) || null
    );
  }, [overview, branch, sku, submittedSkuSet]);

  const liveParsed = useMemo(() => {
    const tokens = scanInput
      .split(/[\s,;]+/)
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length >= 4);
    const seen = new Set<string>();
    const unique: string[] = [];
    let duplicates = 0;
    for (const t of tokens) {
      if (seen.has(t)) duplicates += 1;
      else {
        seen.add(t);
        unique.push(t);
      }
    }
    return { unique, duplicates };
  }, [scanInput]);

  const handleRemoveSerial = (sn: string) => {
    const remaining = liveParsed.unique.filter((s) => s !== sn);
    setScanInput(remaining.join('\n'));
    setVerifyResult(null);
  };

  const handleRunVerify = async () => {
    if (!branch || !sku) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await runVerifyModeScanAction({
        branch,
        sku,
        scannedSerials: liveParsed.unique,
      });
      if (res.success && res.result) {
        setVerifyResult(res.result);
      } else {
        setBanner({ type: 'error', message: res.message || 'Verification failed' });
      }
    } catch (err: any) {
      setBanner({ type: 'error', message: err.message || 'Verification failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitVerification = async () => {
    if (!branch || !sku) return;
    setBusy(true);
    setBanner(null);
    try {
      let resultToSave = verifyResult;
      if (!resultToSave) {
        const classified = await runVerifyModeScanAction({
          branch,
          sku,
          scannedSerials: liveParsed.unique,
        });
        if (!classified.success || !classified.result) {
          setBanner({ type: 'error', message: classified.message || 'Classification failed' });
          return;
        }
        resultToSave = classified.result;
        setVerifyResult(resultToSave);
      }

      const res = await saveVerifyModeSessionAction({
        result: resultToSave,
        notes: verifyNotes,
      });
      if (res.success) {
        setCompleted(true);
        const sess = await getVerifyModeSessionsAction();
        setSessions(sess);
      } else {
        setBanner({ type: 'error', message: res.message });
      }
    } catch (err: any) {
      setBanner({ type: 'error', message: err.message || 'Failed to submit verification' });
    } finally {
      setBusy(false);
    }
  };

  const targetQty = row?.physical_qty ?? 0;
  const scannedCount = liveParsed.unique.length;
  const pct = targetQty > 0 ? Math.min(100, Math.round((scannedCount / targetQty) * 100)) : 0;

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto py-16 text-center text-xs text-slate-400">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-500" />
        Loading SKU verification details...
      </div>
    );
  }

  return (
    <div className="w-full max-w-2xl mx-auto space-y-5 pb-10 overflow-x-hidden apple-page-forward">
      {/* Top Navigation */}
      <div className="flex items-center justify-between gap-2">
        <Link
          href="/shs/ground-zero"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Verification List
        </Link>
        {branch && (
          <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700">
            {branch}
          </span>
        )}
      </div>

      {/* SKU Header Card */}
      <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600">
              SKU Verification
            </p>
            <h1 className="font-mono text-lg sm:text-xl font-extrabold text-slate-900 break-all mt-0.5">
              {sku}
            </h1>
          </div>
          {row && (
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0 ${
                row.status === 'SHORTFALL'
                  ? 'bg-amber-100 text-amber-800'
                  : row.status === 'SURPLUS'
                    ? 'bg-red-100 text-red-800'
                    : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {row.status}
            </span>
          )}
        </div>

        {row && (
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-600">
                Scan all <strong className="text-slate-900">{targetQty}</strong> physical box
                {targetQty === 1 ? '' : 'es'} on your shelf
              </span>
              <span
                className={`font-bold tabular-nums ${
                  targetQty > 0 && scannedCount === targetQty
                    ? 'text-emerald-700'
                    : scannedCount > targetQty && targetQty > 0
                      ? 'text-amber-700'
                      : 'text-indigo-700'
                }`}
              >
                {scannedCount} / {targetQty} scanned
              </span>
            </div>
            <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  targetQty > 0 && scannedCount === targetQty
                    ? 'bg-emerald-500'
                    : scannedCount > targetQty && targetQty > 0
                      ? 'bg-amber-500'
                      : 'bg-indigo-600'
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-500">
              CRM currently lists <strong>{row.system_qty}</strong> serial
              {row.system_qty === 1 ? '' : 's'} at {branch}.
            </p>
          </div>
        )}
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.message}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ── COMPLETION STATE ("DONE") ── */}
      {completed ? (
        <div className="p-8 rounded-2xl bg-emerald-50 border border-emerald-200 text-center space-y-5">
          <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-8 h-8" />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-extrabold text-emerald-950">Done!</h2>
            <p className="text-xs text-emerald-800 max-w-sm mx-auto">
              Verification for <strong className="font-mono">{sku}</strong> ({scannedCount} serial
              {scannedCount === 1 ? '' : 's'}) has been submitted for HQ review. You don&apos;t need
              to touch this SKU again.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-2">
            {nextFlaggedSku && (
              <button
                type="button"
                onClick={() =>
                  router.push(
                    `/shs/ground-zero/${encodeURIComponent(nextFlaggedSku.sku)}?branch=${encodeURIComponent(branch)}`
                  )
                }
                className="px-5 py-3 text-sm font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                Next Flagged SKU ({nextFlaggedSku.sku})
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
            <Link
              href="/shs/ground-zero"
              className="px-5 py-3 text-sm font-semibold rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 inline-flex items-center justify-center cursor-pointer"
            >
              Stop &amp; Back to List
            </Link>
          </div>
        </div>
      ) : (
        <>
          {/* ── HERO PRIMARY SCAN BUTTON ── */}
          <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-4">
            <button
              type="button"
              onClick={() => setCameraOpen(true)}
              className="w-full py-6 px-5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white shadow-lg shadow-indigo-600/20 flex flex-col items-center justify-center gap-2 transition cursor-pointer"
            >
              <div className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center">
                <Camera className="w-7 h-7" />
              </div>
              <span className="text-base font-extrabold tracking-tight">
                Tap to Scan Box Barcode
              </span>
              <span className="text-xs text-indigo-100">
                {scannedCount > 0
                  ? `${scannedCount} serial${scannedCount === 1 ? '' : 's'} scanned — tap to scan more`
                  : 'Uses your phone camera • Auto-rejects PayGo codes & duplicates'}
              </span>
            </button>

            {/* Scanned Serial Chips */}
            {liveParsed.unique.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-800">
                    Scanned Serials ({liveParsed.unique.length})
                  </span>
                  {liveParsed.duplicates > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold">
                      {liveParsed.duplicates} duplicate{liveParsed.duplicates === 1 ? '' : 's'}{' '}
                      ignored
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                  {liveParsed.unique.map((sn) => (
                    <span
                      key={sn}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-mono text-xs text-slate-800 shadow-xs"
                    >
                      {sn}
                      <button
                        type="button"
                        onClick={() => handleRemoveSerial(sn)}
                        className="text-slate-400 hover:text-red-600 cursor-pointer"
                        aria-label={`Remove ${sn}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Compact Optional Manual Entry */}
            <div className="pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setManualOpen((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-semibold text-slate-500 hover:text-slate-800 py-1 cursor-pointer"
              >
                <span>Or type / paste serial numbers manually (optional)</span>
                {manualOpen ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </button>

              {manualOpen && (
                <div className="mt-2">
                  <textarea
                    rows={4}
                    value={scanInput}
                    onChange={(e) => {
                      setScanInput(e.target.value);
                      setVerifyResult(null);
                    }}
                    placeholder="Type or paste serial numbers (one per line)..."
                    className="w-full font-mono text-xs p-3 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              )}
            </div>

            {/* Optional Notes */}
            <input
              type="text"
              value={verifyNotes}
              onChange={(e) => setVerifyNotes(e.target.value)}
              placeholder="Optional note (e.g. 1 box damaged, 2 units held by DSA)..."
              className="w-full text-xs px-3 py-2.5 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />

            {/* Actions */}
            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                disabled={busy || scannedCount === 0}
                onClick={handleRunVerify}
                className="flex-1 py-3 px-4 text-xs font-bold rounded-xl border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <ScanBarcode className="w-4 h-4" />
                {busy ? 'Checking...' : 'Preview Classification'}
              </button>
              <button
                type="button"
                disabled={busy || (scannedCount === 0 && targetQty > 0)}
                onClick={handleSubmitVerification}
                className="flex-1 py-3 px-4 text-xs font-bold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {busy ? 'Submitting...' : 'Submit Verification'}
              </button>
            </div>
          </div>

          {/* Live 6-Bucket Classification Preview */}
          {verifyResult && (
            <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-3">
              <h2 className="text-xs font-bold text-slate-900">Verification Summary</h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                  <p className="text-[11px] font-semibold text-emerald-700">Matched</p>
                  <p className="text-lg font-extrabold text-emerald-900 tabular-nums">
                    {verifyResult.matched.length}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200">
                  <p className="text-[11px] font-semibold text-blue-700">In Unclaimed</p>
                  <p className="text-lg font-extrabold text-blue-900 tabular-nums">
                    {verifyResult.foundInUnclaimed.length}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
                  <p className="text-[11px] font-semibold text-amber-700">Cross-Branch</p>
                  <p className="text-lg font-extrabold text-amber-900 tabular-nums">
                    {verifyResult.foundInOtherBranch.length}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-purple-50 border border-purple-200">
                  <p className="text-[11px] font-semibold text-purple-700">Unknown</p>
                  <p className="text-lg font-extrabold text-purple-900 tabular-nums">
                    {verifyResult.unknown.length}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200">
                  <p className="text-[11px] font-semibold text-rose-700">Sold in CRM</p>
                  <p className="text-lg font-extrabold text-rose-900 tabular-nums">
                    {verifyResult.soldRecently.length}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-100 border border-slate-200">
                  <p className="text-[11px] font-semibold text-slate-700">Missing from Shelf</p>
                  <p className="text-lg font-extrabold text-slate-900 tabular-nums">
                    {verifyResult.notFound.length}
                  </p>
                </div>
              </div>

              {verifyResult.foundInOtherBranch.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs space-y-1">
                  <p className="font-bold text-amber-900">Found at Another Branch:</p>
                  {verifyResult.foundInOtherBranch.map((c) => (
                    <p key={c.sn} className="font-mono text-[11px] text-amber-800">
                      {c.sn} — recorded at <strong>{c.otherBranch}</strong> ({c.otherHolder})
                    </p>
                  ))}
                </div>
              )}

              {verifyResult.soldRecently.length > 0 && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs space-y-1">
                  <p className="font-bold text-rose-900">Marked Sold in CRM:</p>
                  {verifyResult.soldRecently.map((s) => (
                    <p key={s.sn} className="font-mono text-[11px] text-rose-800">
                      {s.sn} — Order <strong>{s.orderNo}</strong>
                    </p>
                  ))}
                </div>
              )}

              {verifyResult.notFound.length > 0 && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                  <p className="font-bold text-slate-800">
                    Missing from Scan ({verifyResult.notFound.length}):
                  </p>
                  {verifyResult.notFound.map((x) => (
                    <p key={x.sn} className="font-mono text-[11px] text-slate-600">
                      #{x.num} {x.sn} ({x.holder} • {x.role})
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Bluetti Camera Scanner Modal */}
      <BluettiCameraScanner
        isOpen={cameraOpen}
        title={`Scan ${sku}`}
        subtitle={`${branch} • ${scannedCount} / ${targetQty} boxes scanned`}
        existingSerials={liveParsed.unique}
        onClose={() => setCameraOpen(false)}
        onScanSerial={(sn) => {
          setScanInput((prev) => (prev.trim() ? `${prev.trim()}\n${sn}` : sn));
          setVerifyResult(null);
        }}
      />
    </div>
  );
}


export default function VerifySkuPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs text-slate-400">Loading SKU verification...</div>}>
      <VerifySkuPageInner />
    </Suspense>
  );
}
