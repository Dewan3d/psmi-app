'use client';

// ============================================================
// PSMI System — SHS Branch Personnel & Stock Quantities Page
// ============================================================

import { useState, useEffect, useMemo, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ChevronRight,
  Search,
  Package,
  Building2,
} from 'lucide-react';
import {
  getBranchSummaries,
  getBranchCustodyDetailsAction,
} from '@/actions/shs/integrity-engine';
import type {
  BranchStockSummary,
  BranchCustodyInspectorData,
} from '@/lib/types/shs';

type InspectorTab = 'ALL' | 'SCR' | 'TSE' | 'DSA' | 'SKU_SUMMARY';

function getStatusBadgeClasses(status: 'HEALTHY' | 'LOW_STOCK' | 'CRITICAL'): string {
  if (status === 'HEALTHY') return 'bg-emerald-100 text-emerald-700';
  if (status === 'LOW_STOCK') return 'bg-amber-100 text-amber-700';
  return 'bg-red-100 text-red-700';
}

export default function ShsBranchDetailPage({
  params,
}: {
  params: Promise<{ branch: string }>;
}) {
  const { branch: rawBranchParam } = use(params);
  const branchName = decodeURIComponent(rawBranchParam);
  const router = useRouter();

  const [branchSummary, setBranchSummary] = useState<BranchStockSummary | null>(null);
  const [inspectorData, setInspectorData] = useState<BranchCustodyInspectorData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<InspectorTab>('ALL');

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);

    Promise.all([
      getBranchSummaries(),
      getBranchCustodyDetailsAction(branchName),
    ])
      .then(([summaries, details]) => {
        if (cancelled) return;
        const matchedSummary =
          summaries.find(
            (s) => s.branch.trim().toLowerCase() === branchName.trim().toLowerCase()
          ) || null;
        setBranchSummary(matchedSummary);
        setInspectorData(details);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [branchName]);

  const filteredCustodians = useMemo(() => {
    const custodians = inspectorData?.custodians || [];
    const q = query.trim().toLowerCase();

    return custodians.filter((c) => {
      if (activeFilter !== 'ALL' && activeFilter !== 'SKU_SUMMARY' && c.role !== activeFilter) {
        return false;
      }
      if (!q) return true;
      return c.name.toLowerCase().includes(q) || c.role.toLowerCase().includes(q);
    });
  }, [inspectorData, activeFilter, query]);

  const totalUnits = branchSummary?.total_units ?? inspectorData?.total_units ?? 0;
  const scrHolding = branchSummary?.scr_holding ?? inspectorData?.scr_holding ?? 0;
  const tseHolding = branchSummary?.tse_holding ?? inspectorData?.tse_holding ?? 0;
  const dsaHolding = branchSummary?.dsa_holding ?? inspectorData?.dsa_holding ?? 0;
  const accessoriesCount =
    branchSummary?.accessories_count ?? inspectorData?.accessories_count ?? 0;
  const status = branchSummary?.replenishment_status ?? 'HEALTHY';

  return (
    <div className="space-y-6">
      {/* ── Top Breadcrumb & Back Navigation ──────────────────── */}
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-5 py-3.5 shadow-sm"
      >
        <ol className="flex items-center gap-2 text-sm">
          <li className="text-slate-400 font-medium">SHS</li>
          <li aria-hidden="true">
            <ChevronRight className="w-4 h-4 text-slate-400" />
          </li>
          <li>
            <Link
              href="/shs/records"
              className="text-slate-500 hover:text-slate-900 font-medium transition-colors"
            >
              Branch Stock Records
            </Link>
          </li>
          <li aria-hidden="true">
            <ChevronRight className="w-4 h-4 text-slate-400" />
          </li>
          <li className="font-semibold text-slate-900">
            {branchName} Branch
          </li>
        </ol>

        <Link
          href="/shs/records"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Branch Stock Records
        </Link>
      </nav>

      {/* ── Branch Header & Summary Strip ─────────────────────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="p-2.5 bg-slate-100 rounded-xl border border-slate-200 text-slate-900">
              <Building2 className="w-5 h-5" />
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                {branchName} Branch
              </h1>
              <span
                className={`rounded-full px-3 py-0.5 text-xs font-semibold uppercase ${getStatusBadgeClasses(
                  status
                )}`}
              >
                {status.replace('_', ' ')}
              </span>
            </div>
          </div>

          <div className="text-sm font-semibold text-slate-900 tabular-nums">
            {isLoading ? '—' : `${totalUnits.toLocaleString()} Active SHS Units`}
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <span className="text-xs font-medium text-slate-500 block">
              SCR Storekeepers
            </span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
              {isLoading ? '—' : scrHolding.toLocaleString()}{' '}
              <span className="text-xs font-medium text-slate-500">units</span>
            </span>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <span className="text-xs font-medium text-slate-500 block">
              TSE Supervisors
            </span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
              {isLoading ? '—' : tseHolding.toLocaleString()}{' '}
              <span className="text-xs font-medium text-slate-500">units</span>
            </span>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <span className="text-xs font-medium text-slate-500 block">
              DSA Field Agents
            </span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
              {isLoading ? '—' : dsaHolding.toLocaleString()}{' '}
              <span className="text-xs font-medium text-slate-500">units</span>
            </span>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <span className="text-xs font-medium text-slate-500 block">
              Accessories & Panels
            </span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
              {isLoading ? '—' : accessoriesCount.toLocaleString()}{' '}
              <span className="text-xs font-medium text-slate-500">pcs</span>
            </span>
          </div>
        </div>
      </div>

      {/* ── Personnel Custody Table ───────────────────────────── */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <h2 className="text-lg font-semibold text-slate-900">
            Branch Custodians ({inspectorData?.custodians.length ?? 0})
          </h2>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search staff..."
                aria-label="Search branch staff by name"
                className="w-full sm:w-56 pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200 overflow-x-auto">
              {(
                [
                  {
                    id: 'ALL',
                    label: 'All',
                    count: inspectorData?.custodians.length ?? 0,
                  },
                  {
                    id: 'SCR',
                    label: 'SCR',
                    count:
                      inspectorData?.custodians.filter((c) => c.role === 'SCR').length ?? 0,
                  },
                  {
                    id: 'TSE',
                    label: 'TSE',
                    count:
                      inspectorData?.custodians.filter((c) => c.role === 'TSE').length ?? 0,
                  },
                  {
                    id: 'DSA',
                    label: 'DSA',
                    count:
                      inspectorData?.custodians.filter((c) => c.role === 'DSA').length ?? 0,
                  },
                  {
                    id: 'SKU_SUMMARY',
                    label: 'SKU Summary',
                    count:
                      (inspectorData?.units_by_sku.length ?? 0) +
                      (inspectorData?.accessories_by_sku.length ?? 0),
                  },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setActiveFilter(pill.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition whitespace-nowrap cursor-pointer tabular-nums ${
                    activeFilter === pill.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {pill.label} ({pill.count})
                </button>
              ))}
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : activeFilter === 'SKU_SUMMARY' ? (
          <div className="p-6 grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  SHS Units & Batteries by SKU
                </h3>
                <span className="text-xs font-semibold text-slate-700 tabular-nums">
                  {totalUnits.toLocaleString()} units
                </span>
              </div>
              {inspectorData?.units_by_sku && inspectorData.units_by_sku.length > 0 ? (
                <div className="divide-y divide-slate-200">
                  {inspectorData.units_by_sku.map((item) => (
                    <div
                      key={item.sku}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-sm"
                    >
                      <div>
                        <div className="font-medium text-slate-900">{item.label}</div>
                        <div className="font-mono text-xs text-slate-500 mt-0.5">{item.sku}</div>
                      </div>
                      <span className="font-bold text-slate-900 tabular-nums">
                        {item.quantity.toLocaleString()} units
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="p-5 text-sm text-slate-500">No SHS units held in this branch.</p>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Accessories & Panels by SKU
                </h3>
                <span className="text-xs font-semibold text-slate-700 tabular-nums">
                  {accessoriesCount.toLocaleString()} pcs
                </span>
              </div>
              {inspectorData?.accessories_by_sku &&
              inspectorData.accessories_by_sku.length > 0 ? (
                <div className="divide-y divide-slate-200">
                  {inspectorData.accessories_by_sku.map((item) => (
                    <div
                      key={item.sku}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-sm"
                    >
                      <div>
                        <div className="font-medium text-slate-900">{item.label}</div>
                        <div className="font-mono text-xs text-slate-500 mt-0.5">{item.sku}</div>
                      </div>
                      <span className="font-bold text-slate-900 tabular-nums">
                        {item.quantity.toLocaleString()} pcs
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="p-5 text-sm text-slate-500">
                  No accessories or solar panels held in this branch.
                </p>
              )}
            </div>
          </div>
        ) : filteredCustodians.length === 0 ? (
          <div className="p-12 text-center">
            <Package className="w-10 h-10 text-slate-400 mx-auto mb-2.5" />
            <p className="text-sm font-medium text-slate-700">
              No personnel match your filter.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-slate-50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b border-slate-200">
                <tr>
                  <th className="p-4">Role</th>
                  <th className="p-4">Staff Name</th>
                  <th className="p-4">SHS Units (Batteries)</th>
                  <th className="p-4">Accessories</th>
                  <th className="p-4 text-right">Records</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm text-slate-700">
                {filteredCustodians.map((custodian) => {
                  const staffHref = `/shs/${encodeURIComponent(branchName)}/${encodeURIComponent(
                    custodian.name
                  )}`;
                  const roleBadgeClasses =
                    custodian.role === 'SCR'
                      ? 'bg-emerald-100 text-emerald-800'
                      : custodian.role === 'TSE'
                      ? 'bg-blue-100 text-blue-800'
                      : 'bg-slate-200 text-slate-800';

                  return (
                    <tr
                      key={custodian.name}
                      onClick={() => router.push(staffHref)}
                      className="hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <td className="p-4 whitespace-nowrap">
                        <span
                          className={`rounded-md px-2.5 py-1 text-xs font-bold uppercase tracking-wide ${roleBadgeClasses}`}
                        >
                          {custodian.role}
                        </span>
                      </td>
                      <td className="p-4 font-semibold text-slate-900">
                        {custodian.name}
                      </td>
                      <td className="p-4 tabular-nums">
                        <span className="inline-flex items-center rounded-full bg-slate-900 text-white px-3 py-1 text-xs font-semibold">
                          {custodian.units.toLocaleString()}{' '}
                          {custodian.units === 1 ? 'unit' : 'units'}
                        </span>
                      </td>
                      <td className="p-4 tabular-nums">
                        {custodian.accessories_count > 0 ? (
                          <span className="inline-flex items-center rounded-full bg-slate-100 text-slate-800 px-3 py-1 text-xs font-semibold">
                            {custodian.accessories_count.toLocaleString()} pcs
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">0 pcs</span>
                        )}
                      </td>
                      <td className="p-4 text-right whitespace-nowrap">
                        <Link
                          href={staffHref}
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-900 hover:text-white rounded-lg transition"
                        >
                          <span>View Records</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

