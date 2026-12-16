'use client';

// ============================================================
// PSMI System — SKU Detail Interactive Client Component
// ============================================================

import { useState, useTransition, useRef, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowUpRight,
  Barcode,
  Boxes,
  Package,
  Truck,
  ShoppingCart,
  AlertTriangle,
  MapPin,
  Edit,
  ScanLine,
  Copy,
  Clock,
  Search,
  ChevronLeft,
  ChevronRight,
  Check,
  X,
  Loader2,
  Image as ImageIcon,
} from 'lucide-react';
import { Product, UnitStatus } from '@/lib/types/database';
import { updateProduct } from '@/actions/products';
import type { SoldUnitSaleLink } from '@/actions/inventory';
import { useUser } from '@/app/(dashboard)/components/user-context';
import { LoadErrorBanner } from '@/app/(dashboard)/components/load-error-banner';
import { fetchReadJson } from '@/lib/utils/client-read-cache';

type UnitItem = {
  serial_number: string;
  sku: string;
  status: UnitStatus;
  location_id: string;
  upload_date: string;
  locations?: { name: string; type: string };
};

const ITEMS_PER_PAGE = 10;

// ── SVG Barcode Generator ─────────────────────────────────────
function SvgBarcode({ value, label }: { value: string; label?: string }) {
  const bars: { x: number; w: number }[] = [];
  let x = 0;

  // Start guard
  bars.push({ x, w: 2 }); x += 3;
  bars.push({ x, w: 2 }); x += 3;
  bars.push({ x, w: 2 }); x += 4;

  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const w1 = (code % 3) + 1;
    const g1 = ((code >> 2) % 2) + 1;
    const w2 = ((code >> 4) % 3) + 1;
    const g2 = ((code >> 1) % 2) + 1;

    bars.push({ x, w: w1 });
    x += w1 + g1;
    bars.push({ x, w: w2 });
    x += w2 + g2;
  }

  // End guard
  bars.push({ x, w: 2 }); x += 3;
  bars.push({ x, w: 2 }); x += 3;
  bars.push({ x, w: 2 }); x += 2;

  const totalWidth = x;
  const height = 60;

  return (
    <div className="flex flex-col items-center gap-2">
      <svg
        viewBox={`0 0 ${totalWidth} ${height}`}
        className="w-full max-w-[220px] h-auto"
        preserveAspectRatio="xMidYMid meet"
      >
        {bars.map((bar, i) => (
          <rect
            key={i}
            x={bar.x}
            y={0}
            width={bar.w}
            height={height}
            fill="#1e293b"
            rx={0.3}
          />
        ))}
      </svg>
      <div className="text-center">
        <p className="text-xs font-mono text-slate-800 font-semibold tracking-wider">
          {label || value}
        </p>
      </div>
    </div>
  );
}

// ── Status Config ─────────────────────────────────────────────
const statusConfig: Record<
  UnitStatus,
  { label: string; bgClass: string; textClass: string; icon: React.ElementType }
> = {
  IN_WAREHOUSE: {
    label: 'In Warehouse',
    bgClass: 'bg-emerald-100',
    textClass: 'text-emerald-700',
    icon: Boxes,
  },
  RESERVED: {
    label: 'Reserved',
    bgClass: 'bg-amber-100',
    textClass: 'text-amber-700',
    icon: Package,
  },
  IN_TRANSIT: {
    label: 'In Transit',
    bgClass: 'bg-blue-100',
    textClass: 'text-blue-700',
    icon: Truck,
  },
  IN_BRANCH: {
    label: 'Sent to Branch',
    bgClass: 'bg-violet-100',
    textClass: 'text-violet-700',
    icon: MapPin,
  },
  SOLD: {
    label: 'Sold',
    bgClass: 'bg-teal-100',
    textClass: 'text-teal-700',
    icon: ShoppingCart,
  },
  DAMAGED_REPAIR: {
    label: 'Damaged / Repair',
    bgClass: 'bg-red-100',
    textClass: 'text-red-700',
    icon: AlertTriangle,
  },
  PENDING_SERIAL: {
    label: 'Pending Serial',
    bgClass: 'bg-orange-100',
    textClass: 'text-orange-700',
    icon: Clock,
  },
  REPOSSESSED: {
    label: 'Repossessed',
    bgClass: 'bg-purple-100',
    textClass: 'text-purple-700',
    icon: AlertTriangle,
  },
};

export default function SkuDetailClient({
  initialProduct,
  initialUnits,
  initialTotalMatching,
  initialStatusBreakdown,
  initialSoldSalesMap = {},
  initialSearchSn = '',
  initialError = null,
}: {
  initialProduct: Product;
  initialUnits: UnitItem[];
  initialTotalMatching?: number;
  initialStatusBreakdown?: Record<UnitStatus, number>;
  initialSoldSalesMap?: Record<string, SoldUnitSaleLink>;
  initialSearchSn?: string;
  initialError?: string | null;
}) {
  const router = useRouter();
  const { isViewer } = useUser();
  const [product, setProduct] = useState<Product>(initialProduct);
  const [units, setUnits] = useState<UnitItem[]>(initialUnits);
  const [totalMatching, setTotalMatching] = useState<number>(
    initialTotalMatching ?? initialUnits.length
  );
  const [statusBreakdown, setStatusBreakdown] = useState<Record<UnitStatus, number>>(() => {
    if (initialStatusBreakdown) return initialStatusBreakdown;
    const b: Record<UnitStatus, number> = {
      IN_WAREHOUSE: 0,
      RESERVED: 0,
      IN_TRANSIT: 0,
      IN_BRANCH: 0,
      SOLD: 0,
      DAMAGED_REPAIR: 0,
      PENDING_SERIAL: 0,
      REPOSSESSED: 0,
    };
    for (const u of initialUnits) {
      b[u.status as UnitStatus]++;
    }
    return b;
  });
  const [soldSalesMap, setSoldSalesMap] = useState<Record<string, SoldUnitSaleLink>>(
    initialSoldSalesMap
  );
  const [tableLoading, setTableLoading] = useState(false);
  const [tableError, setTableError] = useState<string | null>(initialError);
  const tableSectionRef = useRef<HTMLDivElement>(null);
  const isFirstFetchRef = useRef(true);

  // Edit Modal state
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [modelName, setModelName] = useState(product.model_name);
  const [description, setDescription] = useState(product.description || '');
  const [lowStockThreshold, setLowStockThreshold] = useState(String(product.low_stock_threshold));
  const [barcode, setBarcode] = useState(product.barcode || '');
  const [imageUrl, setImageUrl] = useState(product.image_url || '');
  const [editError, setEditError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Copy indicator state
  const [copiedSn, setCopiedSn] = useState<string | null>(null);

  const initialMatchedUnit = initialSearchSn
    ? initialUnits.find((u) => u.serial_number.toLowerCase() === initialSearchSn.toLowerCase())
    : undefined;

  // Serial Numbers Table Filter & Pagination
  const [searchQuery, setSearchQuery] = useState(initialSearchSn);
  const [debouncedSearch, setDebouncedSearch] = useState(initialSearchSn);
  const [statusFilter, setStatusFilter] = useState<string>(() => {
    if (initialMatchedUnit?.status === 'SOLD') return 'SOLD';
    if (initialSearchSn) return 'ALL';
    return 'ACTIVE';
  });
  const [currentPage, setCurrentPage] = useState(1);

  // Image load error fallback state
  const [imageLoadError, setImageLoadError] = useState(false);

  // Debounce serial search input before querying server
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Fetch current page from server whenever filter, search, or page changes
  const loadPage = async (opts?: { bypassCache?: boolean }) => {
    setTableLoading(true);
    setTableError(null);
    try {
      const qs = new URLSearchParams({
        status: statusFilter,
        search: debouncedSearch,
        page: String(currentPage),
        pageSize: String(ITEMS_PER_PAGE),
      });
      const res = await fetchReadJson<{
        units: UnitItem[];
        totalMatching: number;
        statusBreakdown: Record<UnitStatus, number>;
        soldSalesMap: Record<string, SoldUnitSaleLink>;
        error: string | null;
      }>(`/api/read/inventory/${encodeURIComponent(product.sku)}?${qs.toString()}`, {
        bypassCache: opts?.bypassCache,
      });
      if (res.error) {
        setTableError(res.error);
      } else {
        setUnits(res.units || []);
        setTotalMatching(res.totalMatching ?? 0);
        if (res.statusBreakdown) setStatusBreakdown(res.statusBreakdown);
        setSoldSalesMap(res.soldSalesMap || {});
      }
    } catch (err: any) {
      setTableError(err?.message || 'Unable to load serial numbers.');
    } finally {
      setTableLoading(false);
    }
  };

  useEffect(() => {
    if (isFirstFetchRef.current) {
      isFirstFetchRef.current = false;
      return;
    }
    loadPage();
  }, [product.sku, statusFilter, debouncedSearch, currentPage]);

  // Scroll to the serials table when deep-linked from Global Search (?sn=...)
  useEffect(() => {
    if (initialSearchSn && tableSectionRef.current) {
      tableSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [initialSearchSn]);

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedSn(text);
    setTimeout(() => setCopiedSn(null), 2000);
  };

  const handleStatusCardClick = (status: UnitStatus) => {
    setStatusFilter((prev) => (prev === status ? 'ACTIVE' : status));
    setCurrentPage(1);
    tableSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handleSaveProduct = (e: React.FormEvent) => {
    e.preventDefault();
    setEditError(null);

    startTransition(async () => {
      const res = await updateProduct(product.sku, {
        model_name: modelName,
        description,
        low_stock_threshold: parseInt(lowStockThreshold, 10) || 10,
        barcode,
        image_url: imageUrl,
      });

      if (res.error) {
        setEditError(res.error);
      } else if (res.data) {
        setProduct(res.data);
        setImageLoadError(false);
        setIsEditOpen(false);
        router.refresh();
      }
    });
  };

  // Server-paginated totals & slice metadata
  const totalUnitsAll = Object.values(statusBreakdown).reduce((sum, n) => sum + (n || 0), 0);
  const totalPages = Math.ceil(totalMatching / ITEMS_PER_PAGE) || 1;
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
  const paginatedUnits = units;

  // Main Warehouse on-hand stock = IN_WAREHOUSE + PENDING_SERIAL (dispatched branch stock tracked separately)
  const warehouseStock = statusBreakdown.IN_WAREHOUSE + statusBreakdown.PENDING_SERIAL;
  const dispatchedCount = statusBreakdown.IN_BRANCH;
  const totalStock = warehouseStock;
  const soldCount = statusBreakdown.SOLD;
  const barcodeValue = product.barcode || product.sku;

  // Bounded pagination buttons (prevents overflow on SKUs with many units)
  const visiblePageNumbers = (() => {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
    const pages = new Set<number>([1, totalPages, currentPage]);
    if (currentPage > 1) pages.add(currentPage - 1);
    if (currentPage < totalPages) pages.add(currentPage + 1);
    return Array.from(pages).sort((a, b) => a - b);
  })();

  return (
    <div className="space-y-6 animate-fade-in">
      {/* ── Back Navigation ──────────────────────────────────── */}
      <div>
        <Link
          href="/inventory"
          className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-indigo-600 transition-colors group"
        >
          <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
          Back to Inventory
        </Link>
      </div>

      {/* ── Header ───────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            {product.model_name}
          </h1>
          <div className="flex items-center gap-3 mt-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-full bg-slate-100 text-slate-600 font-mono">
              <Barcode className="w-3.5 h-3.5" />
              {product.sku}
            </span>
            <span className="text-sm text-slate-600 tabular-nums">
              {totalStock} in warehouse
              {dispatchedCount > 0 ? ` · ${dispatchedCount} sent to branches` : ''}
              {soldCount > 0 ? ` · ${soldCount} sold` : ''}
            </span>
          </div>
        </div>

        {/* Actions */}
        {!isViewer && (
          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              onClick={() => setIsEditOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-white border border-slate-200 rounded-xl text-slate-700 hover:bg-slate-50 transition-colors shadow-sm cursor-pointer"
            >
              <Edit className="w-4 h-4 text-indigo-600" />
              Edit Product
            </button>
            <Link
              href={`/outbound?sku=${encodeURIComponent(product.sku)}`}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-indigo-600 rounded-xl text-white hover:bg-indigo-700 transition-colors shadow-sm shadow-indigo-200"
            >
              <ScanLine className="w-4 h-4" />
              Scan Outbound
            </Link>
          </div>
        )}
      </div>

      {/* ── Main Grid ────────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Product Specifications & Status Breakdown */}
        <div className="lg:col-span-2 space-y-6">
          {/* Product Specs */}
          <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-800">
                Product Specifications
              </h2>
              {!isViewer && (
                <button
                  onClick={() => setIsEditOpen(true)}
                  className="text-xs text-indigo-600 hover:text-indigo-700 font-medium"
                >
                  Edit details
                </button>
              )}
            </div>
            <div className="divide-y divide-slate-50">
              <div className="flex items-center justify-between p-4 hover:bg-slate-50/50 transition-colors">
                <span className="text-sm text-slate-500 font-medium">SKU</span>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-800 font-mono">
                    {product.sku}
                  </span>
                  <button
                    onClick={() => handleCopy(product.sku)}
                    className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-600 transition-colors"
                    title="Copy SKU"
                  >
                    {copiedSn === product.sku ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {product.barcode && (
                <div className="flex items-center justify-between p-4 hover:bg-slate-50/50 transition-colors">
                  <span className="text-sm text-slate-500 font-medium">Custom Barcode</span>
                  <span className="text-sm font-semibold text-slate-800 font-mono">
                    {product.barcode}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between p-4 hover:bg-slate-50/50 transition-colors">
                <span className="text-sm text-slate-500 font-medium">Model Name</span>
                <span className="text-sm font-semibold text-slate-800">
                  {product.model_name}
                </span>
              </div>

              <div className="flex items-center justify-between p-4 hover:bg-slate-50/50 transition-colors">
                <span className="text-sm text-slate-500 font-medium">Description</span>
                <span className="text-sm text-slate-700 max-w-xs text-right">
                  {product.description || '—'}
                </span>
              </div>

              <div className="flex items-center justify-between p-4 hover:bg-slate-50/50 transition-colors">
                <span className="text-sm text-slate-500 font-medium">Total in Stock</span>
                <span className="text-sm font-bold text-slate-900">{totalStock}</span>
              </div>

              <div className="flex items-center justify-between p-4 hover:bg-slate-50/50 transition-colors">
                <span className="text-sm text-slate-500 font-medium">Low Stock Threshold</span>
                <span
                  className={`text-sm font-semibold ${
                    totalStock < product.low_stock_threshold
                      ? 'text-amber-600'
                      : 'text-slate-800'
                  }`}
                >
                  {product.low_stock_threshold}
                </span>
              </div>
            </div>
          </div>

          {/* Status Breakdown Grid (Clickable Cards Filter the Table Below) */}
          <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] p-5">
            <div className="flex items-center justify-between gap-2 mb-4">
              <h2 className="text-base font-semibold text-slate-800">
                Status Breakdown
              </h2>
              <div className="flex items-center gap-3 text-xs">
                <span className="text-slate-500">
                  Click any status to filter serials
                </span>
                <Link
                  href="/shs"
                  className="text-indigo-600 hover:text-indigo-700 font-medium inline-flex items-center gap-0.5"
                >
                  Live branch stock in SHS
                  <ArrowUpRight className="w-3 h-3" />
                </Link>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {(Object.entries(statusBreakdown) as [UnitStatus, number][])
                .filter(([status, count]) => status !== 'IN_TRANSIT' || count > 0)
                .map(([status, count]) => {
                  const cfg = statusConfig[status];
                  const IconComponent = cfg.icon;
                  const isActive = statusFilter === status;
                  const isSoldCard = status === 'SOLD';
                  return (
                    <button
                      key={status}
                      type="button"
                      onClick={() => handleStatusCardClick(status)}
                      aria-pressed={isActive}
                      className={`flex items-center gap-3 p-3 rounded-xl text-left transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                        isActive
                          ? isSoldCard
                            ? 'bg-teal-50 ring-2 ring-teal-500 shadow-xs'
                            : 'bg-indigo-50/70 ring-2 ring-indigo-500 shadow-xs'
                          : 'bg-slate-50/80 hover:bg-slate-100/80'
                      }`}
                    >
                      <div className={`p-2 rounded-lg shrink-0 ${cfg.bgClass}`}>
                        <IconComponent className={`w-4 h-4 ${cfg.textClass}`} />
                      </div>
                      <div className="min-w-0">
                        <p
                          className={`text-lg font-bold tabular-nums leading-tight ${
                            isActive
                              ? isSoldCard
                                ? 'text-teal-950'
                                : 'text-indigo-950'
                              : 'text-slate-900'
                          }`}
                        >
                          {count}
                        </p>
                        <p
                          className={`text-xs truncate ${
                            isActive
                              ? isSoldCard
                                ? 'text-teal-800 font-semibold'
                                : 'text-indigo-800 font-semibold'
                              : 'text-slate-600'
                          }`}
                        >
                          {cfg.label}
                        </p>
                      </div>
                    </button>
                  );
                })}
            </div>
          </div>
        </div>

        {/* Right Column: Product Barcode & Device Image */}
        <div className="space-y-6">
          {/* Barcode Card */}
          <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] p-6">
            <h2 className="text-base font-semibold text-slate-800 mb-4 text-center">
              Product Barcode
            </h2>
            <SvgBarcode value={barcodeValue} label={`SKU: ${product.sku}`} />
          </div>

          {/* Product Visual Card */}
          <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] overflow-hidden">
            <div className="aspect-square bg-gradient-to-br from-slate-50 to-slate-100 flex items-center justify-center p-6 relative">
              {product.image_url && !imageLoadError ? (
                <img
                  src={product.image_url}
                  alt={product.model_name}
                  loading="eager"
                  decoding="async"
                  onError={() => setImageLoadError(true)}
                  className="w-full h-full object-contain max-h-[260px] drop-shadow-sm"
                />
              ) : (
                /* Fallback SVG Illustration */
                <div className="relative w-full max-w-[180px]">
                  <svg viewBox="0 0 200 200" className="w-full h-auto">
                    <rect x="30" y="50" width="140" height="100" rx="12" fill="#e2e8f0" stroke="#cbd5e1" strokeWidth="2" />
                    <rect x="70" y="35" width="60" height="20" rx="6" fill="#e2e8f0" stroke="#cbd5e1" strokeWidth="2" />
                    <rect x="50" y="70" width="25" height="60" rx="4" fill="#6366f1" opacity="0.9" />
                    <rect x="85" y="80" width="25" height="50" rx="4" fill="#6366f1" opacity="0.65" />
                    <rect x="120" y="90" width="25" height="40" rx="4" fill="#6366f1" opacity="0.4" />
                    <circle cx="100" cy="170" r="8" fill="#22c55e" opacity="0.8" />
                  </svg>
                </div>
              )}
            </div>
            <div className="p-4 text-center border-t border-slate-100">
              <p className="text-sm font-medium text-slate-700">{product.model_name}</p>
              <p className="text-xs text-slate-400 mt-0.5 font-mono">SKU: {product.sku}</p>
            </div>
          </div>
        </div>
      </div>

      {/* ── Serial Numbers Inventory Table ──────────────────── */}
      <div
        ref={tableSectionRef}
        className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] overflow-hidden"
      >
        {/* Table Header Controls */}
        <div className="p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-800 flex items-center gap-2">
              <span>Serial Numbers Inventory ({totalMatching.toLocaleString()})</span>
              {tableLoading && <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin" />}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Every individual physical unit tracked for this SKU
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Search Input */}
            <div className="relative flex-1 sm:w-64">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search serial, customer, ref..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full pl-9 pr-8 py-2 text-xs rounded-xl border border-slate-200 text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear serial search"
                  onClick={() => {
                    setSearchQuery('');
                    setCurrentPage(1);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Status Filter */}
            <div className="relative">
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setCurrentPage(1);
                }}
                aria-label="Filter units by status"
                className="pl-3 pr-8 py-2 text-xs rounded-xl border border-slate-200 bg-white font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 cursor-pointer"
              >
                <option value="ACTIVE">Active Stock ({totalStock})</option>
                <option value="ALL">All Units ({totalUnitsAll})</option>
                <option value="IN_WAREHOUSE">In Warehouse ({statusBreakdown.IN_WAREHOUSE})</option>
                <option value="RESERVED">Reserved ({statusBreakdown.RESERVED})</option>
                <option value="IN_BRANCH">In Branch ({statusBreakdown.IN_BRANCH})</option>
                <option value="SOLD">Sold ({statusBreakdown.SOLD})</option>
                <option value="DAMAGED_REPAIR">Damaged ({statusBreakdown.DAMAGED_REPAIR})</option>
                <option value="PENDING_SERIAL">Pending Serial ({statusBreakdown.PENDING_SERIAL})</option>
                <option value="REPOSSESSED">Repossessed ({statusBreakdown.REPOSSESSED})</option>
              </select>
            </div>
          </div>
        </div>

        {tableError && (
          <div className="p-4 border-b border-slate-100">
            <LoadErrorBanner
              title="Could not load serial numbers"
              message={tableError}
              autoRetryOnce={false}
              onRetry={() => loadPage({ bypassCache: true })}
            />
          </div>
        )}

        {/* Data Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-100 text-slate-600 font-semibold uppercase tracking-wider">
                <th className="py-3 px-4">#</th>
                <th className="py-3 px-4">Serial Number</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Location / Buyer</th>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4 text-right">Age / Sale</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedUnits.length > 0 ? (
                paginatedUnits.map((unit, index) => {
                  const cfg = statusConfig[unit.status as UnitStatus] || statusConfig.IN_WAREHOUSE;
                  const globalIndex = startIndex + index + 1;
                  const isSold = unit.status === 'SOLD';
                  const saleInfo = isSold ? soldSalesMap[unit.serial_number] : undefined;
                  const isHighlighted =
                    Boolean(initialSearchSn) &&
                    unit.serial_number.toLowerCase() === initialSearchSn.toLowerCase();

                  const ageDays = Math.max(0, Math.floor((Date.now() - new Date(unit.upload_date).getTime()) / (1000 * 60 * 60 * 24)));
                  const fifoBadge =
                    ageDays > 90
                      ? { label: `${ageDays}d (Alert)`, color: 'bg-rose-50 text-rose-700 border-rose-200' }
                      : ageDays > 30
                      ? { label: `${ageDays}d`, color: 'bg-amber-50 text-amber-800 border-amber-200' }
                      : { label: `${ageDays}d`, color: 'bg-emerald-50 text-emerald-700 border-emerald-200' };

                  const fallbackSaleHref = `/sales?sn=${encodeURIComponent(unit.serial_number)}`;

                  return (
                    <tr
                      key={unit.serial_number}
                      className={`transition-colors ${
                        isHighlighted
                          ? 'bg-indigo-50/50 hover:bg-indigo-50/70'
                          : 'hover:bg-slate-50/60'
                      }`}
                    >
                      <td className="py-3 px-4 text-slate-500 font-mono tabular-nums">{globalIndex}</td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2 font-mono font-medium text-slate-900">
                          <span>{unit.serial_number}</span>
                          {isHighlighted && (
                            <span className="font-sans text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800">
                              Matched
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleCopy(unit.serial_number)}
                            className="p-1 text-slate-500 hover:text-slate-800 rounded transition-colors cursor-pointer"
                            title="Copy Serial Number"
                          >
                            {copiedSn === unit.serial_number ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${cfg.bgClass} ${cfg.textClass}`}>
                          {cfg.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-700 font-medium">
                        {isSold && saleInfo?.customerName ? (
                          <div>
                            <div className="text-slate-900 font-semibold">{saleInfo.customerName}</div>
                            {saleInfo.referenceNo && (
                              <div className="text-[11px] font-mono text-slate-500">
                                {saleInfo.referenceNo}
                              </div>
                            )}
                          </div>
                        ) : (
                          unit.locations?.name || 'Main Warehouse'
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600 font-mono tabular-nums">
                        {new Date(
                          isSold && saleInfo?.soldAt ? saleInfo.soldAt : unit.upload_date
                        ).toLocaleDateString('en-GB', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {isSold ? (
                          <Link
                            href={saleInfo?.saleHref || fallbackSaleHref}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-teal-50 hover:bg-teal-700 text-teal-800 hover:text-white border border-teal-200 hover:border-teal-700 transition-colors duration-150"
                          >
                            <span>View Sale</span>
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </Link>
                        ) : (
                          <span className={`inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-full border tabular-nums ${fifoBadge.color}`}>
                            {fifoBadge.label}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500">
                    No serial numbers found matching filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {totalMatching > 0 && (
          <div className="p-4 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
            <div className="tabular-nums">
              Showing <span className="font-semibold text-slate-900">{startIndex + 1}</span> to{' '}
              <span className="font-semibold text-slate-900">
                {Math.min(startIndex + ITEMS_PER_PAGE, totalMatching)}
              </span>{' '}
              of <span className="font-semibold text-slate-900">{totalMatching.toLocaleString()}</span> serials
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage((prev) => Math.max(prev - 1, 1))}
                className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                title="Previous Page"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              {visiblePageNumbers.map((page, idx) => {
                const prevPage = visiblePageNumbers[idx - 1];
                const showGap = prevPage !== undefined && page - prevPage > 1;
                return (
                  <span key={page} className="inline-flex items-center gap-1">
                    {showGap && <span className="px-1.5 text-slate-500">…</span>}
                    <button
                      type="button"
                      onClick={() => setCurrentPage(page)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer tabular-nums ${
                        currentPage === page
                          ? 'bg-indigo-600 text-white font-bold shadow-sm'
                          : 'text-slate-600 border border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {page}
                    </button>
                  </span>
                );
              })}

              <button
                type="button"
                disabled={currentPage === totalPages}
                onClick={() => setCurrentPage((prev) => Math.min(prev + 1, totalPages))}
                className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                title="Next Page"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── Edit Product Modal ────────────────────────────────────────── */}
      {isEditOpen && !isViewer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-hidden border border-slate-100">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Edit Product — {product.sku}</h2>
              <button
                onClick={() => setIsEditOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="p-6 space-y-4">
              {editError && (
                <div className="p-3 text-xs bg-red-50 text-red-600 rounded-xl border border-red-100">
                  {editError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Model Name *
                </label>
                <input
                  type="text"
                  required
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Low Stock Threshold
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
                    className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Product Image URL
                </label>
                <div className="relative">
                  <ImageIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="url"
                    placeholder="https://example.com/device-photo.png"
                    value={imageUrl}
                    onChange={(e) => setImageUrl(e.target.value)}
                    className="w-full pl-10 pr-3.5 py-2 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 font-mono text-xs"
                  />
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  Provide a direct web image URL to display photo of the device.
                </p>
              </div>

              <div className="pt-4 flex items-center justify-end gap-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsEditOpen(false)}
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
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
