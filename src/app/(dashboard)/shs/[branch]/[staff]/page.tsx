'use client';

// ============================================================
// PSMI System — SHS Staff Transaction & Custody History Page
// ============================================================

import { useState, useEffect, useMemo, use } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ChevronRight,
  Search,
  Package,
  Users,
} from 'lucide-react';
import { getStaffCustodyHistoryAction } from '@/actions/shs/integrity-engine';
import type { StaffCustodyHistoryData } from '@/lib/types/shs';

type StaffHistoryTab = 'ALL_TXNS' | 'INBOUND' | 'OUTBOUND' | 'ACTIVE_HOLDINGS' | 'SALES';

function formatDate(dateValue?: string | null): string {
  if (!dateValue) return '—';
  const parsed = new Date(dateValue);
  if (Number.isNaN(parsed.getTime())) return String(dateValue);
  return parsed.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export default function ShsStaffHistoryPage({
  params,
}: {
  params: Promise<{ branch: string; staff: string }>;
}) {
  const { branch: rawBranchParam, staff: rawStaffParam } = use(params);
  const branchName = decodeURIComponent(rawBranchParam);
  const staffName = decodeURIComponent(rawStaffParam);

  const [historyData, setHistoryData] = useState<StaffCustodyHistoryData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<StaffHistoryTab>('ALL_TXNS');
  const [query, setQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);

    getStaffCustodyHistoryAction(branchName, staffName)
      .then((res) => {
        if (!cancelled) setHistoryData(res);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [branchName, staffName]);

  const filteredTransactions = useMemo(() => {
    const txns = historyData?.transactions || [];
    const q = query.trim().toLowerCase();

    return txns.filter((t) => {
      if (activeTab === 'INBOUND' && t.direction !== 'INBOUND') return false;
      if (activeTab === 'OUTBOUND' && t.direction !== 'OUTBOUND') return false;
      if (!q) return true;
      if (
        t.allot_no.toLowerCase().includes(q) ||
        t.counterparty.toLowerCase().includes(q) ||
        t.sender.toLowerCase().includes(q) ||
        t.receiver.toLowerCase().includes(q)
      ) {
        return true;
      }
      const matchesDev = t.devices.some(
        (d) =>
          d.sn.toLowerCase().includes(q) ||
          (d.paygo_no && d.paygo_no.toLowerCase().includes(q)) ||
          d.sku.toLowerCase().includes(q) ||
          d.label.toLowerCase().includes(q)
      );
      if (matchesDev) return true;
      return t.accessories.some(
        (a) => a.sku.toLowerCase().includes(q) || a.label.toLowerCase().includes(q)
      );
    });
  }, [historyData, activeTab, query]);

  const branchHref = `/shs/${encodeURIComponent(branchName)}`;

  return (
    <div className="space-y-6">
      {/* ── Top Breadcrumb & Back Navigation ──────────────────── */}
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-5 py-3.5 shadow-sm"
      >
        <ol className="flex flex-wrap items-center gap-2 text-sm">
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
          <li>
            <Link
              href={branchHref}
              className="text-slate-500 hover:text-slate-900 font-medium transition-colors"
            >
              {branchName} Branch
            </Link>
          </li>
          <li aria-hidden="true">
            <ChevronRight className="w-4 h-4 text-slate-400" />
          </li>
          <li className="font-semibold text-slate-900">{staffName}</li>
        </ol>

        <Link
          href={branchHref}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to {branchName} Branch
        </Link>
      </nav>

      {/* ── Staff Header & Summary KPI Cards ──────────────────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="p-2.5 bg-slate-100 rounded-xl border border-slate-200 text-slate-900">
              <Users className="w-5 h-5" />
            </span>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                {staffName}
              </h1>
              {historyData?.role && (
                <span
                  className={`rounded-md px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide ${
                    historyData.role === 'SCR'
                      ? 'bg-emerald-100 text-emerald-800'
                      : historyData.role === 'TSE'
                      ? 'bg-blue-100 text-blue-800'
                      : 'bg-slate-200 text-slate-800'
                  }`}
                >
                  {historyData.role}
                </span>
              )}
              <span className="rounded-full bg-slate-100 px-3 py-0.5 text-xs font-medium text-slate-700">
                {branchName} Branch
              </span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <span className="text-xs font-medium text-slate-500 block">
              Active SHS Units Held
            </span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
              {isLoading ? '—' : (historyData?.net_units ?? 0).toLocaleString()}{' '}
              <span className="text-xs font-medium text-slate-500">units</span>
            </span>
            <span className="text-xs text-slate-500 mt-1 block tabular-nums">
              {historyData?.total_inbound_units ?? 0} in •{' '}
              {historyData?.total_outbound_units ?? 0} out
              {(historyData?.deducted_sales_count ?? 0) > 0
                ? ` • ${historyData?.deducted_sales_count} sold`
                : ''}
            </span>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <span className="text-xs font-medium text-slate-500 block">
              Accessories Held
            </span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
              {isLoading
                ? '—'
                : (historyData?.net_accessories_count ?? 0).toLocaleString()}{' '}
              <span className="text-xs font-medium text-slate-500">pcs</span>
            </span>
            <span className="text-xs text-slate-500 mt-1 block tabular-nums">
              {historyData?.total_inbound_accessories ?? 0} in •{' '}
              {historyData?.total_outbound_accessories ?? 0} out
            </span>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <span className="text-xs font-medium text-slate-500 block">
              Allotment Transactions
            </span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
              {isLoading
                ? '—'
                : (historyData?.transactions.length ?? 0).toLocaleString()}{' '}
              <span className="text-xs font-medium text-slate-500">records</span>
            </span>
            <span className="text-xs text-slate-500 mt-1 block tabular-nums">
              {historyData?.transactions.filter((t) => t.direction === 'INBOUND')
                .length ?? 0}{' '}
              inbound •{' '}
              {historyData?.transactions.filter((t) => t.direction === 'OUTBOUND')
                .length ?? 0}{' '}
              outbound
            </span>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <span className="text-xs font-medium text-slate-500 block">
              Customer Sales
            </span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums mt-1 block">
              {isLoading ? '—' : (historyData?.sales.length ?? 0).toLocaleString()}{' '}
              <span className="text-xs font-medium text-slate-500">orders</span>
            </span>
            <span className="text-xs text-slate-500 mt-1 block tabular-nums">
              {historyData?.sales.filter((s) => s.is_verified_paid).length ?? 0} verified
              paid
            </span>
          </div>
        </div>
      </div>

      {/* ── Search & View Tabs ────────────────────────────────── */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search serial number (SN), allotment #, counterparty, or SKU..."
            aria-label="Search transactions and serial numbers"
            className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900"
          />
        </div>

        <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200 overflow-x-auto">
          {(
            [
              {
                id: 'ALL_TXNS',
                label: 'All Transactions',
                count: historyData?.transactions.length ?? 0,
              },
              {
                id: 'INBOUND',
                label: 'Inbound',
                count:
                  historyData?.transactions.filter((t) => t.direction === 'INBOUND')
                    .length ?? 0,
              },
              {
                id: 'OUTBOUND',
                label: 'Outbound',
                count:
                  historyData?.transactions.filter((t) => t.direction === 'OUTBOUND')
                    .length ?? 0,
              },
              {
                id: 'ACTIVE_HOLDINGS',
                label: 'Active Holdings',
                count: historyData?.net_units ?? 0,
              },
              {
                id: 'SALES',
                label: 'Customer Sales',
                count: historyData?.sales.length ?? 0,
              },
            ] as const
          ).map((pill) => (
            <button
              key={pill.id}
              type="button"
              onClick={() => setActiveTab(pill.id)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition whitespace-nowrap cursor-pointer tabular-nums ${
                activeTab === pill.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {pill.label} ({pill.count})
            </button>
          ))}
        </div>
      </div>

      {/* ── Main Content Area ─────────────────────────────────── */}
      {isLoading ? (
        <div className="space-y-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm animate-pulse space-y-3"
            >
              <div className="h-5 w-64 bg-slate-200 rounded" />
              <div className="h-24 bg-slate-100 rounded-lg" />
            </div>
          ))}
        </div>
      ) : activeTab === 'ACTIVE_HOLDINGS' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm">
            <h2 className="text-base font-semibold text-slate-900 mb-4">
              Active Accessories & Solar Panels ({historyData?.net_accessories_count ?? 0}{' '}
              pcs)
            </h2>
            {historyData?.active_accessories &&
            historyData.active_accessories.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {historyData.active_accessories.map((acc) => (
                  <div
                    key={acc.sku}
                    className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-slate-900 truncate">
                        {acc.label}
                      </div>
                      <div className="font-mono text-xs text-slate-500 mt-0.5">
                        {acc.sku}
                      </div>
                    </div>
                    <span className="rounded-lg bg-white border border-slate-200 px-3 py-1.5 text-sm font-bold text-slate-900 tabular-nums shrink-0">
                      {acc.quantity.toLocaleString()} pcs
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-500">
                No active accessories or solar panels held.
              </p>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
            <div className="p-5 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">
                Active Serialized SHS Units & Batteries (
                {historyData?.active_devices.length ?? 0})
              </h2>
            </div>

            {historyData?.active_devices && historyData.active_devices.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead className="bg-slate-50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b border-slate-200">
                    <tr>
                      <th className="p-4">Serial Number (SN)</th>
                      <th className="p-4">PayGo ID</th>
                      <th className="p-4">Model / SKU</th>
                      <th className="p-4">Allotment #</th>
                      <th className="p-4">Date Received</th>
                      <th className="p-4 text-right">Audit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-slate-700">
                    {historyData.active_devices
                      .filter((d) => {
                        const q = query.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          d.sn.toLowerCase().includes(q) ||
                          (d.paygo_no && d.paygo_no.toLowerCase().includes(q)) ||
                          d.sku.toLowerCase().includes(q) ||
                          d.label.toLowerCase().includes(q) ||
                          d.allot_no.toLowerCase().includes(q)
                        );
                      })
                      .map((dev) => (
                        <tr
                          key={`${dev.sn}-${dev.allot_no}`}
                          className="hover:bg-slate-50 transition-colors"
                        >
                          <td className="p-4 font-mono font-semibold text-slate-900">
                            {dev.sn}
                          </td>
                          <td className="p-4 font-mono text-slate-600">
                            {dev.paygo_no || '—'}
                          </td>
                          <td className="p-4">
                            <div className="font-medium text-slate-900">{dev.label}</div>
                            <div className="font-mono text-xs text-slate-500">
                              {dev.sku}
                            </div>
                          </td>
                          <td className="p-4 font-mono text-slate-600">{dev.allot_no}</td>
                          <td className="p-4 text-slate-600 tabular-nums">
                            {formatDate(dev.received_date)}
                          </td>
                          <td className="p-4 text-right">
                            <Link
                              href={`/shs/audit?sn=${encodeURIComponent(dev.sn)}`}
                              className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-900 hover:text-white rounded-lg transition inline-block"
                            >
                              Trace →
                            </Link>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-10 text-center text-sm text-slate-500">
                No active serialized SHS units held.
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'SALES' ? (
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          <div className="p-5 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Customer Sales ({historyData?.sales.length ?? 0})
            </h2>
          </div>
          {historyData?.sales && historyData.sales.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead className="bg-slate-50 text-slate-500 text-xs font-semibold uppercase tracking-wider border-b border-slate-200">
                  <tr>
                    <th className="p-4">Order No</th>
                    <th className="p-4">Order Date</th>
                    <th className="p-4">Customer</th>
                    <th className="p-4">Serial Number (SN)</th>
                    <th className="p-4">Product Detail</th>
                    <th className="p-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-slate-700">
                  {historyData.sales.map((sale) => (
                    <tr key={sale.order_no} className="hover:bg-slate-50">
                      <td className="p-4 font-mono font-semibold text-slate-900">
                        {sale.order_no}
                      </td>
                      <td className="p-4 tabular-nums">{formatDate(sale.order_date)}</td>
                      <td className="p-4 font-medium text-slate-900">
                        {sale.customer_name || '—'}
                      </td>
                      <td className="p-4 font-mono text-slate-800">{sale.sn || '—'}</td>
                      <td className="p-4 text-xs text-slate-600 max-w-md">
                        {sale.product_detail || sale.product_name || '—'}
                      </td>
                      <td className="p-4">
                        {sale.is_verified_paid ? (
                          <span className="rounded-full bg-emerald-100 text-emerald-700 px-2.5 py-0.5 text-xs font-semibold">
                            Verified Paid
                          </span>
                        ) : (
                          <span className="rounded-full bg-amber-100 text-amber-700 px-2.5 py-0.5 text-xs font-semibold">
                            {sale.order_status || 'Pending'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-10 text-center text-sm text-slate-500">
              No direct customer sales recorded.
            </div>
          )}
        </div>
      ) : filteredTransactions.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center shadow-sm">
          <Package className="w-10 h-10 text-slate-400 mx-auto mb-2.5" />
          <p className="text-sm font-medium text-slate-700">
            No transactions match your filter.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredTransactions.map((txn) => (
            <div
              key={`${txn.allot_no}-${txn.direction}`}
              className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden"
            >
              <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`rounded-md px-2.5 py-1 text-xs font-bold uppercase tracking-wide ${
                      txn.direction === 'INBOUND'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {txn.direction === 'INBOUND'
                      ? '↓ INBOUND RECEIVED'
                      : '↑ OUTBOUND SENT'}
                  </span>
                  <span className="font-mono font-bold text-slate-900 text-sm">
                    {txn.allot_no}
                  </span>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {formatDate(txn.allot_time)}
                  </span>
                  <span className="text-xs text-slate-700 font-medium">
                    {txn.direction === 'INBOUND' ? (
                      <>
                        From: <strong className="text-slate-900">{txn.sender}</strong>
                      </>
                    ) : (
                      <>
                        To: <strong className="text-slate-900">{txn.receiver}</strong>
                      </>
                    )}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="rounded-full bg-slate-900 text-white px-2.5 py-0.5 text-xs font-semibold tabular-nums">
                    {txn.units_count} {txn.units_count === 1 ? 'SHS unit' : 'SHS units'}
                  </span>
                  <span className="rounded-full bg-white border border-slate-200 text-slate-700 px-2.5 py-0.5 text-xs font-semibold tabular-nums">
                    {txn.accessories_count} accessories
                  </span>
                  <span className="rounded-full bg-slate-100 text-slate-600 px-2.5 py-0.5 text-xs font-medium">
                    {txn.status}
                  </span>
                </div>
              </div>

              <div className="p-5 space-y-4">
                {txn.devices.length > 0 && (
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2.5">
                      Serialized SHS Units & Batteries ({txn.devices.length})
                    </h3>
                    <div className="border border-slate-200 rounded-lg overflow-hidden">
                      <div className="overflow-x-auto max-h-72">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead className="bg-slate-50 text-slate-500 font-semibold uppercase tracking-wider border-b border-slate-200 sticky top-0">
                            <tr>
                              <th className="py-2.5 px-3.5">Serial Number (SN)</th>
                              <th className="py-2.5 px-3.5">PayGo ID</th>
                              <th className="py-2.5 px-3.5">Model / Description</th>
                              <th className="py-2.5 px-3.5">SKU</th>
                              <th className="py-2.5 px-3.5 text-right">Audit</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 text-slate-700 bg-white">
                            {txn.devices.map((dev, idx) => (
                              <tr
                                key={`${txn.allot_no}-${dev.sn}-${idx}`}
                                className="hover:bg-slate-50"
                              >
                                <td className="py-2 px-3.5 font-mono font-semibold text-slate-900">
                                  {dev.sn}
                                </td>
                                <td className="py-2 px-3.5 font-mono text-slate-600">
                                  {dev.paygo_no || '—'}
                                </td>
                                <td className="py-2 px-3.5 font-medium text-slate-900">
                                  {dev.label}
                                </td>
                                <td className="py-2 px-3.5 font-mono text-slate-500">
                                  {dev.sku}
                                </td>
                                <td className="py-2 px-3.5 text-right">
                                  <Link
                                    href={`/shs/audit?sn=${encodeURIComponent(dev.sn)}`}
                                    className="px-2.5 py-1 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-900 hover:text-white rounded-md transition inline-block"
                                  >
                                    Trace →
                                  </Link>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )}

                {txn.accessories.length > 0 && (
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                      Accessories & Solar Panels ({txn.accessories_count} pcs)
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {txn.accessories.map((acc) => (
                        <div
                          key={`${txn.allot_no}-${acc.sku}`}
                          className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">
                              {acc.label}
                            </div>
                            <div className="font-mono text-slate-500 truncate mt-0.5">
                              {acc.sku}
                            </div>
                          </div>
                          <span className="rounded-md bg-white border border-slate-200 px-2.5 py-1 font-bold text-slate-900 tabular-nums shrink-0">
                            {acc.quantity.toLocaleString()} pcs
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

