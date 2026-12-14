'use client';

// ============================================================
// PSMI System — Non-Destructive Load Error & Retry Banner
// ============================================================
// Shown whenever a Server Component or data fetch encounters a
// transient error, preventing pages from misreporting failures
// as empty inventory ("No products" / 0 stock).
// ============================================================

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export function LoadErrorBanner({
  message,
  title = 'Unable to load latest data',
  autoRetryOnce = true,
  onRetry,
}: {
  message: string;
  title?: string;
  autoRetryOnce?: boolean;
  onRetry?: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [didAutoRetry, setDidAutoRetry] = useState(false);
  const autoRetriedRef = useRef(false);

  const handleRetry = () => {
    if (onRetry) {
      onRetry();
      return;
    }
    startTransition(() => {
      router.refresh();
    });
  };

  // Automatically attempt one soft refresh on transient errors (e.g. session refresh race)
  useEffect(() => {
    if (!autoRetryOnce || autoRetriedRef.current) return;
    autoRetriedRef.current = true;
    const timer = setTimeout(() => {
      setDidAutoRetry(true);
      if (onRetry) {
        onRetry();
      } else {
        startTransition(() => {
          router.refresh();
        });
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [autoRetryOnce, onRetry, router]);

  return (
    <div
      role="alert"
      className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-900 shadow-sm"
    >
      <div className="flex items-start gap-3">
        <div className="p-2 bg-amber-100 rounded-xl shrink-0">
          <AlertTriangle className="w-5 h-5 text-amber-700" />
        </div>
        <div>
          <p className="font-semibold text-amber-950">{title}</p>
          <p className="text-xs text-amber-800 mt-0.5">
            {isPending && !didAutoRetry
              ? 'Reconnecting to server...'
              : `${message} Your stock data is safe — click Retry to reload.`}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={handleRetry}
        disabled={isPending}
        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 text-xs font-semibold rounded-xl transition cursor-pointer disabled:opacity-50 shrink-0"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${isPending ? 'animate-spin' : ''}`} />
        {isPending ? 'Retrying...' : 'Retry'}
      </button>
    </div>
  );
}
