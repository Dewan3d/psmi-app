// ============================================================
// PSMI System — Instant Navigation Loading Skeleton
// ============================================================

export default function DashboardLoading() {
  return (
    <div className="space-y-6 animate-pulse">
      {/* Header shimmer */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-2">
          <div className="h-7 w-48 bg-slate-200/80 rounded-xl" />
          <div className="h-4 w-72 bg-slate-200/60 rounded-lg" />
        </div>
        <div className="flex items-center gap-2">
          <div className="h-9 w-28 bg-slate-200/70 rounded-xl" />
          <div className="h-9 w-32 bg-slate-200/70 rounded-xl" />
        </div>
      </div>

      {/* KPI cards shimmer */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="bg-white rounded-2xl p-5 border border-slate-100 shadow-sm space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="h-10 w-10 bg-slate-100 rounded-xl" />
              <div className="h-5 w-16 bg-slate-100 rounded-full" />
            </div>
            <div className="h-3.5 w-24 bg-slate-100 rounded" />
            <div className="h-8 w-20 bg-slate-200/80 rounded-lg" />
            <div className="h-3 w-32 bg-slate-100 rounded" />
          </div>
        ))}
      </div>

      {/* Main table / panel shimmer */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="h-5 w-44 bg-slate-200/80 rounded-lg" />
          <div className="h-8 w-56 bg-slate-100 rounded-xl" />
        </div>
        <div className="p-5 space-y-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-11 bg-slate-100/80 rounded-xl" />
          ))}
        </div>
      </div>
    </div>
  );
}
