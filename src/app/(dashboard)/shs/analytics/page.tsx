'use client';

// ============================================================
// PSMI System — SHS Dedicated Analytics (/shs/analytics)
// ============================================================

import { useState, useEffect } from 'react';
import {
  TrendingUp,
  RefreshCw,
  ChevronRight,
  BarChart3,
  Layers,
  Users,
  Boxes,
  ArrowRight,
} from 'lucide-react';
import { getShsAnalyticsDataAction } from '@/actions/shs/integrity-engine';
import type { ShsAnalyticsData } from '@/lib/types/shs';

export default function ShsAnalyticsPage() {
  const [selectedBranch, setSelectedBranch] = useState<string>('ALL');
  const [data, setData] = useState<ShsAnalyticsData | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const loadAnalytics = async (branchArg = selectedBranch) => {
    setIsLoading(true);
    try {
      const res = await getShsAnalyticsDataAction(branchArg);
      setData(res);
    } catch (err) {
      console.error('Failed to load SHS analytics data:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAnalytics('ALL');
  }, []);

  const handleBranchSelect = (branch: string) => {
    setSelectedBranch(branch);
    loadAnalytics(branch);
  };

  const maxCustodyTotal = Math.max(
    1,
    ...(data?.custodySplitChart.map((c) => c.total) || [1])
  );
  const maxVelocity = Math.max(
    1,
    ...(data?.velocityTrendChart.flatMap((v) => [
      v.hqInboundUnits,
      v.dispatchedToDsaUnits,
      v.verifiedSalesCount,
    ]) || [1])
  );
  const maxSkuVol = Math.max(
    1,
    ...(data?.skuDistributionChart.map((s) => s.totalVolume) || [1])
  );
  const maxFunnelUnits = Math.max(
    1,
    ...(data?.custodyFunnel.map((f) => f.units) || [1])
  );

  return (
    <div className="space-y-6">
      {/* ── Page Header & Branch Selector ─────────────────────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="p-2.5 bg-slate-100 rounded-xl border border-slate-200 text-slate-900">
            <BarChart3 className="w-5 h-5" />
          </span>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              SHS Stock & Conversion Analytics
            </h1>
            <span className="rounded-full bg-slate-100 px-3 py-0.5 text-xs font-semibold text-slate-700">
              {selectedBranch === 'ALL'
                ? 'All Branches (Network-Wide)'
                : `${selectedBranch} Branch`}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <label
            htmlFor="analytics-branch-select"
            className="text-xs font-semibold text-slate-600 whitespace-nowrap"
          >
            Scope:
          </label>
          <select
            id="analytics-branch-select"
            value={selectedBranch}
            onChange={(e) => handleBranchSelect(e.target.value)}
            className="px-3.5 py-2 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
          >
            <option value="ALL">All Branches ({data?.branches.length ?? 0})</option>
            {(data?.branches || []).map((b) => (
              <option key={b} value={b}>
                {b} Branch
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => loadAnalytics(selectedBranch)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* ── 4 Key Analytical KPIs ─────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-medium text-slate-500 block">
            Active Branch Stock
          </span>
          <span className="text-3xl font-bold text-slate-900 tabular-nums mt-1.5 block">
            {isLoading ? '—' : (data?.kpis.totalBranchStock ?? 0).toLocaleString()}{' '}
            <span className="text-xs font-medium text-slate-500">SHS units</span>
          </span>
          <span className="text-xs text-slate-500 mt-1 block tabular-nums">
            SCR: {data?.kpis.scrStock ?? 0} • TSE: {data?.kpis.tseStock ?? 0} • DSA:{' '}
            {data?.kpis.dsaStock ?? 0}
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-medium text-slate-500 block">
            Accessories & Solar Panels
          </span>
          <span className="text-3xl font-bold text-slate-900 tabular-nums mt-1.5 block">
            {isLoading ? '—' : (data?.kpis.accessoriesStock ?? 0).toLocaleString()}{' '}
            <span className="text-xs font-medium text-slate-500">pcs</span>
          </span>
          <span className="text-xs text-slate-500 mt-1 block">
            Active unsold accessories in custody
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-medium text-slate-500 block">
            Verified Customer Sales
          </span>
          <span className="text-3xl font-bold text-slate-900 tabular-nums mt-1.5 block">
            {isLoading ? '—' : (data?.kpis.totalVerifiedSales ?? 0).toLocaleString()}{' '}
            <span className="text-xs font-medium text-slate-500">paid orders</span>
          </span>
          <span className="text-xs text-slate-500 mt-1 block tabular-nums">
            {data?.kpis.salesLast30d ?? 0} sold in last 30 days
          </span>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
          <span className="text-xs font-medium text-slate-500 block">
            Field Stock Conversion Rate
          </span>
          <span className="text-3xl font-bold text-slate-900 tabular-nums mt-1.5 block">
            {isLoading ? '—' : `${data?.kpis.fieldConversionRate ?? 0}%`}
          </span>
          <span className="text-xs text-slate-500 mt-1 block">
            Sales vs. unsold DSA field custody
          </span>
        </div>
      </div>

      {/* ── DIAGRAM 5: Custody Flow Pipeline (Funnel) ─────────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-slate-800" />
            <h2 className="text-base font-semibold text-slate-900">
              1. Custody Flow Pipeline (HQ → SCR → TSE → DSA → Customer Sale)
            </h2>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          {(data?.custodyFunnel || []).map((step, idx) => {
            const pct = Math.max(8, Math.round((step.units / maxFunnelUnits) * 100));
            return (
              <div
                key={step.stage}
                className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col justify-between relative"
              >
                <div>
                  <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                    <span>{step.stage}</span>
                    {idx < 4 && (
                      <ArrowRight className="w-3.5 h-3.5 text-slate-400 hidden md:block" />
                    )}
                  </div>
                  <div className="text-2xl font-bold text-slate-900 tabular-nums mt-2">
                    {step.units.toLocaleString()}{' '}
                    <span className="text-xs font-normal text-slate-500">SHS</span>
                  </div>
                  <div className="text-xs text-slate-500 tabular-nums mt-0.5">
                    + {step.accessories.toLocaleString()} accessories
                  </div>
                </div>

                <div className="mt-4 space-y-1.5">
                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        idx === 0
                          ? 'bg-slate-900'
                          : idx === 1
                          ? 'bg-emerald-600'
                          : idx === 2
                          ? 'bg-blue-600'
                          : idx === 3
                          ? 'bg-amber-500'
                          : 'bg-indigo-600'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-slate-500 leading-tight">
                    {step.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── DIAGRAM 1 & DIAGRAM 2 (2-Column Grid) ─────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Diagram 1: Custody Split Stacked Bar Chart */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              2. {selectedBranch === 'ALL' ? 'Branch Custody Split' : 'Personnel Custody Split'} (SCR vs. TSE vs. DSA)
            </h2>
            <div className="flex items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" /> SCR
              </span>
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" /> TSE
              </span>
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" /> DSA
              </span>
            </div>
          </div>

          <div className="space-y-3">
            {(data?.custodySplitChart || []).map((row) => {
              const scrPct = (row.scr / maxCustodyTotal) * 100;
              const tsePct = (row.tse / maxCustodyTotal) * 100;
              const dsaPct = (row.dsa / maxCustodyTotal) * 100;
              return (
                <div key={row.name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900 truncate max-w-[180px]">
                      {row.name}
                    </span>
                    <span className="text-slate-600 tabular-nums font-mono">
                      <strong>{row.total}</strong> SHS (SCR: {row.scr} | TSE: {row.tse} | DSA:{' '}
                      {row.dsa}) • {row.accessories} acc
                    </span>
                  </div>
                  <div className="w-full h-3.5 bg-slate-100 rounded-md overflow-hidden flex border border-slate-200/70">
                    {row.scr > 0 && (
                      <div
                        className="bg-emerald-600 h-full"
                        style={{ width: `${Math.max(2, scrPct)}%` }}
                        title={`SCR Storekeeper: ${row.scr} units`}
                      />
                    )}
                    {row.tse > 0 && (
                      <div
                        className="bg-blue-600 h-full"
                        style={{ width: `${Math.max(2, tsePct)}%` }}
                        title={`TSE Supervisors: ${row.tse} units`}
                      />
                    )}
                    {row.dsa > 0 && (
                      <div
                        className="bg-amber-500 h-full"
                        style={{ width: `${Math.max(2, dsaPct)}%` }}
                        title={`DSA Field Agents: ${row.dsa} units`}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Diagram 2: Weekly Inbound vs Dispatch vs Sales Trend */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-slate-800" />
              <h2 className="text-base font-semibold text-slate-900">
                3. Weekly HQ Inbound vs. DSA Dispatch vs. Sales
              </h2>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" /> HQ In
              </span>
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-indigo-600" /> To DSA
              </span>
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-rose-600" /> Sold
              </span>
            </div>
          </div>

          {(data?.velocityTrendChart || []).length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No weekly movement trend data available for this selection.
            </div>
          ) : (
            <div className="space-y-3">
              {(data?.velocityTrendChart || []).map((wk) => {
                const inPct = Math.round((wk.hqInboundUnits / maxVelocity) * 100);
                const dsaPct = Math.round((wk.dispatchedToDsaUnits / maxVelocity) * 100);
                const salePct = Math.round((wk.verifiedSalesCount / maxVelocity) * 100);

                return (
                  <div
                    key={wk.period}
                    className="bg-slate-50 border border-slate-200/80 rounded-lg p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono font-bold text-slate-900">
                        Week of {wk.label}
                      </span>
                      <span className="font-mono text-slate-600 tabular-nums">
                        +{wk.hqInboundUnits} HQ • →{wk.dispatchedToDsaUnits} DSA •{' '}
                        <strong className="text-rose-700">
                          {wk.verifiedSalesCount} Sold
                        </strong>
                      </span>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-semibold text-slate-500 w-12">
                          HQ In
                        </span>
                        <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="bg-emerald-600 h-full rounded-full"
                            style={{ width: `${inPct}%` }}
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-semibold text-slate-500 w-12">
                          To DSA
                        </span>
                        <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="bg-indigo-600 h-full rounded-full"
                            style={{ width: `${dsaPct}%` }}
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-semibold text-slate-500 w-12">
                          Sold
                        </span>
                        <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="bg-rose-600 h-full rounded-full"
                            style={{ width: `${salePct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* ── DIAGRAM 3 & DIAGRAM 4 (2-Column Grid) ─────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Diagram 3: SKU & Accessory Movement Distribution */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Boxes className="w-4 h-4 text-slate-800" />
              <h2 className="text-base font-semibold text-slate-900">
                4. SKU & Accessory Distribution (Held vs. Sold)
              </h2>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" /> SCR
              </span>
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" /> Field
              </span>
              <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-slate-800" /> Sold
              </span>
            </div>
          </div>

          <div className="space-y-3">
            {(data?.skuDistributionChart || []).map((item) => {
              const scrPct = (item.scrHeld / maxSkuVol) * 100;
              const fieldPct = (item.fieldHeld / maxSkuVol) * 100;
              const soldPct = (item.soldCount / maxSkuVol) * 100;

              return (
                <div key={item.sku} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0 flex items-center gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold shrink-0 ${
                          item.category === 'SHS'
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {item.category}
                      </span>
                      <span className="font-semibold text-slate-900 truncate">
                        {item.label}
                      </span>
                    </div>
                    <span className="font-mono text-slate-600 tabular-nums shrink-0">
                      SCR: {item.scrHeld} | Field: {item.fieldHeld} | Sold: {item.soldCount}
                    </span>
                  </div>

                  <div className="w-full h-3 bg-slate-100 rounded-md overflow-hidden flex border border-slate-200/70">
                    {item.scrHeld > 0 && (
                      <div
                        className="bg-emerald-600 h-full"
                        style={{ width: `${Math.max(2, scrPct)}%` }}
                      />
                    )}
                    {item.fieldHeld > 0 && (
                      <div
                        className="bg-blue-600 h-full"
                        style={{ width: `${Math.max(2, fieldPct)}%` }}
                      />
                    )}
                    {item.soldCount > 0 && (
                      <div
                        className="bg-slate-800 h-full"
                        style={{ width: `${Math.max(2, soldPct)}%` }}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Diagram 4: DSA Field Conversion & Stock-to-Sales Ratio */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-4">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-800" />
            <h2 className="text-base font-semibold text-slate-900">
              5. Field Conversion & Stock-to-Sales Ratio
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-slate-500 font-semibold uppercase tracking-wider border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3">
                    {selectedBranch === 'ALL' ? 'Branch' : 'Custodian'}
                  </th>
                  <th className="py-2.5 px-3 text-right">Unsold SHS</th>
                  <th className="py-2.5 px-3 text-right">Accessories</th>
                  <th className="py-2.5 px-3 text-right">Verified Sales</th>
                  <th className="py-2.5 px-3 text-right">Conversion</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-slate-700">
                {(data?.dsaConversionChart || []).map((row) => (
                  <tr key={row.name} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{row.name}</div>
                      {row.role !== 'BRANCH' && (
                        <div className="text-[10px] font-bold text-slate-500">
                          {row.role}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-amber-700 tabular-nums">
                      {row.unsoldUnits.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-600 tabular-nums">
                      {row.accessoriesHeld.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-emerald-700 tabular-nums">
                      {row.verifiedSales.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      <div className="inline-flex items-center gap-2">
                        <div className="w-14 h-2 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              row.conversionRate >= 50
                                ? 'bg-emerald-600'
                                : row.conversionRate >= 20
                                ? 'bg-amber-500'
                                : 'bg-red-500'
                            }`}
                            style={{ width: `${row.conversionRate}%` }}
                          />
                        </div>
                        <span className="font-mono font-bold text-slate-900 w-9 text-right">
                          {row.conversionRate}%
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

