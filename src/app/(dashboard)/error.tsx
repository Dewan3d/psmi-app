'use client';

// ============================================================
// PSMI System — Dashboard Error Recovery Boundary
// ============================================================

import { useEffect } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Dashboard route error:', error);
  }, [error]);

  return (
    <div className="max-w-xl mx-auto my-12 bg-white border border-amber-200 rounded-2xl p-6 shadow-sm text-center space-y-4">
      <div className="w-12 h-12 rounded-2xl bg-amber-50 flex items-center justify-center mx-auto">
        <AlertTriangle className="w-6 h-6 text-amber-600" />
      </div>
      <div className="space-y-1">
        <h2 className="text-lg font-bold text-slate-900">
          Something interrupted this page
        </h2>
        <p className="text-sm text-slate-600">
          Your data is safe. This usually happens on a brief network or session hiccup.
        </p>
        {error?.message && (
          <p className="text-xs text-slate-400 font-mono pt-1 break-words">
            {error.message}
          </p>
        )}
      </div>
      <div className="flex items-center justify-center gap-3 pt-1">
        <button
          type="button"
          onClick={() => reset()}
          className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-xl transition cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          Try Again
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl transition cursor-pointer"
        >
          Reload Page
        </button>
      </div>
    </div>
  );
}
