'use client';

// ============================================================
// PSMI System — Reusable Mobile Bluetti Camera Barcode Scanner
// ============================================================
// Ported from scan_web_app (ScannerPage + ScannerOverlay):
// - Wide 1D horizontal cutout tuned for 17-char Bluetti SNs
// - Rear camera auto-selection + 1080p HD + continuous autofocus
// - Native BarcodeDetector API when supported (Android Chrome)
// - Rejects accidental PayGo barcodes in serial-only mode
// - Auto-detects non-serialized accessory SKUs and prompts for
//   quantity right inside the scanner overlay
// - 800Hz Web Audio beep + flash + 1.4s duplicate debounce
// ============================================================

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { Camera, X, Maximize2, Square, AlertTriangle, CheckCircle2, Package } from 'lucide-react';
import { isPaygoBarcode } from '@/lib/shs/barcode-classifier';

export interface NonSerializedProductOption {
  sku: string;
  model_name: string;
}

interface BluettiCameraScannerProps {
  isOpen: boolean;
  onClose: () => void;
  onScanSerial: (serial: string) => void;
  existingSerials?: string[];
  title?: string;
  subtitle?: string;
  nonSerializedProducts?: NonSerializedProductOption[];
  onScanNonSerializedSku?: (product: NonSerializedProductOption, qty: number) => void;
}

function playBeep(freq = 800, durationMs = 150) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
  } catch {
    // Audio feedback optional if blocked by browser
  }
}

export function BluettiCameraScanner({
  isOpen,
  onClose,
  onScanSerial,
  existingSerials = [],
  title = 'Scan Bluetti Serial Barcode',
  subtitle,
  nonSerializedProducts = [],
  onScanNonSerializedSku,
}: BluettiCameraScannerProps) {
  const readerIdRef = useRef(`bluetti-reader-${Math.random().toString(36).slice(2, 8)}`);
  const lastScannedRef = useRef('');
  const cooldownRef = useRef(false);
  const existingSetRef = useRef<Set<string>>(new Set());
  const qtyPromptOpenRef = useRef(false);

  const [isWide, setIsWide] = useState(true);
  const [isStarting, setIsStarting] = useState(true);
  const [showFlash, setShowFlash] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{
    type: 'success' | 'warn' | 'error';
    text: string;
  } | null>(null);
  const [sessionCount, setSessionCount] = useState(0);

  // Non-serialized SKU quantity prompt state
  const [pendingAccessory, setPendingAccessory] = useState<NonSerializedProductOption | null>(null);
  const [accessoryQty, setAccessoryQty] = useState('1');

  const nonSerializedMap = useMemo(() => {
    const map = new Map<string, NonSerializedProductOption>();
    for (const p of nonSerializedProducts) {
      map.set(p.sku.trim().toUpperCase(), p);
    }
    return map;
  }, [nonSerializedProducts]);

  useEffect(() => {
    existingSetRef.current = new Set(existingSerials.map((s) => s.trim().toUpperCase()));
  }, [existingSerials]);

  useEffect(() => {
    qtyPromptOpenRef.current = Boolean(pendingAccessory);
  }, [pendingAccessory]);

  const handleConfirmAccessoryQty = () => {
    if (!pendingAccessory || !onScanNonSerializedSku) return;
    const qty = Math.max(1, parseInt(accessoryQty, 10) || 1);
    onScanNonSerializedSku(pendingAccessory, qty);
    setSessionCount((c) => c + 1);
    setStatusMsg({
      type: 'success',
      text: `Added ${qty} × ${pendingAccessory.sku}`,
    });
    setPendingAccessory(null);
    setAccessoryQty('1');
    setTimeout(() => {
      cooldownRef.current = false;
      lastScannedRef.current = '';
    }, 800);
  };

  const handleCancelAccessoryQty = () => {
    setPendingAccessory(null);
    setAccessoryQty('1');
    setTimeout(() => {
      cooldownRef.current = false;
      lastScannedRef.current = '';
    }, 800);
  };

  const handleDecode = useCallback(
    (decodedText: string) => {
      const clean = decodedText.trim().toUpperCase();
      if (!clean) return;
      if (qtyPromptOpenRef.current || cooldownRef.current || clean === lastScannedRef.current) {
        return;
      }

      // 1. Check if this barcode matches a registered NON-SERIALIZED SKU
      const matchedNonSerialized = nonSerializedMap.get(clean);
      if (matchedNonSerialized && onScanNonSerializedSku) {
        cooldownRef.current = true;
        lastScannedRef.current = clean;
        playBeep(960, 140);
        setShowFlash(true);
        setTimeout(() => setShowFlash(false), 350);
        setAccessoryQty('1');
        setPendingAccessory(matchedNonSerialized);
        return;
      }

      // 2. Reject PayGo barcodes (7-11 numeric digits)
      if (isPaygoBarcode(clean)) {
        lastScannedRef.current = clean;
        playBeep(320, 120);
        setStatusMsg({
          type: 'warn',
          text: `Ignored PayGo (${clean}) — aim at the Serial Number or Accessory SKU`,
        });
        setTimeout(() => {
          if (lastScannedRef.current === clean) lastScannedRef.current = '';
        }, 900);
        return;
      }

      // 3. Duplicate check against current serialized batch
      if (existingSetRef.current.has(clean)) {
        lastScannedRef.current = clean;
        playBeep(440, 100);
        setStatusMsg({
          type: 'warn',
          text: `Duplicate ignored: ${clean} is already in this batch.`,
        });
        setTimeout(() => {
          if (lastScannedRef.current === clean) lastScannedRef.current = '';
        }, 1200);
        return;
      }

      cooldownRef.current = true;
      lastScannedRef.current = clean;
      existingSetRef.current.add(clean);

      playBeep(820, 140);
      setShowFlash(true);
      setTimeout(() => setShowFlash(false), 350);

      setSessionCount((c) => c + 1);
      setStatusMsg({ type: 'success', text: `Captured: ${clean}` });
      onScanSerial(clean);

      setTimeout(() => {
        cooldownRef.current = false;
        lastScannedRef.current = '';
      }, 1400);
    },
    [onScanSerial, nonSerializedMap, onScanNonSerializedSku]
  );

  useEffect(() => {
    if (!isOpen) return;

    let scanner: any = null;
    let cancelled = false;
    setIsStarting(true);
    setStatusMsg(null);
    setPendingAccessory(null);

    async function start() {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        if (cancelled) return;
        scanner = new Html5Qrcode(readerIdRef.current);
        let cameraSelector: string | { facingMode: string } = { facingMode: 'environment' };

        try {
          const devices = await Html5Qrcode.getCameras();
          if (devices && devices.length > 0) {
            const rear = devices.find((d) => {
              const l = d.label.toLowerCase();
              return (
                l.includes('back') ||
                l.includes('environment') ||
                l.includes('rear') ||
                l.includes('out')
              );
            });
            cameraSelector = rear ? rear.id : devices[0].id;
          }
        } catch {
          // fallback to facingMode environment
        }

        if (cancelled) return;

        const qrbox = isWide
          ? (vw: number, vh: number) => ({
              width: Math.max(Math.min(Math.floor(vw * 0.92), 460), 240),
              height: Math.max(Math.min(Math.floor(vh * 0.32), 150), 90),
            })
          : (vw: number, vh: number) => {
              const s = Math.floor(Math.min(vw, vh) * 0.7);
              return { width: s, height: s };
            };

        await scanner.start(
          cameraSelector,
          {
            fps: 20,
            qrbox,
            videoConstraints: {
              width: { min: 1280, ideal: 1920, max: 2560 },
              height: { min: 720, ideal: 1080, max: 1440 },
              facingMode: 'environment',
              advanced: [{ focusMode: 'continuous' } as any],
            },
            formatsToSupport: [
              Html5QrcodeSupportedFormats.CODE_128,
              Html5QrcodeSupportedFormats.CODE_39,
              Html5QrcodeSupportedFormats.CODE_93,
              Html5QrcodeSupportedFormats.QR_CODE,
              Html5QrcodeSupportedFormats.DATA_MATRIX,
              Html5QrcodeSupportedFormats.UPC_A,
              Html5QrcodeSupportedFormats.EAN_13,
            ],
            useBarCodeDetectorIfSupported: true,
          } as any,
          handleDecode,
          () => {}
        );
        if (!cancelled) setIsStarting(false);
      } catch (err: any) {
        if (!cancelled) {
          setIsStarting(false);
          setStatusMsg({
            type: 'error',
            text: err?.message || 'Unable to access camera. Please allow camera permission.',
          });
        }
      }
    }

    start();

    return () => {
      cancelled = true;
      if (scanner && scanner.isScanning) {
        scanner.stop().catch(() => {});
      }
    };
  }, [isOpen, isWide, handleDecode]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col">
      {/* Top Controls */}
      <div className="px-4 py-3 bg-slate-950/90 border-b border-slate-800 flex items-center justify-between gap-2 text-white">
        <div className="flex items-center gap-2 min-w-0">
          <Camera className="w-4 h-4 text-emerald-400 shrink-0" />
          <div className="truncate">
            <p className="text-xs font-bold truncate">{title}</p>
            <p className="text-[11px] text-slate-400 truncate">
              {subtitle || `${sessionCount} scanned this session • PayGo codes auto-ignored`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsWide((w) => !w)}
            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            title="Switch viewfinder shape"
          >
            {isWide ? <Maximize2 className="w-3.5 h-3.5" /> : <Square className="w-3.5 h-3.5" />}
            {isWide ? 'Wide 1D' : 'Square'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            Done
          </button>
        </div>
      </div>

      {/* Camera Viewport + Flash */}
      <div className="relative flex-1 flex items-center justify-center overflow-hidden bg-black">
        <div id={readerIdRef.current} className="w-full max-w-2xl" />

        {showFlash && (
          <div className="pointer-events-none absolute inset-0 bg-emerald-400/25 transition-opacity" />
        )}

        {isStarting && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 text-white text-xs font-medium">
            Starting rear HD camera...
          </div>
        )}

        {/* Non-Serialized SKU Quantity Prompt Overlay */}
        {pendingAccessory && (
          <div className="absolute inset-0 z-20 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-5">
            <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl space-y-4">
              <div className="flex items-start gap-3">
                <div className="p-2.5 rounded-xl bg-indigo-50 text-indigo-700 shrink-0">
                  <Package className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                    Non-Serialized Accessory Detected
                  </p>
                  <p className="font-mono text-sm font-extrabold text-slate-900 break-all">
                    {pendingAccessory.sku}
                  </p>
                  <p className="text-xs text-slate-500">{pendingAccessory.model_name}</p>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  How many units?
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setAccessoryQty((q) => String(Math.max(1, (parseInt(q, 10) || 1) - 1)))
                    }
                    className="w-11 h-11 rounded-xl border border-slate-300 text-lg font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={1}
                    inputMode="numeric"
                    autoFocus
                    value={accessoryQty}
                    onChange={(e) => setAccessoryQty(e.target.value)}
                    className="flex-1 h-11 text-center text-lg font-extrabold rounded-xl border border-slate-300 text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setAccessoryQty((q) => String((parseInt(q, 10) || 0) + 1))}
                    className="w-11 h-11 rounded-xl border border-slate-300 text-lg font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCancelAccessoryQty}
                  className="flex-1 py-2.5 text-xs font-semibold rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmAccessoryQty}
                  className="flex-1 py-2.5 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
                >
                  Add {Math.max(1, parseInt(accessoryQty, 10) || 1)} Unit(s)
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Live Status Bar */}
      <div className="px-4 py-3 bg-slate-950/95 border-t border-slate-800 text-xs">
        {statusMsg ? (
          <div
            className={`flex items-center gap-2 font-medium ${
              statusMsg.type === 'success'
                ? 'text-emerald-400'
                : statusMsg.type === 'warn'
                  ? 'text-amber-400'
                  : 'text-red-400'
            }`}
          >
            {statusMsg.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{statusMsg.text}</span>
          </div>
        ) : (
          <p className="text-slate-400 text-center">
            Point camera at a device Serial Number or an accessory SKU barcode
          </p>
        )}
      </div>
    </div>
  );
}
