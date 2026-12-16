'use client';

// ============================================================
// PSMI System — Inventory Catalogue Client Component
// ============================================================

import { useState, useTransition, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Barcode,
  Boxes,
  Eye,
  Plus,
  X,
  Loader2,
  Image as ImageIcon,
  Search,
  ChevronLeft,
  ChevronRight,
  Zap,
  Sun,
  Plug,
  FileSpreadsheet,
  MapPin,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { StockSummary, ProductCategory, Location } from '@/lib/types/database';
import { createProduct } from '@/actions/products';
import { exportInventoryXLSX } from '@/actions/inventory';
import { useUser } from '@/app/(dashboard)/components/user-context';
import { LoadErrorBanner } from '@/app/(dashboard)/components/load-error-banner';

const ITEMS_PER_PAGE = 10;

export interface LocationSkuStockItem {
  location_id: string;
  sku: string;
  status: string;
  count: number;
}

export default function InventoryCatalogueClient({
  initialStockSummary,
  locations = [],
  initialLocationSkuStock = [],
  loadError = null,
}: {
  initialStockSummary: StockSummary[];
  locations?: Location[];
  initialLocationSkuStock?: LocationSkuStockItem[];
  loadError?: string | null;
}) {
  const router = useRouter();
  const { isViewer } = useUser();
  const stockSummary = initialStockSummary;
  const [isAddOpen, setIsAddOpen] = useState(false);

  // Search, Category & Location Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<ProductCategory | 'ALL'>('ALL');
  const [selectedLocationId, setSelectedLocationId] = useState<string>('ALL');
  const [currentPage, setCurrentPage] = useState(1);

  // Export State
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSuccessMessage, setExportSuccessMessage] = useState<string | null>(null);

  // Form states
  const [sku, setSku] = useState('');
  const [modelName, setModelName] = useState('');
  const [description, setDescription] = useState('');
  const [lowStockThreshold, setLowStockThreshold] = useState('10');
  const [isSerialized, setIsSerialized] = useState(true);
  const [barcode, setBarcode] = useState('');
  const [imageUrl, setImageUrl] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Locations segregated by type
  const warehouses = useMemo(() => locations.filter((l) => l.type === 'WAREHOUSE'), [locations]);
  const branches = useMemo(() => locations.filter((l) => l.type === 'BRANCH'), [locations]);

  // Compute location-specific stock if a location is selected
  const locationStockMap = useMemo(() => {
    if (selectedLocationId === 'ALL') return null;
    const map = new Map<string, { in_warehouse: number; in_branch: number; pending_serial: number }>();
    for (const row of initialLocationSkuStock) {
      if (row.location_id !== selectedLocationId) continue;
      const cur = map.get(row.sku) || { in_warehouse: 0, in_branch: 0, pending_serial: 0 };
      const count = Number(row.count) || 0;
      if (row.status === 'IN_WAREHOUSE') cur.in_warehouse += count;
      else if (row.status === 'IN_BRANCH') cur.in_branch += count;
      else if (row.status === 'PENDING_SERIAL') cur.pending_serial += count;
      map.set(row.sku, cur);
    }
    return map;
  }, [selectedLocationId, initialLocationSkuStock]);

  // Display stock with location adjustments.
  // Main Warehouse Available = in_warehouse + pending_serial (does NOT inflate with dispatched branch stock).
  const displayStock = useMemo(() => {
    const selectedLoc = locations.find((l) => l.id === selectedLocationId);
    const isSpecificBranch = selectedLoc?.type === 'BRANCH';
    return stockSummary.map((item) => {
      if (!locationStockMap) {
        return {
          ...item,
          total_available: item.in_warehouse + item.pending_serial,
        };
      }
      const locCounts = locationStockMap.get(item.sku) || {
        in_warehouse: 0,
        in_branch: 0,
        pending_serial: 0,
      };
      return {
        ...item,
        in_warehouse: locCounts.in_warehouse,
        in_branch: locCounts.in_branch,
        pending_serial: locCounts.pending_serial,
        total_available: isSpecificBranch
          ? locCounts.in_branch
          : locCounts.in_warehouse + locCounts.pending_serial,
      };
    });
  }, [stockSummary, locationStockMap, locations, selectedLocationId]);

  // Filtered SKUs based on search and category
  const filteredStock = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return displayStock.filter((item) => {
      if (activeCategory !== 'ALL' && item.category_badge !== activeCategory) {
        return false;
      }
      if (!query) return true;
      return (
        item.sku.toLowerCase().includes(query) ||
        item.model_name.toLowerCase().includes(query)
      );
    });
  }, [displayStock, searchQuery, activeCategory]);

  // Compute category counts
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: displayStock.length };
    for (const item of displayStock) {
      const badge = item.category_badge || 'POWER_STATION';
      counts[badge] = (counts[badge] || 0) + 1;
    }
    return counts;
  }, [displayStock]);

  // Pagination calculation
  const totalPages = Math.ceil(filteredStock.length / ITEMS_PER_PAGE) || 1;
  const paginatedStock = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredStock.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredStock, currentPage]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
    setCurrentPage(1);
  };

  const handleLocationChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedLocationId(e.target.value);
    setCurrentPage(1);
  };

  // ── Excel (.xlsx) Stock Export Handler ───────────────────────
  const handleExportExcel = async (targetLocId?: string) => {
    setIsExporting(true);
    setExportError(null);
    setExportSuccessMessage(null);
    try {
      const locId = targetLocId !== undefined ? targetLocId : selectedLocationId;
      const res = await exportInventoryXLSX({
        location_id: locId,
        category: activeCategory,
        search: searchQuery,
      });

      if (res.error || !res.base64) {
        setExportError(res.error || 'Failed to export Excel file');
        return;
      }

      const byteCharacters = atob(res.base64);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;

      const targetLoc = locations.find((l) => l.id === locId);
      const locSlug = targetLoc ? targetLoc.name.toLowerCase().replace(/[^a-z0-9]/g, '_') : 'all_locations';
      const defaultFilename = `psmi-available-stock-${locSlug}-${new Date().toISOString().split('T')[0]}.xlsx`;

      a.download = res.filename || defaultFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      const locLabel = targetLoc ? `${targetLoc.name} (${targetLoc.type === 'BRANCH' ? 'Branch' : 'Warehouse'})` : 'All Locations';
      setExportSuccessMessage(`Available stock for ${locLabel} exported successfully!`);
      setTimeout(() => setExportSuccessMessage(null), 4500);
    } catch (err: any) {
      console.error('Export download error:', err);
      setExportError(err?.message || 'Error downloading Excel export');
    } finally {
      setIsExporting(false);
    }
  };

  const handleCreateProduct = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    startTransition(async () => {
      const res = await createProduct({
        sku,
        model_name: modelName,
        description,
        low_stock_threshold: parseInt(lowStockThreshold, 10) || 10,
        is_serialized: isSerialized,
        barcode,
        image_url: imageUrl,
      });

      if (res.error) {
        setError(res.error);
      } else {
        setIsAddOpen(false);
        setSku('');
        setModelName('');
        setDescription('');
        setBarcode('');
        setImageUrl('');
        router.refresh();
      }
    });
  };

  const selectedLocationObj = locations.find((l) => l.id === selectedLocationId);

  return (
    <div className="space-y-6 animate-fade-in">
      {/* ── Header ───────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Inventory Catalogue
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Browse active SKUs and track physical counts across locations.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          {/* Export to Excel Button */}
          <button
            type="button"
            onClick={() => handleExportExcel()}
            disabled={isExporting}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold bg-emerald-600 rounded-xl text-white hover:bg-emerald-700 disabled:opacity-50 transition-all shadow-sm shadow-emerald-200 cursor-pointer shrink-0"
            title={
              selectedLocationId !== 'ALL'
                ? `Export ${selectedLocationObj?.name || 'Branch'} available stock to Excel`
                : 'Export available stock across all locations to Excel'
            }
          >
            {isExporting ? (
              <Loader2 className="w-4 h-4 animate-spin text-white" />
            ) : (
              <FileSpreadsheet className="w-4 h-4 text-emerald-100" />
            )}
            <span>{isExporting ? 'Exporting...' : 'Export to Excel'}</span>
            <span className="text-[10px] bg-emerald-700/80 px-1.5 py-0.5 rounded text-emerald-100 font-mono font-bold">
              .xlsx
            </span>
          </button>

          {!isViewer && (
            <button
              onClick={() => setIsAddOpen(true)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium bg-indigo-600 rounded-xl text-white hover:bg-indigo-700 transition-colors shadow-sm shadow-indigo-200 cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4" />
              Add New Product
            </button>
          )}
        </div>
      </div>

      {/* Export Notifications */}
      {exportSuccessMessage && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-center justify-between gap-2 animate-fade-in shadow-2xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{exportSuccessMessage}</span>
          </div>
          <button onClick={() => setExportSuccessMessage(null)} className="text-emerald-600 hover:text-emerald-800 font-bold p-1">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {exportError && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center justify-between gap-2 animate-fade-in shadow-2xs">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{exportError}</span>
          </div>
          <button onClick={() => setExportError(null)} className="text-rose-600 hover:text-rose-800 font-bold p-1">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ── Content Grid ─────────────────────────────────────── */}
      <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] overflow-hidden border border-slate-100">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 w-full sm:w-auto flex-wrap">
            <h2 className="text-base font-semibold text-slate-800 shrink-0">
              Stock Summary Table
            </h2>
            <span className="text-xs text-slate-400 font-medium shrink-0">
              {filteredStock.length} product(s)
            </span>
            {selectedLocationId !== 'ALL' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 shadow-2xs">
                <MapPin className="w-3 h-3 text-indigo-600" />
                {selectedLocationObj?.name || 'Selected Branch'}
              </span>
            )}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
            {/* Location / Branch Filter Dropdown */}
            <div className="relative flex items-center bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs text-slate-700 hover:border-slate-300 transition-colors">
              <MapPin className="w-3.5 h-3.5 text-slate-400 mr-1.5 shrink-0" />
              <select
                value={selectedLocationId}
                onChange={handleLocationChange}
                className="bg-transparent font-semibold text-slate-700 focus:outline-none cursor-pointer pr-2 text-xs"
                title="Select a branch or warehouse to view and export its stock"
              >
                <option value="ALL">All Locations (Total Stock)</option>
                {warehouses.length > 0 && (
                  <optgroup label="Warehouses">
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </optgroup>
                )}
                {branches.length > 0 && (
                  <optgroup label="Branches">
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>{b.name} Branch</option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>

            {/* Search Input */}
            <div className="relative w-full sm:w-60">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search SKU or Model..."
                value={searchQuery}
                onChange={handleSearchChange}
                className="w-full pl-9 pr-3.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>
          </div>
        </div>

        {/* Category Filter Tabs */}
        <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap gap-2 bg-slate-50/50">
          {[
            { key: 'ALL', label: 'All Items', icon: Boxes, accent: 'text-slate-500', activeClass: 'bg-indigo-600 text-white' },
            { key: 'POWER_STATION', label: 'Power Stations', icon: Zap, accent: 'text-indigo-500', activeClass: 'bg-indigo-600 text-white' },
            { key: 'SHS', label: 'SHS', icon: Sun, accent: 'text-emerald-500', activeClass: 'bg-emerald-600 text-white' },
            { key: 'ACCESSORIES', label: 'Accessories', icon: Plug, accent: 'text-amber-500', activeClass: 'bg-amber-500 text-white' },
          ].map((tab) => {
            const isActive = activeCategory === tab.key;
            const count = categoryCounts[tab.key] || 0;
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                onClick={() => {
                  setActiveCategory(tab.key as any);
                  setCurrentPage(1);
                }}
                className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-xl transition-all cursor-pointer ${
                  isActive
                    ? `${tab.activeClass} shadow-sm`
                    : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-white' : tab.accent}`} />
                {tab.label}
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.2 rounded-md ${
                    isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {loadError && (
          <div className="p-4 border-b border-slate-100">
            <LoadErrorBanner
              title="Could not load inventory catalogue"
              message={loadError}
            />
          </div>
        )}

        {stockSummary.length === 0 && !loadError ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="p-4 bg-slate-50 rounded-2xl mb-3">
              <Boxes className="w-8 h-8 text-slate-300" />
            </div>
            <p className="text-sm font-medium text-slate-600">No products catalogued yet</p>
            <button
              onClick={() => setIsAddOpen(true)}
              className="mt-3 text-xs font-semibold text-indigo-600 hover:text-indigo-700"
            >
              + Create your first SKU
            </button>
          </div>
        ) : stockSummary.length === 0 && loadError ? (
          <div className="py-12 text-center text-xs text-slate-500">
            Waiting for inventory data to reconnect...
          </div>
        ) : filteredStock.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <p className="text-sm font-medium text-slate-500">No products match &quot;{searchQuery}&quot;</p>
            <button
              onClick={() => setSearchQuery('')}
              className="mt-2 text-xs text-indigo-600 hover:underline"
            >
              Clear search filter
            </button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/50">
                    <th className="text-left text-xs font-medium text-slate-500 uppercase tracking-wider p-4 pb-3">
                      Model / Item Name
                    </th>
                    <th className="text-left text-xs font-medium text-slate-500 uppercase tracking-wider p-4 pb-3">
                      SKU
                    </th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase tracking-wider p-4 pb-3">
                      In Warehouse
                    </th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase tracking-wider p-4 pb-3">
                      Sent to Branches
                    </th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase tracking-wider p-4 pb-3">
                      Pending Serials
                    </th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase tracking-wider p-4 pb-3">
                      Warehouse Available
                    </th>
                    <th className="text-center text-xs font-medium text-slate-500 uppercase tracking-wider p-4 pb-3">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {paginatedStock.map((item) => {
                    const availableCount = (item as any).total_available ?? (item.in_warehouse + item.pending_serial);
                    return (
                      <tr
                        key={item.sku}
                        className="hover:bg-slate-50/70 transition-colors"
                      >
                        <td className="p-4">
                          <div className="flex items-center gap-3">
                            {item.image_url ? (
                              <div className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200/80 p-1 flex items-center justify-center shrink-0 overflow-hidden">
                                <img
                                  src={item.image_url}
                                  alt={item.model_name}
                                  loading="lazy"
                                  decoding="async"
                                  className="w-full h-full object-contain"
                                />
                              </div>
                            ) : (
                              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                                <Boxes className="w-4 h-4" />
                              </div>
                            )}
                            <div>
                              <Link
                                href={`/inventory/${encodeURIComponent(item.sku)}`}
                                className="text-sm font-semibold text-slate-800 hover:text-indigo-600 transition-colors"
                              >
                                {item.model_name}
                              </Link>
                            </div>
                          </div>
                        </td>
                        <td className="p-4">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-full bg-slate-100 text-slate-700 font-mono">
                            <Barcode className="w-3.5 h-3.5" />
                            {item.sku}
                          </span>
                        </td>
                        <td className="p-4 text-center">
                          <span className="text-sm font-semibold text-slate-700">
                            {item.in_warehouse}
                          </span>
                        </td>
                        <td className="p-4 text-center">
                          <span className="text-sm font-semibold text-slate-700">
                            {item.in_branch}
                          </span>
                        </td>
                        <td className="p-4 text-center">
                          <span
                            className={`text-sm font-semibold ${
                              item.pending_serial > 0
                                ? 'text-amber-600'
                                : 'text-slate-400'
                            }`}
                          >
                            {item.pending_serial}
                          </span>
                        </td>
                        <td className="p-4 text-center">
                          <span className="text-sm font-bold text-slate-900">
                            {availableCount}
                          </span>
                        </td>
                        <td className="p-4 text-center">
                          <Link
                            href={`/inventory/${encodeURIComponent(item.sku)}`}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-indigo-600 bg-indigo-50 hover:bg-indigo-100 rounded-lg transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View Details
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* ── 10-Item Pagination Controls ───────────────────────── */}
            <div className="px-5 py-3 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50/50">
              <span className="text-xs text-slate-500 font-medium">
                Showing{' '}
                <strong className="text-slate-800">
                  {Math.min(
                    (currentPage - 1) * ITEMS_PER_PAGE + 1,
                    filteredStock.length
                  )}
                </strong>{' '}
                to{' '}
                <strong className="text-slate-800">
                  {Math.min(
                    currentPage * ITEMS_PER_PAGE,
                    filteredStock.length
                  )}
                </strong>{' '}
                of <strong className="text-slate-800">{filteredStock.length}</strong> SKUs
              </span>

              <div className="flex items-center gap-1">
                <button
                  onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
                  disabled={currentPage === 1}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white transition-colors flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Previous
                </button>

                <span className="px-3 py-1 text-xs font-semibold text-slate-700">
                  Page {currentPage} of {totalPages}
                </span>

                <button
                  onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
                  disabled={currentPage === totalPages}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white transition-colors flex items-center gap-1"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ── Add Product Modal ───────────────────────────────────────── */}
      {isAddOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-hidden border border-slate-100">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Create New Product SKU</h2>
              <button
                onClick={() => setIsAddOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateProduct} className="p-6 space-y-4">
              {error && (
                <div className="p-3 text-xs bg-red-50 text-red-600 rounded-xl border border-red-100">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    SKU Code *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. PS-2000W"
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 uppercase font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Model Name *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Bluetti AC200P"
                    value={modelName}
                    onChange={(e) => setModelName(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  placeholder="e.g. 2000Wh/2000W Portable Power Station"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Low Stock Alert Limit
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={lowStockThreshold}
                    onChange={(e) => setLowStockThreshold(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Custom Barcode
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. EAN / UPC code"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Device Image URL
                </label>
                <div className="relative">
                  <ImageIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="url"
                    placeholder="https://example.com/power-station.png"
                    value={imageUrl}
                    onChange={(e) => setImageUrl(e.target.value)}
                    className="w-full pl-10 pr-3.5 py-2 text-sm rounded-xl border border-slate-200 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end gap-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsAddOpen(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isPending}
                  className="px-4 py-2 text-sm font-medium bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 transition-colors shadow-sm disabled:opacity-50 inline-flex items-center gap-2"
                >
                  {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                  Create Product
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
