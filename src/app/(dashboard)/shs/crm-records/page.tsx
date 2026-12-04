'use client';

// ============================================================
// PSMI System — SHS CRM Sync Records & Verification (/shs/crm-records)
// ============================================================

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Database,
  Search,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  ArrowLeftRight,
  ShoppingCart,
  Wrench,
  Users,
  Package,
  X,
  Lock,
  ExternalLink,
} from 'lucide-react';
import {
  getCrmRecordsOverviewAction,
  getCrmTransfersPageAction,
  getCrmTransferItemsAction,
  getCrmSalesPageAction,
  getCrmAftersalesPageAction,
  getCrmStaffPageAction,
  type CrmRecordsOverview,
  type CrmTransferRow,
  type CrmTransferItemRow,
  type CrmSaleRow,
  type CrmAftersalesRow,
  type CrmStaffRow,
} from '@/actions/shs/crm-records';

type ActiveTab = 'transfers' | 'sales' | 'aftersales' | 'staff';
const PAGE_SIZE = 50;

function formatDate(val?: string | null): string {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return val;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function CrmSyncRecordsPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('transfers');
  const [overview, setOverview] = useState<CrmRecordsOverview | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);

  // Tab-specific filters
  const [onlyHq, setOnlyHq] = useState(false);
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'SCR' | 'TSE' | 'DSA'>('ALL');
  const [activeOnly, setActiveOnly] = useState(true);

  // Tab data
  const [transfers, setTransfers] = useState<{ rows: CrmTransferRow[]; total: number }>({
    rows: [],
    total: 0,
  });
  const [sales, setSales] = useState<{ rows: CrmSaleRow[]; total: number }>({
    rows: [],
    total: 0,
  });
  const [aftersales, setAftersales] = useState<{ rows: CrmAftersalesRow[]; total: number }>({
    rows: [],
    total: 0,
  });
  const [staff, setStaff] = useState<{ rows: CrmStaffRow[]; total: number }>({
    rows: [],
    total: 0,
  });

  // Transfer Detail Modal
  const [selectedTransfer, setSelectedTransfer] = useState<CrmTransferRow | null>(null);
  const [transferItems, setTransferItems] = useState<{
    serialized: CrmTransferItemRow[];
    parts: CrmTransferItemRow[];
  } | null>(null);
  const [loadingItems, setLoadingItems] = useState(false);

  const loadOverview = useCallback(async () => {
    const ov = await getCrmRecordsOverviewAction();
    setOverview(ov);
  }, []);

  const loadActiveTab = useCallback(async () => {
    setLoading(true);
    try {
      if (activeTab === 'transfers') {
        const res = await getCrmTransfersPageAction({
          page,
          pageSize: PAGE_SIZE,
          search: appliedSearch,
          onlyHq,
        });
        setTransfers(res);
      } else if (activeTab === 'sales') {
        const res = await getCrmSalesPageAction({
          page,
          pageSize: PAGE_SIZE,
          search: appliedSearch,
        });
        setSales(res);
      } else if (activeTab === 'aftersales') {
        const res = await getCrmAftersalesPageAction({
          page,
          pageSize: PAGE_SIZE,
          search: appliedSearch,
        });
        setAftersales(res);
      } else if (activeTab === 'staff') {
        const res = await getCrmStaffPageAction({
          page,
          pageSize: PAGE_SIZE,
          search: appliedSearch,
          roleFilter,
          activeOnly,
        });
        setStaff(res);
      }
    } finally {
      setLoading(false);
    }
  }, [activeTab, page, appliedSearch, onlyHq, roleFilter, activeOnly]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    loadActiveTab();
  }, [loadActiveTab]);

  const handleSwitchTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    setPage(1);
    setSearchInput('');
    setAppliedSearch('');
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  };

  const handleRefreshAll = async () => {
    await Promise.all([loadOverview(), loadActiveTab()]);
  };

  const handleInspectTransfer = async (row: CrmTransferRow) => {
    setSelectedTransfer(row);
    setTransferItems(null);
    setLoadingItems(true);
    try {
      const items = await getCrmTransferItemsAction(row.allot_no);
      setTransferItems(items);
    } finally {
      setLoadingItems(false);
    }
  };

  const currentTotal =
    activeTab === 'transfers'
      ? transfers.total
      : activeTab === 'sales'
        ? sales.total
        : activeTab === 'aftersales'
          ? aftersales.total
          : staff.total;
  const totalPages = Math.max(1, Math.ceil(currentTotal / PAGE_SIZE));
  const startIdx = currentTotal === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const endIdx = Math.min(page * PAGE_SIZE, currentTotal);

  const syncMap = new Map(
    (overview?.syncStates || []).map((s) => [s.sync_type, s])
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">CRM Sync Records</h1>
            <p className="text-xs text-slate-500">
              Live view of all scraped Bluetti CRM tables in Supabase — compare counts, serial numbers, sales, after-sales, and staff directly against your CRM.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/shs/ledgers"
            className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Sync Controls
          </Link>
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loading}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Overview KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={() => handleSwitchTab('transfers')}
          className={`text-left p-4 rounded-xl border transition cursor-pointer ${
            activeTab === 'transfers'
              ? 'bg-indigo-50/70 border-indigo-300 ring-1 ring-indigo-300'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Transfers</span>
            <ArrowLeftRight className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {overview ? overview.counts.transfers.toLocaleString() : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {overview ? `${overview.counts.hqTransfers.toLocaleString()} HQ outbounds` : 'Loading...'}
          </p>
        </button>

        <div className="p-4 rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Transfer Line Items</span>
            <Package className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {overview ? overview.counts.transferItems.toLocaleString() : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Last sync:{' '}
            {syncMap.get('details')?.last_synced_at
              ? new Date(syncMap.get('details')!.last_synced_at!).toLocaleTimeString()
              : '—'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => handleSwitchTab('sales')}
          className={`text-left p-4 rounded-xl border transition cursor-pointer ${
            activeTab === 'sales'
              ? 'bg-indigo-50/70 border-indigo-300 ring-1 ring-indigo-300'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Sales Orders</span>
            <ShoppingCart className="w-4 h-4 text-blue-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {overview ? overview.counts.sales.toLocaleString() : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Last sync:{' '}
            {syncMap.get('sales')?.last_synced_at
              ? new Date(syncMap.get('sales')!.last_synced_at!).toLocaleTimeString()
              : '—'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => handleSwitchTab('aftersales')}
          className={`text-left p-4 rounded-xl border transition cursor-pointer ${
            activeTab === 'aftersales'
              ? 'bg-indigo-50/70 border-indigo-300 ring-1 ring-indigo-300'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>After-Sales</span>
            <Wrench className="w-4 h-4 text-amber-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {overview ? overview.counts.aftersales.toLocaleString() : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Last sync:{' '}
            {syncMap.get('aftersales')?.last_synced_at
              ? new Date(syncMap.get('aftersales')!.last_synced_at!).toLocaleTimeString()
              : '—'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => handleSwitchTab('staff')}
          className={`text-left p-4 rounded-xl border transition cursor-pointer ${
            activeTab === 'staff'
              ? 'bg-indigo-50/70 border-indigo-300 ring-1 ring-indigo-300'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Staff Roster</span>
            <Users className="w-4 h-4 text-purple-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
            {overview ? overview.counts.staffActive.toLocaleString() : '—'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {overview
              ? `${overview.counts.staffTotal.toLocaleString()} total incl. inactive`
              : 'Loading...'}
          </p>
        </button>
      </div>

      {/* Main Card with Tabs, Search, Table, Pagination */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
        {/* Tabs + Search Bar */}
        <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'transfers', label: 'Transfers' },
                { id: 'sales', label: 'Sales' },
                { id: 'aftersales', label: 'After-Sales' },
                { id: 'staff', label: 'Staff Roster' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => handleSwitchTab(t.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer transition ${
                  activeTab === t.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeTab === 'transfers' && (
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyHq}
                  onChange={(e) => {
                    setOnlyHq(e.target.checked);
                    setPage(1);
                  }}
                  className="rounded border-slate-300"
                />
                HQ Outbounds Only
              </label>
            )}

            {activeTab === 'staff' && (
              <>
                <select
                  value={roleFilter}
                  onChange={(e) => {
                    setRoleFilter(e.target.value as 'ALL' | 'SCR' | 'TSE' | 'DSA');
                    setPage(1);
                  }}
                  className="text-xs font-medium text-slate-700 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="ALL">All Roles</option>
                  <option value="SCR">SCR</option>
                  <option value="TSE">TSE</option>
                  <option value="DSA">DSA</option>
                </select>
                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={activeOnly}
                    onChange={(e) => {
                      setActiveOnly(e.target.checked);
                      setPage(1);
                    }}
                    className="rounded border-slate-300"
                  />
                  Active Only
                </label>
              </>
            )}

            <form onSubmit={handleSearchSubmit} className="flex items-center gap-1.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={
                    activeTab === 'transfers'
                      ? 'Allot No, sender, receiver, branch...'
                      : activeTab === 'sales'
                        ? 'Order No, SN, customer, DSA, branch...'
                        : activeTab === 'aftersales'
                          ? 'AS Order, Old/New SN, customer, branch...'
                          : 'Staff name, branch, phone...'
                  }
                  className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white w-64 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
              >
                Search
              </button>
              {appliedSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setAppliedSearch('');
                    setPage(1);
                  }}
                  className="px-2 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Clear
                </button>
              )}
            </form>
          </div>
        </div>

        {/* Table Content */}
        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-12 text-center text-xs text-slate-500">Loading records...</div>
          ) : activeTab === 'transfers' ? (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Allot No</th>
                  <th className="px-4 py-2.5 font-semibold">Date</th>
                  <th className="px-4 py-2.5 font-semibold">Sender → Receiver</th>
                  <th className="px-4 py-2.5 font-semibold">Route</th>
                  <th className="px-4 py-2.5 font-semibold">Scraped Items</th>
                  <th className="px-4 py-2.5 font-semibold">CRM Status</th>
                  <th className="px-4 py-2.5 font-semibold">PSMI Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transfers.rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      No matching transfers found.
                    </td>
                  </tr>
                ) : (
                  transfers.rows.map((row) => (
                    <tr key={row.allot_no} className="hover:bg-slate-50/80">
                      <td className="px-4 py-2.5 font-mono font-semibold">
                        <button
                          type="button"
                          onClick={() => handleInspectTransfer(row)}
                          className="text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
                        >
                          {row.allot_no}
                        </button>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                        {formatDate(row.allot_time)}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{row.sender || '—'}</div>
                        <div className="text-slate-500">→ {row.receiver || '—'}</div>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span className="text-slate-600">{row.from_branch || '—'}</span>
                        <span className="mx-1 text-slate-400">→</span>
                        <span className="font-semibold text-slate-800">{row.to_branch || '—'}</span>
                        {row.is_from_hq && (
                          <span className="ml-1.5 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-indigo-100 text-indigo-700">
                            HQ
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        {row.serialized_count > 0 || row.parts_qty > 0 ? (
                          <button
                            type="button"
                            onClick={() => handleInspectTransfer(row)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold hover:bg-emerald-100 cursor-pointer"
                          >
                            {row.serialized_count} SNs
                            {row.parts_qty > 0 ? ` + ${row.parts_qty} parts` : ''}
                          </button>
                        ) : (
                          <span className="text-slate-400">No items cached</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{row.allot_status || '—'}</td>
                      <td className="px-4 py-2.5">
                        <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-700">
                          {row.psmi_sync_status || '—'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : activeTab === 'sales' ? (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Order No</th>
                  <th className="px-4 py-2.5 font-semibold">Date</th>
                  <th className="px-4 py-2.5 font-semibold">Branch</th>
                  <th className="px-4 py-2.5 font-semibold">Customer / DSA</th>
                  <th className="px-4 py-2.5 font-semibold">Serial Number</th>
                  <th className="px-4 py-2.5 font-semibold">Product</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Amount Paid</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sales.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      No matching sales orders found.
                    </td>
                  </tr>
                ) : (
                  sales.rows.map((row) => (
                    <tr key={row.order_no} className="hover:bg-slate-50/80">
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                        {row.order_no}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                        {formatDate(row.order_date)}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-800">
                        {row.branch || '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{row.customer_name || '—'}</div>
                        <div className="text-slate-600">
                          DSA: {row.commission_name || row.dsa_name || '—'}
                        </div>
                        {row.commission_name &&
                          row.dsa_name &&
                          row.commission_name.trim().toLowerCase() !==
                            row.dsa_name.trim().toLowerCase() && (
                            <div className="text-[11px] text-slate-500">
                              TSE: {row.dsa_name}
                            </div>
                          )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-indigo-700">{row.sn || '—'}</td>
                      <td className="px-4 py-2.5">
                        <div className="text-slate-800">{row.product_name || '—'}</div>
                        {row.product_detail && (
                          <div className="text-[11px] text-slate-500 font-mono truncate max-w-xs">
                            {row.product_detail}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{row.order_status || '—'}</td>
                      <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                        {Number(row.amount_paid || 0).toLocaleString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          ) : activeTab === 'aftersales' ? (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">AS Order / Sales Order</th>
                  <th className="px-4 py-2.5 font-semibold">Type &amp; Inventory Impact</th>
                  <th className="px-4 py-2.5 font-semibold">Date</th>
                  <th className="px-4 py-2.5 font-semibold">Branch</th>
                  <th className="px-4 py-2.5 font-semibold">Customer / DSA</th>
                  <th className="px-4 py-2.5 font-semibold">Old SN → New SN</th>
                  <th className="px-4 py-2.5 font-semibold">SKU / Accessories</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {aftersales.rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      No matching after-sales records found.
                    </td>
                  </tr>
                ) : (
                  aftersales.rows.map((row) => {
                    const wt = String(row.work_order_type || '').toLowerCase();
                    const isReturn = wt.includes('return');
                    const isRecovery = wt.includes('recover') || wt.includes('recycle');
                    return (
                      <tr key={row.aftersales_order_no} className="hover:bg-slate-50/80">
                        <td className="px-4 py-2.5">
                          <div className="font-mono font-semibold text-slate-900">
                            {row.aftersales_order_no}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {row.sales_order_no || '—'}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 space-y-1">
                          <div className="font-semibold text-slate-800">
                            {row.work_order_type || '—'}
                          </div>
                          {isReturn ? (
                            row.reopened_order_no ? (
                              <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-blue-100 text-blue-800 font-mono">
                                Re-opened: {row.reopened_order_no}
                              </span>
                            ) : (
                              <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                                Returned to DSA Stock
                              </span>
                            )
                          ) : isRecovery ? (
                            <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-purple-100 text-purple-800">
                              Repossessed (Hold Separately)
                            </span>
                          ) : (
                            <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">
                              DSA Stock -1 (New SN)
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                          {formatDate(row.application_date)}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-slate-800">
                          {row.branch || '—'}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900">{row.customer_name || '—'}</div>
                          <div className="text-slate-500">{row.dsa_name || '—'}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono">
                          <div className="text-red-700">Old: {row.old_serial_number || '—'}</div>
                          <div className="text-emerald-700">New: {row.new_serial_number || '—'}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-mono text-slate-800">{row.device_sku || '—'}</div>
                          <div className="text-slate-500">{row.product_name || '—'}</div>
                          {row.original_accessories && (
                            <div
                              className="text-[10px] font-mono text-slate-400 truncate max-w-[200px]"
                              title={row.original_accessories}
                            >
                              {row.original_accessories}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">CRM Code</th>
                  <th className="px-4 py-2.5 font-semibold">Staff Name</th>
                  <th className="px-4 py-2.5 font-semibold">Sales Outlet (Branch)</th>
                  <th className="px-4 py-2.5 font-semibold">CRM Role</th>
                  <th className="px-4 py-2.5 font-semibold">PSMI Role</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold">Phone</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staff.rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      No matching staff found.
                    </td>
                  </tr>
                ) : (
                  staff.rows.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/80">
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                        {row.crm_code || '—'}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{row.staff_name}</td>
                      <td className="px-4 py-2.5 text-slate-700">{row.branch}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                        {row.crm_role || '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded font-semibold text-[11px] bg-indigo-50 text-indigo-700">
                          {row.role}
                          {row.role_locked && <Lock className="w-3 h-3 text-indigo-500" />}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                            row.is_active
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-slate-200 text-slate-600'
                          }`}
                        >
                          {row.is_active ? 'Active' : 'Inactive (Abnormal)'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">
                        {row.telephone || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
          <span>
            Showing{' '}
            <strong className="text-slate-900 tabular-nums">
              {startIdx.toLocaleString()}–{endIdx.toLocaleString()}
            </strong>{' '}
            of <strong className="text-slate-900 tabular-nums">{currentTotal.toLocaleString()}</strong>{' '}
            records
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <span className="font-medium tabular-nums">
              Page {page} of {totalPages.toLocaleString()}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Transfer Items Verification Modal */}
      {selectedTransfer && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900 font-mono">
                  {selectedTransfer.allot_no}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedTransfer.sender} ({selectedTransfer.from_branch}) →{' '}
                  {selectedTransfer.receiver} ({selectedTransfer.to_branch}) •{' '}
                  {formatDate(selectedTransfer.allot_time)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTransfer(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              {loadingItems ? (
                <p className="text-center text-slate-500 py-6">Loading scraped items...</p>
              ) : !transferItems ||
                (transferItems.serialized.length === 0 && transferItems.parts.length === 0) ? (
                <p className="text-center text-slate-500 py-6">
                  No line items have been synced for this transfer yet.
                </p>
              ) : (
                <>
                  <div>
                    <h3 className="font-semibold text-slate-800 mb-2">
                      Serialized Units ({transferItems.serialized.length})
                    </h3>
                    {transferItems.serialized.length === 0 ? (
                      <p className="text-slate-400">None</p>
                    ) : (
                      <div className="border border-slate-200 rounded-lg overflow-hidden">
                        <table className="w-full text-left">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-2">#</th>
                              <th className="px-3 py-2">Serial Number</th>
                              <th className="px-3 py-2">SKU</th>
                              <th className="px-3 py-2">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {transferItems.serialized.map((it, idx) => (
                              <tr key={`${it.serial_number}-${idx}`}>
                                <td className="px-3 py-1.5 text-slate-400 tabular-nums">
                                  {idx + 1}
                                </td>
                                <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">
                                  {it.serial_number}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-slate-700">{it.sku}</td>
                                <td className="px-3 py-1.5 text-slate-600">{it.status || '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="font-semibold text-slate-800 mb-2">
                      Accessories / Parts ({transferItems.parts.length} SKUs)
                    </h3>
                    {transferItems.parts.length === 0 ? (
                      <p className="text-slate-400">None</p>
                    ) : (
                      <div className="border border-slate-200 rounded-lg overflow-hidden">
                        <table className="w-full text-left">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-2">SKU</th>
                              <th className="px-3 py-2 text-right">Quantity</th>
                              <th className="px-3 py-2">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {transferItems.parts.map((it, idx) => (
                              <tr key={`${it.sku}-${idx}`}>
                                <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">
                                  {it.sku}
                                </td>
                                <td className="px-3 py-1.5 text-right font-bold tabular-nums text-slate-900">
                                  {it.quantity}
                                </td>
                                <td className="px-3 py-1.5 text-slate-600">{it.status || '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
