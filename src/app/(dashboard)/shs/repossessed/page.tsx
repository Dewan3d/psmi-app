'use client';

// ============================================================
// PSMI System — Phase 3: Repossessed Stock Holding Section
// (/shs/repossessed) — Kept Separate from Active Sellable Stock
// ============================================================

import { useState, useEffect, useCallback, useMemo } from 'react';
import { ArchiveRestore, Search, RefreshCw, Wrench, CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { getRepossessedUnitsAction, updateRepossessedUnitAction } from '@/actions/shs/scan';
import { useUser } from '../../components/user-context';

export default function RepossessedStockPage() {
  const { isAdmin } = useUser();
  const [rows, setRows] = useState<
    Array<{
      serial_number: string;
      sku: string;
      current_location: string;
      source_branch: string;
      return_date: string;
      customer_name: string | null;
      linked_order_no: string | null;
      notes: string | null;
      source?: 'BRANCH_SCAN' | 'CRM_RECOVERY';
      can_inspect_in_inventory?: boolean;
    }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [busySn, setBusySn] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getRepossessedUnitsAction();
      if (res.ok) setRows(res.rows);
      else setBanner({ type: 'error', message: res.error });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.serial_number.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        r.source_branch.toLowerCase().includes(q) ||
        (r.customer_name || '').toLowerCase().includes(q) ||
        (r.linked_order_no || '').toLowerCase().includes(q)
    );
  }, [rows, search]);

  const handleAction = async (
    serialNumber: string,
    action: 'MOVE_TO_REPAIR' | 'CLEAR_TO_WAREHOUSE'
  ) => {
    setBusySn(serialNumber);
    setBanner(null);
    try {
      const res = await updateRepossessedUnitAction({ serialNumber, action });
      setBanner({ type: res.success ? 'success' : 'error', message: res.message });
      if (res.success) await loadData();
    } finally {
      setBusySn(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-purple-50 border border-purple-200 text-purple-700">
            <ArchiveRestore className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Repossessed Stock Holding</h1>
            <p className="text-xs text-slate-500">
              Recovered devices from Bluetti CRM Recovery work orders and Branch Scan returns to HQ — held strictly separate from active sellable inventory until inspected and cleared.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={loadData}
          className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {banner && (
        <div
          className={`p-3.5 rounded-lg border text-xs font-medium flex items-center justify-between gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{banner.message}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search serial, SKU, branch, customer, order..."
              className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white w-72"
            />
          </div>
          <span className="text-xs text-slate-500">
            Total Repossessed Units: <strong className="text-purple-800">{filtered.length}</strong>
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Serial Number / SKU</th>
                <th className="px-4 py-2.5 font-semibold">Source Branch</th>
                <th className="px-4 py-2.5 font-semibold">Return Date</th>
                <th className="px-4 py-2.5 font-semibold">Customer / Order #</th>
                <th className="px-4 py-2.5 font-semibold">Notes</th>
                {isAdmin && <th className="px-4 py-2.5 font-semibold text-right">Inspection Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={isAdmin ? 6 : 5} className="px-4 py-8 text-center text-slate-400">
                    Loading repossessed units...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 6 : 5} className="px-4 py-10 text-center text-slate-400">
                    No repossessed units currently held.
                  </td>
                </tr>
              ) : (
                filtered.map((r) => (
                  <tr key={r.serial_number} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-slate-900">{r.serial_number}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            r.source === 'CRM_RECOVERY'
                              ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                              : 'bg-purple-50 text-purple-700 border border-purple-200'
                          }`}
                        >
                          {r.source === 'CRM_RECOVERY' ? 'CRM Recovery' : 'Branch Scan'}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">{r.sku}</div>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-slate-800">{r.source_branch}</td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                      {new Date(r.return_date).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="text-slate-800">{r.customer_name || '—'}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {r.linked_order_no || ''}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 max-w-xs truncate">{r.notes || '—'}</td>
                    {isAdmin && (
                      <td className="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                        {r.can_inspect_in_inventory !== false ? (
                          <>
                            <button
                              type="button"
                              disabled={busySn === r.serial_number}
                              onClick={() => handleAction(r.serial_number, 'MOVE_TO_REPAIR')}
                              className="px-2.5 py-1 text-[11px] font-semibold rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <Wrench className="w-3 h-3" /> Repair
                            </button>
                            <button
                              type="button"
                              disabled={busySn === r.serial_number}
                              onClick={() => handleAction(r.serial_number, 'CLEAR_TO_WAREHOUSE')}
                              className="px-2.5 py-1 text-[11px] font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                            >
                              Clear to Warehouse
                            </button>
                          </>
                        ) : (
                          <span className="text-[11px] text-slate-400">Awaiting HQ Scan-In</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
