'use client';

// ============================================================
// PSMI System — Settings & Administration Control Panel
// ============================================================
// Card-Based Navigation Architecture with Breadcrumb UX
// Supports editing SKU descriptions, Location Names, Types & Addresses.
// ============================================================

import { useState, useEffect, useTransition } from 'react';
import {
  Settings,
  MapPin,
  Barcode,
  User,
  ShieldCheck,
  Plus,
  Trash2,
  Edit2,
  Check,
  X,
  Loader2,
  AlertTriangle,
  Mail,
  Users,
  Building2,
  ChevronLeft,
  ChevronRight,
  ArrowRight,
  Sparkles,
  Ban,
  Search,
  Upload,
  ShieldAlert,
  Copy,
  ExternalLink,
  Clock,
  UserCheck,
  UserX,
} from 'lucide-react';
import Link from 'next/link';
import { createProduct, updateProduct, deleteProduct, listProducts, bulkUpdatePrices } from '@/actions/products';
import { createLocation, updateLocation, listLocations } from '@/actions/locations';
import { listUsers, updateUserRole, assignUserLocation, updateUserRoleAndLocation, inviteUser, approveUser, rejectUser } from '@/actions/users';
import { getSession } from '@/actions/auth';
import { listInboundTransactions, deleteInboundTransaction } from '@/actions/inbound';
import { UserRole, ProductCategory } from '@/lib/types/database';
import { formatNaira } from '@/lib/utils/currency';

import ComboboxSelect from '../components/combobox-select';
import ConfirmModal from '../components/confirm-modal';
import InboundDeleteBlockedModal from '../components/inbound-delete-blocked-modal';

type Product = {
  sku: string;
  model_name: string;
  description: string | null;
  low_stock_threshold: number;
  is_serialized: boolean;
  category_badge: ProductCategory;
  barcode?: string | null;
  model_group?: string | null;
  cost_price?: number | null;
  retail_price?: number | null;
  created_at: string;
};

type Location = {
  id: string;
  name: string;
  type: string;
  address: string | null;
  created_at: string;
};

type UserProfile = {
  id: string;
  full_name: string;
  role: string;
  location_id: string | null;
  created_at: string;
  location_name?: string;
  email?: string;
  is_approved?: boolean;
};

const ITEMS_PER_PAGE = 10;

// ── SKU Management Section ────────────────────────────────────
function SkuSection({ isAdmin }: { isAdmin: boolean }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [sku, setSku] = useState('');
  const [modelName, setModelName] = useState('');
  const [description, setDescription] = useState('');
  const [threshold, setThreshold] = useState('10');
  const [isSerialized, setIsSerialized] = useState(true);
  const [categoryBadge, setCategoryBadge] = useState<ProductCategory>('POWER_STATION');
  const [modelGroup, setModelGroup] = useState('');
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [editingSku, setEditingSku] = useState<string | null>(null);
  const [editModelName, setEditModelName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editThreshold, setEditThreshold] = useState('');
  const [editCategoryBadge, setEditCategoryBadge] = useState<ProductCategory>('POWER_STATION');
  const [editModelGroup, setEditModelGroup] = useState('');
  const [editRetailPrice, setEditRetailPrice] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [retailPrice, setRetailPrice] = useState('');

  // Import Prices state
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<any>(null);
  const [importResult, setImportResult] = useState<{ updated: number; skipped: { sku: string; reason: string }[]; errors: string[] } | null>(null);
  const [importing, startImporting] = useTransition();

  // Distinct model groups from existing products
  const existingModelGroups = [...new Set(products.map((p) => p.model_group).filter(Boolean))] as string[];

  async function loadProducts() {
    const result = await listProducts();
    setProducts((result.data || []) as any);
  }

  useEffect(() => {
    loadProducts();
  }, []);

  const filteredProducts = products.filter((p) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (
      p.sku.toLowerCase().includes(q) ||
      p.model_name.toLowerCase().includes(q) ||
      (p.description && p.description.toLowerCase().includes(q))
    );
  });

  const totalPages = Math.ceil(filteredProducts.length / ITEMS_PER_PAGE) || 1;
  const paginatedProducts = filteredProducts.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE
  );

  const [showCreateConfirm, setShowCreateConfirm] = useState(false);
  const [showImportConfirm, setShowImportConfirm] = useState(false);

  function handleCreatePreSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!sku.trim()) { setError('SKU code is required'); return; }
    if (!modelName.trim()) { setError('Model name is required'); return; }
    setShowCreateConfirm(true);
  }

  function handleConfirmedCreate() {
    startTransition(async () => {
      const result = await createProduct({
        sku: sku.trim(),
        model_name: modelName.trim(),
        description: description || undefined,
        low_stock_threshold: parseInt(threshold, 10) || 10,
        is_serialized: isSerialized,
        category_badge: categoryBadge,
        model_group: modelGroup || undefined,
        retail_price: retailPrice ? parseFloat(retailPrice) : undefined,
      });
      if (result.error) {
        setError(result.error);
        setShowCreateConfirm(false);
        return;
      }
      setSku('');
      setModelName('');
      setDescription('');
      setThreshold('10');
      setIsSerialized(true);
      setCategoryBadge('POWER_STATION');
      setModelGroup('');
      setRetailPrice('');
      setShowForm(false);
      setShowCreateConfirm(false);
      await loadProducts();
    });
  }

  function handleConfirmedImport() {
    const matched = importPreview?.rows.filter((r: any) => r.matched) || [];
    if (matched.length === 0) return;
    startImporting(async () => {
      const updates = matched.flatMap((r: any) => {
        const skus: string[] = r.targetSkus && r.targetSkus.length > 0 ? r.targetSkus : [r.sku];
        return skus.map((sku) => ({
          sku,
          retail_price: r.retail_price,
          cost_price: r.cost_price,
        }));
      });
      const result = await bulkUpdatePrices(updates);
      setImportResult(result);
      setShowImportConfirm(false);
      if (result.updated > 0) await loadProducts();
    });
  }

  function handleEdit(p: Product) {
    setEditingSku(p.sku);
    setEditModelName(p.model_name);
    setEditDescription(p.description || '');
    setEditThreshold(String(p.low_stock_threshold));
    setEditCategoryBadge(p.category_badge || 'POWER_STATION');
    setEditModelGroup(p.model_group || '');
    setEditRetailPrice(p.retail_price != null ? String(p.retail_price) : '');
  }

  function handleSaveEdit(skuToEdit: string) {
    startTransition(async () => {
      await updateProduct(skuToEdit, {
        model_name: editModelName,
        description: editDescription,
        low_stock_threshold: parseInt(editThreshold, 10) || 10,
        category_badge: editCategoryBadge,
        model_group: editModelGroup || null,
        retail_price: editRetailPrice ? parseFloat(editRetailPrice) : null,
      });
      setEditingSku(null);
      await loadProducts();
    });
  }

  function handleDelete(skuToDelete: string) {
    startTransition(async () => {
      const result = await deleteProduct(skuToDelete);
      if (result.error) {
        setError(result.error);
        setDeleteConfirm(null);
        return;
      }
      setDeleteConfirm(null);
      await loadProducts();
    });
  }

  return (
    <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] overflow-hidden border border-slate-100">
      <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
            <Barcode className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-800">
              Product SKU Catalogue
            </h2>
            <p className="text-xs text-slate-400">
              {products.length} product SKU(s) catalogued
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Filter SKU or model..."
              className="pl-8 pr-7 py-1.5 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30 w-40 sm:w-56"
            />
            {searchQuery && (
              <button
                onClick={() => {
                  setSearchQuery('');
                  setCurrentPage(1);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
          {isAdmin && (
            <button
              onClick={() => setShowForm(!showForm)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 transition-colors cursor-pointer shadow-sm flex-shrink-0"
            >
              <Plus className="w-3.5 h-3.5" /> New SKU
            </button>
          )}
          {isAdmin && (
            <button
              onClick={() => { setShowImport(!showImport); setImportPreview(null); setImportResult(null); setImportFile(null); }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 transition-colors cursor-pointer shadow-sm flex-shrink-0"
            >
              <Upload className="w-3.5 h-3.5" /> Import Prices
            </button>
          )}
        </div>
      </div>

      {/* Import Prices Panel */}
      {showImport && (
        <div className="px-5 py-4 border-b border-slate-100 bg-emerald-50/30 animate-fade-in">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold text-slate-800">Bulk Price Import</p>
                <p className="text-xs text-slate-500">Upload an Excel (.xlsx) or CSV file with SKU and price columns</p>
              </div>
              <button onClick={() => setShowImport(false)} className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* File Drop Zone */}
            <label className="flex flex-col items-center justify-center w-full h-24 border-2 border-dashed border-emerald-300 rounded-xl bg-white/60 hover:bg-white cursor-pointer transition-colors">
              <Upload className="w-5 h-5 text-emerald-500 mb-1" />
              <span className="text-xs text-slate-500">{importFile ? importFile.name : 'Drop file here or click to browse'}</span>
              <span className="text-[10px] text-slate-400">.xlsx, .xls, or .csv</span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setImportFile(file);
                  setImportResult(null);
                  try {
                    const { parsePriceFile } = await import('@/lib/utils/price-import-parser');
                    const result = await parsePriceFile(file);

                    function findMatches(rawInput: string, prodList: Product[]) {
                      const norm = rawInput.trim().toUpperCase();
                      if (!norm) return [];

                      // 1. Exact SKU
                      const bySku = prodList.filter((p) => p.sku.toUpperCase() === norm);
                      if (bySku.length > 0) return bySku;

                      // 2. Exact Model Name
                      const byModel = prodList.filter((p) => (p.model_name || '').trim().toUpperCase() === norm);
                      if (byModel.length > 0) return byModel;

                      // 3. Base Model Name (e.g. "FAN (OLD)" or "LCD (TV)" stripped of parentheses)
                      const byBase = prodList.filter((p) => {
                        const base = (p.model_name || '')
                          .replace(/\s*[\(\[\{][^\)\]\}]*[\)\]\}]/g, '')
                          .trim()
                          .toUpperCase();
                        return base === norm;
                      });
                      if (byBase.length > 0) return byBase;

                      // 4. Barcode
                      const byBarcode = prodList.filter((p) => (p.barcode || '').trim().toUpperCase() === norm);
                      if (byBarcode.length > 0) return byBarcode;

                      // 5. Clean alphanumeric match (e.g. "P-100" vs "P100")
                      const cleanIdent = norm.replace(/[^A-Z0-9]/g, '');
                      if (cleanIdent.length >= 2) {
                        const cleanMatches = prodList.filter((p) => {
                          const cleanM = (p.model_name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                          const cleanS = (p.sku || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
                          const cleanB = (p.model_name || '')
                            .replace(/\s*[\(\[\{][^\)\]\}]*[\)\]\}]/g, '')
                            .toUpperCase()
                            .replace(/[^A-Z0-9]/g, '');
                          return cleanM === cleanIdent || cleanS === cleanIdent || cleanB === cleanIdent;
                        });
                        if (cleanMatches.length > 0) return cleanMatches;
                      }

                      // 6. Word / Prefix match (e.g. "LCD" matches "LCD (TV)")
                      if (norm.length >= 3) {
                        const byPrefix = prodList.filter((p) => {
                          const m = (p.model_name || '').trim().toUpperCase();
                          return m.startsWith(norm + ' ') || m.startsWith(norm + '(') || m.startsWith(norm + '-');
                        });
                        if (byPrefix.length > 0) return byPrefix;
                      }

                      return [];
                    }

                    const preview = {
                      ...result,
                      rows: result.rows.map((r, i) => {
                        const matchedProds = findMatches(r.sku, products);
                        const isMatched = matchedProds.length > 0;
                        let targetDisplay = r.sku;
                        if (matchedProds.length === 1) {
                          targetDisplay = `${matchedProds[0].model_name} (${matchedProds[0].sku})`;
                        } else if (matchedProds.length > 1) {
                          targetDisplay = `${matchedProds.map((p) => p.model_name).join(', ')} (${matchedProds.length} SKUs)`;
                        }

                        return {
                          ...r,
                          id: i,
                          matched: isMatched,
                          targetSkus: matchedProds.map((p) => p.sku),
                          targetDisplay,
                        };
                      }),
                    };
                    setImportPreview(preview);
                  } catch (err) {
                    setImportPreview({ rows: [], errors: [{ row_number: 0, message: 'Failed to parse file' }], detected_columns: { sku: null, cost: null, retail: null }, total_rows: 0 });
                  }
                }}
              />
            </label>

            {/* Preview Table */}
            {importPreview && importPreview.rows.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-slate-600">
                    {importPreview.rows.filter((r: any) => r.matched).length} of {importPreview.rows.length} item(s) matched
                    {importPreview.detected_columns.cost && ` · Cost: "${importPreview.detected_columns.cost}"`}
                    {importPreview.detected_columns.retail && ` · Retail: "${importPreview.detected_columns.retail}"`}
                  </p>
                </div>
                <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-xl bg-white">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-2 font-semibold text-slate-500">Model / SKU</th>
                        <th className="px-3 py-2 font-semibold text-slate-500 text-right">Price</th>
                        <th className="px-3 py-2 font-semibold text-slate-500 text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {importPreview.rows.slice(0, 50).map((row: any, i: number) => (
                        <tr key={i} className={row.matched ? '' : 'bg-amber-50/50'}>
                          <td className="px-3 py-1.5 font-mono font-medium text-slate-800">
                            <div className="font-semibold text-slate-800">{row.sku}</div>
                            {row.targetDisplay && row.targetDisplay !== row.sku && (
                              <div className="text-[10px] text-emerald-600 font-sans font-medium">→ {row.targetDisplay}</div>
                            )}
                            {!row.matched && (
                              <div className="mt-1">
                                <select
                                  aria-label="Map to product"
                                  className="text-[11px] font-sans bg-white border border-amber-300 rounded px-1.5 py-0.5 text-slate-700 focus:outline-none focus:ring-1 focus:ring-indigo-500 shadow-xs"
                                  defaultValue=""
                                  onChange={(e) => {
                                    const selectedSku = e.target.value;
                                    if (!selectedSku) return;
                                    const chosen = products.find((p) => p.sku === selectedSku);
                                    if (!chosen) return;
                                    setImportPreview((prev: any) => {
                                      if (!prev) return prev;
                                      return {
                                        ...prev,
                                        rows: prev.rows.map((item: any, idx: number) => {
                                          if (idx !== i) return item;
                                          return {
                                            ...item,
                                            matched: true,
                                            targetSkus: [chosen.sku],
                                            targetDisplay: `${chosen.model_name} (${chosen.sku})`,
                                          };
                                        }),
                                      };
                                    });
                                  }}
                                >
                                  <option value="">Map to catalogue product…</option>
                                  {products.map((p) => (
                                    <option key={p.sku} value={p.sku}>
                                      {p.model_name} ({p.sku})
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-slate-600 text-right">
                            {row.retail_price != null
                              ? `₦${row.retail_price.toLocaleString()}`
                              : row.cost_price != null
                              ? `₦${row.cost_price.toLocaleString()}`
                              : '—'}
                          </td>
                          <td className="px-3 py-1.5 text-center">
                            {row.matched ? (
                              <span className="text-emerald-600 font-semibold" title="Matched to product in catalogue">✓</span>
                            ) : (
                              <span className="text-amber-600 font-semibold" title="Model/SKU not found in catalogue">⚠</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between pt-1">
                  {importPreview.rows.length > 50 && (
                    <span className="text-[10px] text-slate-400">Showing first 50 of {importPreview.rows.length} rows</span>
                  )}
                  <button
                    onClick={() => setShowImportConfirm(true)}
                    disabled={importing || importPreview.rows.filter((r: any) => r.matched).length === 0}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 disabled:opacity-50 transition-colors ml-auto cursor-pointer"
                  >
                    {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    Apply {importPreview.rows.filter((r: any) => r.matched).length} Price Update(s)
                  </button>
                </div>
              </div>
            )}

            {/* Parse Errors */}
            {importPreview && importPreview.errors.length > 0 && (
              <div className="p-3 bg-red-50 border border-red-100 rounded-xl text-xs text-red-700 space-y-0.5">
                {importPreview.errors.map((e: any, i: number) => (
                  <p key={i}>Row {e.row_number}: {e.message}</p>
                ))}
              </div>
            )}

            {/* Import Result */}
            {importResult && (
              <div className={`p-3 rounded-xl text-xs ${importResult.errors.length > 0 ? 'bg-amber-50 border border-amber-100' : 'bg-emerald-50 border border-emerald-100'}`}>
                <p className="font-semibold text-emerald-800">✓ Updated prices for {importResult.updated} product(s)</p>
                {importResult.skipped.length > 0 && (
                  <div className="mt-1 text-amber-700">
                    <p className="font-medium">Skipped:</p>
                    {importResult.skipped.map((s, i) => (
                      <p key={i}>{s.sku}: {s.reason}</p>
                    ))}
                  </div>
                )}
                {importResult.errors.length > 0 && (
                  <div className="mt-1 text-red-700">
                    {importResult.errors.map((e, i) => <p key={i}>{e}</p>)}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* New SKU form */}
      {showForm && (
        <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/50 animate-fade-in">
          <form onSubmit={handleCreatePreSubmit} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  SKU Code *
                </label>
                <input
                  type="text"
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  required
                  placeholder="e.g. EP600"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-mono uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Model Name *
                </label>
                <input
                  type="text"
                  value={modelName}
                  onChange={(e) => setModelName(e.target.value)}
                  required
                  placeholder="e.g. Bluetti EP600"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Description
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional description"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Category Badge *
                </label>
                <select
                  value={categoryBadge}
                  onChange={(e) => setCategoryBadge(e.target.value as ProductCategory)}
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                >
                  <option value="POWER_STATION">⚡ Power Station</option>
                  <option value="SHS">☀️ Solar Home System (SHS)</option>
                  <option value="ACCESSORIES">🔌 Accessories</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Low Stock Alert
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={threshold}
                    onChange={(e) => setThreshold(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                  />
                </div>
                <div className="flex items-center justify-center pt-5">
                  <label className="flex items-center gap-1.5 cursor-pointer text-xs font-medium text-slate-600 select-none">
                    <input
                      type="checkbox"
                      checked={isSerialized}
                      onChange={(e) => setIsSerialized(e.target.checked)}
                      className="rounded text-indigo-600 focus:ring-indigo-500/30 w-4 h-4 border-slate-250"
                    />
                    Track Serials
                  </label>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Model Group
                </label>
                <input
                  type="text"
                  value={modelGroup}
                  onChange={(e) => setModelGroup(e.target.value)}
                  placeholder="e.g. E-60, EP-500"
                  list="model-group-suggestions"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
                <datalist id="model-group-suggestions">
                  {existingModelGroups.map((mg) => (
                    <option key={mg} value={mg} />
                  ))}
                </datalist>
                <p className="text-[10px] text-slate-400 mt-0.5">Group SKU variants of the same device</p>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Selling Price (₦)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={retailPrice}
                onChange={(e) => setRetailPrice(e.target.value)}
                placeholder="e.g. 200000"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-mono"
              />
              <p className="text-[10px] text-slate-400 mt-0.5">The price at which this device is sold</p>
            </div>
            {error && <p className="text-xs text-red-600 font-medium">{error}</p>}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setError(null);
                }}
                className="flex-1 py-2 text-xs font-semibold text-slate-600 bg-slate-100 rounded-xl hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isPending}
                className="flex-1 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 disabled:opacity-60"
              >
                {isPending ? 'Saving…' : 'Create SKU'}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="divide-y divide-slate-100">
        {products.length === 0 && (
          <div className="p-12 text-center text-sm text-slate-400">
            No SKUs registered yet.
          </div>
        )}
        {paginatedProducts.map((p) => (
          <div
            key={p.sku}
            className="px-5 py-3.5 hover:bg-slate-50/50 transition-colors"
          >
            {editingSku === p.sku ? (
              <div className="space-y-2.5">
                {/* Header row in edit mode showing SKU Code clearly */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-400">
                      SKU Code:
                    </span>
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg bg-slate-100 text-slate-800 font-mono">
                      <Barcode className="w-3.5 h-3.5 text-indigo-600" />
                      {p.sku}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleSaveEdit(p.sku)}
                      disabled={isPending}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer"
                    >
                      <Check className="w-4 h-4" /> Save
                    </button>
                    <button
                      onClick={() => setEditingSku(null)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                    >
                      <X className="w-4 h-4" /> Cancel
                    </button>
                  </div>
                </div>

                {/* Edit Form Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Model Name
                    </label>
                    <input
                      value={editModelName}
                      onChange={(e) => setEditModelName(e.target.value)}
                      placeholder="Model Name"
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Description
                    </label>
                    <input
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                      placeholder="Optional description..."
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Category Badge
                    </label>
                    <select
                      value={editCategoryBadge}
                      onChange={(e) => setEditCategoryBadge(e.target.value as ProductCategory)}
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    >
                      <option value="POWER_STATION">⚡ Power Station</option>
                      <option value="SHS">☀️ SHS</option>
                      <option value="ACCESSORIES">🔌 Accessories</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Low Stock Alert
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={editThreshold}
                      onChange={(e) => setEditThreshold(e.target.value)}
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                  </div>
                </div>
                {/* Model Group Edit Row */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Model Group
                    </label>
                    <input
                      value={editModelGroup}
                      onChange={(e) => setEditModelGroup(e.target.value)}
                      placeholder="e.g. E-60, EP-500"
                      list="edit-model-group-suggestions"
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                    <datalist id="edit-model-group-suggestions">
                      {existingModelGroups.map((mg) => (
                        <option key={mg} value={mg} />
                      ))}
                    </datalist>
                  </div>
                </div>
                {/* Pricing Edit Row */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Selling Price (₦)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editRetailPrice}
                      onChange={(e) => setEditRetailPrice(e.target.value)}
                      placeholder="e.g. 200000"
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-mono"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {/* Line 1: Name + SKU + Non-Serialized Icon (Left) | Category Badge (Right) */}
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2 min-w-0">
                    <p className="text-sm font-semibold text-slate-800">
                      {p.model_name}
                    </p>
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 text-xs font-bold rounded-md bg-slate-100 text-slate-700 font-mono">
                      {p.sku}
                    </span>
                    {p.model_group && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold rounded-md bg-violet-50 text-violet-700 border border-violet-200/60">
                        {p.model_group}
                      </span>
                    )}
                    {p.is_serialized === false && (
                      <span
                        className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-red-50 text-red-600 border border-red-200/80 shadow-xs cursor-help"
                        title="Non-Serialized Item (No Serial Number Tracking)"
                      >
                        <Ban className="w-3 h-3" />
                      </span>
                    )}
                  </div>

                  {/* Stock Type / Category Badge (Top Right) */}
                  {p.category_badge && (
                    <span className={`text-xs font-semibold px-2.5 py-1 rounded-lg border flex-shrink-0 ${
                      p.category_badge === 'POWER_STATION'
                        ? 'bg-indigo-50 text-indigo-700 border-indigo-100'
                        : p.category_badge === 'SHS'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
                        : 'bg-amber-50 text-amber-700 border-amber-100'
                    }`}>
                      {p.category_badge === 'POWER_STATION' ? '⚡ Power Station'
                        : p.category_badge === 'SHS' ? '☀️ SHS'
                        : '🔌 Accessories'}
                    </span>
                  )}
                </div>

                {/* Line 2: Description (Left) | Alert Badge + Actions (Right) */}
                <div className="flex items-center justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    {p.description ? (
                      <p className="text-xs text-slate-500 truncate leading-relaxed">
                        {p.description}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-400 italic">
                        No description provided
                      </p>
                    )}
                  </div>

                  {/* Alert Badge + Action Buttons (Bottom Right) */}
                  <div className="flex items-center gap-3 flex-shrink-0">
                    {p.retail_price != null && (
                      <span className="text-xs font-mono font-semibold text-slate-700 bg-slate-50 border border-slate-200/60 rounded-lg px-2.5 py-1">
                        {formatNaira(p.retail_price)}
                      </span>
                    )}
                    <span className="text-xs font-medium text-slate-500 bg-slate-100 rounded-lg px-2.5 py-1">
                      Alert at {p.low_stock_threshold}
                    </span>
                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleEdit(p)}
                          className="p-1.5 text-indigo-600 hover:text-indigo-800 hover:bg-indigo-100/70 border border-indigo-100 rounded-lg transition-colors cursor-pointer"
                          title="Edit SKU & Description"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        {deleteConfirm === p.sku ? (
                          <div className="flex items-center gap-1">
                            <span className="text-xs text-red-600 font-medium">
                              Confirm?
                            </span>
                            <button
                              onClick={() => handleDelete(p.sku)}
                              className="p-1.5 text-red-600 hover:bg-red-100 rounded-lg"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setDeleteConfirm(null)}
                              className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setDeleteConfirm(p.sku)}
                            className="p-1.5 text-red-600 hover:text-red-800 hover:bg-red-100/70 border border-red-100 rounded-lg transition-colors cursor-pointer"
                            title="Delete SKU"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* ── 10-Item Pagination Controls ───────────────────────── */}
      {products.length > 0 && (
        <div className="px-5 py-3 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50/50">
          <span className="text-xs text-slate-500 font-medium">
            Showing{' '}
            <strong className="text-slate-800">
              {Math.min(
                (currentPage - 1) * ITEMS_PER_PAGE + 1,
                products.length
              )}
            </strong>{' '}
            to{' '}
            <strong className="text-slate-800">
              {Math.min(currentPage * ITEMS_PER_PAGE, products.length)}
            </strong>{' '}
            of <strong className="text-slate-800">{products.length}</strong> SKUs
          </span>

          <div className="flex items-center gap-1">
            <button
              onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
              disabled={currentPage === 1}
              className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white transition-colors flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Previous
            </button>

            <span className="px-3 py-1 text-xs font-semibold text-slate-700">
              Page {currentPage} of {totalPages}
            </span>

            <button
              onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
              disabled={currentPage === totalPages}
              className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white transition-colors flex items-center gap-1 cursor-pointer"
            >
              Next <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {error && !showForm && (
        <div className="px-5 pb-4 text-xs text-red-600">{error}</div>
      )}

      {/* New SKU Confirmation Modal */}
      <ConfirmModal
        isOpen={showCreateConfirm}
        onClose={() => setShowCreateConfirm(false)}
        onConfirm={handleConfirmedCreate}
        isLoading={isPending}
        title="Confirm New SKU Creation"
        message={
          <div className="space-y-2">
            <p>Are you sure you want to add this new SKU to the catalogue?</p>
            <div className="p-3 bg-slate-50 border border-slate-100 rounded-xl text-xs space-y-1 text-slate-700">
              <p><strong className="text-slate-900">SKU Code:</strong> <span className="font-mono uppercase">{sku}</span></p>
              <p><strong className="text-slate-900">Model Name:</strong> {modelName}</p>
              <p><strong className="text-slate-900">Category:</strong> {categoryBadge}</p>
              {retailPrice && <p><strong className="text-slate-900">Selling Price:</strong> ₦{Number(retailPrice).toLocaleString()}</p>}
            </div>
          </div>
        }
        confirmText="Yes, Create SKU"
      />

      {/* Bulk Price Import Confirmation Modal */}
      <ConfirmModal
        isOpen={showImportConfirm}
        onClose={() => setShowImportConfirm(false)}
        onConfirm={handleConfirmedImport}
        isLoading={importing}
        title="Confirm Bulk Price Update"
        message={
          <div className="space-y-2">
            <p>Are you sure you want to bulk-update prices for matching SKUs?</p>
            <div className="p-3 bg-slate-50 border border-slate-100 rounded-xl text-xs space-y-1 text-slate-700">
              <p>
                <strong className="text-slate-900">File:</strong> {importFile?.name}
              </p>
              <p>
                <strong className="text-slate-900">Matched SKUs:</strong>{' '}
                {importPreview?.rows?.filter((r: any) => r.matched)?.length || 0} product(s) will be updated
              </p>
            </div>
          </div>
        }
        confirmText="Yes, Apply Price Updates"
      />
    </div>
  );
}

// ── Location Management Section (WITH EDITABLE BRANCH NAME & DETAILS) ───────────
function LocationSection({ isAdmin }: { isAdmin: boolean }) {
  const [locations, setLocations] = useState<Location[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [type, setType] = useState<'WAREHOUSE' | 'BRANCH'>('BRANCH');
  const [address, setAddress] = useState('');

  // Inline editing state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<'WAREHOUSE' | 'BRANCH'>('BRANCH');
  const [editAddress, setEditAddress] = useState('');

  const [currentPage, setCurrentPage] = useState(1);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  async function loadLocations() {
    const result = await listLocations();
    setLocations(result.data || []);
  }

  useEffect(() => {
    loadLocations();
  }, []);

  const totalPages = Math.ceil(locations.length / ITEMS_PER_PAGE) || 1;
  const paginatedLocations = locations.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE
  );

  const [showCreateConfirm, setShowCreateConfirm] = useState(false);

  function handleCreatePreSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) { setError('Location name is required'); return; }
    setShowCreateConfirm(true);
  }

  function handleConfirmedCreate() {
    startTransition(async () => {
      const result = await createLocation({
        name: name.trim(),
        type,
        address: address || undefined,
      });
      if (result.error) {
        setError(result.error);
        setShowCreateConfirm(false);
        return;
      }
      setName('');
      setType('BRANCH');
      setAddress('');
      setShowForm(false);
      setShowCreateConfirm(false);
      await loadLocations();
    });
  }

  function handleEdit(loc: Location) {
    setEditingId(loc.id);
    setEditName(loc.name);
    setEditType(loc.type as 'WAREHOUSE' | 'BRANCH');
    setEditAddress(loc.address || '');
  }

  function handleSaveEdit(id: string) {
    setError(null);
    startTransition(async () => {
      const result = await updateLocation(id, {
        name: editName,
        type: editType,
        address: editAddress,
      });

      if (result.error) {
        setError(result.error);
      } else {
        setEditingId(null);
        await loadLocations();
      }
    });
  }

  return (
    <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] overflow-hidden border border-slate-100">
      <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
            <MapPin className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-800">
              Operational Locations
            </h2>
            <p className="text-xs text-slate-400">
              {locations.length} location(s) configured
            </p>
          </div>
        </div>
        {isAdmin && (
          <button
            onClick={() => setShowForm(!showForm)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 transition-colors cursor-pointer shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" /> New Location
          </button>
        )}
      </div>

      {/* New Location Form */}
      {showForm && (
        <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/50 animate-fade-in">
          <form onSubmit={handleCreatePreSubmit} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Location Name *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  placeholder="e.g. Ikeja Central Branch"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Location Type
                </label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as any)}
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                >
                  <option value="BRANCH">Branch</option>
                  <option value="WAREHOUSE">Warehouse</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Address / City Details (optional)
              </label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="e.g. Allen Avenue, Ikeja - Lagos State"
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
            </div>
            {error && <p className="text-xs text-red-600 font-medium">{error}</p>}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setError(null);
                }}
                className="flex-1 py-2 text-xs font-semibold text-slate-600 bg-slate-100 rounded-xl hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isPending}
                className="flex-1 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 disabled:opacity-60"
              >
                {isPending ? 'Saving…' : 'Create Location'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Locations List with Edit Mode */}
      <div className="divide-y divide-slate-100">
        {locations.length === 0 && (
          <div className="p-12 text-center text-sm text-slate-400">
            No locations configured yet.
          </div>
        )}
        {paginatedLocations.map((loc) => (
          <div
            key={loc.id}
            className="px-5 py-3.5 hover:bg-slate-50/50 transition-colors"
          >
            {editingId === loc.id ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Location Name
                    </label>
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      placeholder="Location Name"
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30 font-medium"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Location Type
                    </label>
                    <select
                      value={editType}
                      onChange={(e) =>
                        setEditType(e.target.value as 'WAREHOUSE' | 'BRANCH')
                      }
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    >
                      <option value="BRANCH">Branch</option>
                      <option value="WAREHOUSE">Warehouse</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">
                      Address Details
                    </label>
                    <input
                      type="text"
                      value={editAddress}
                      onChange={(e) => setEditAddress(e.target.value)}
                      placeholder="Address or State"
                      className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    onClick={() => setEditingId(null)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => handleSaveEdit(loc.id)}
                    disabled={isPending}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer"
                  >
                    <Check className="w-4 h-4" /> Save Location
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold text-slate-800">
                      {loc.name}
                    </p>
                    <span
                      className={`text-[10px] font-bold rounded-full px-2.5 py-0.5 ${
                        loc.type === 'WAREHOUSE'
                          ? 'bg-indigo-50 text-indigo-700 border border-indigo-100'
                          : 'bg-slate-100 text-slate-700 border border-slate-200'
                      }`}
                    >
                      {loc.type}
                    </span>
                  </div>
                  {loc.address ? (
                    <p className="text-xs text-slate-500 mt-0.5">{loc.address}</p>
                  ) : (
                    <p className="text-xs text-slate-400 italic mt-0.5">
                      No address details provided
                    </p>
                  )}
                </div>

                {isAdmin && (
                  <button
                    onClick={() => handleEdit(loc)}
                    className="p-1.5 text-indigo-600 hover:text-indigo-800 hover:bg-indigo-100/70 border border-indigo-100 rounded-lg transition-colors cursor-pointer"
                    title="Edit Location Name & Details"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* ── 10-Item Pagination Controls ───────────────────────── */}
      {locations.length > 0 && (
        <div className="px-5 py-3 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50/50">
          <span className="text-xs text-slate-500 font-medium">
            Showing{' '}
            <strong className="text-slate-800">
              {Math.min(
                (currentPage - 1) * ITEMS_PER_PAGE + 1,
                locations.length
              )}
            </strong>{' '}
            to{' '}
            <strong className="text-slate-800">
              {Math.min(currentPage * ITEMS_PER_PAGE, locations.length)}
            </strong>{' '}
            of <strong className="text-slate-800">{locations.length}</strong> locations
          </span>

          <div className="flex items-center gap-1">
            <button
              onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
              disabled={currentPage === 1}
              className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white transition-colors flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Previous
            </button>

            <span className="px-3 py-1 text-xs font-semibold text-slate-700">
              Page {currentPage} of {totalPages}
            </span>

            <button
              onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
              disabled={currentPage === totalPages}
              className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white transition-colors flex items-center gap-1 cursor-pointer"
            >
              Next <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* New Location Confirmation Modal */}
      <ConfirmModal
        isOpen={showCreateConfirm}
        onClose={() => setShowCreateConfirm(false)}
        onConfirm={handleConfirmedCreate}
        isLoading={isPending}
        title="Confirm New Location"
        message={
          <div className="space-y-2">
            <p>Are you sure you want to add this new location to the system?</p>
            <div className="p-3 bg-slate-50 border border-slate-100 rounded-xl text-xs space-y-1 text-slate-700">
              <p><strong className="text-slate-900">Name:</strong> {name}</p>
              <p><strong className="text-slate-900">Type:</strong> {type === 'WAREHOUSE' ? 'Warehouse' : 'Branch'}</p>
              {address && <p><strong className="text-slate-900">Address:</strong> {address}</p>}
            </div>
          </div>
        }
        confirmText="Yes, Add Location"
      />
    </div>
  );
}

// ── User Management Section ───────────────────────────────────
function UserSection({
  isAdmin,
  locations,
}: {
  isAdmin: boolean;
  locations: Location[];
}) {
  const [activeUsers, setActiveUsers] = useState<UserProfile[]>([]);
  const [pendingUsers, setPendingUsers] = useState<UserProfile[]>([]);
  const [activeTab, setActiveTab] = useState<'active' | 'pending'>('active');
  const [searchQuery, setSearchQuery] = useState('');
  const [pendingFormStates, setPendingFormStates] = useState<
    Record<string, { role: UserRole; location_id: string }>
  >({});
  const [processingUserId, setProcessingUserId] = useState<string | null>(null);
  const [rejectConfirmUser, setRejectConfirmUser] = useState<UserProfile | null>(null);

  // Manual Invite Form state
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<UserRole>('VIEWER');
  const [inviteLocation, setInviteLocation] = useState('');
  const [showInviteConfirm, setShowInviteConfirm] = useState(false);
  const [generatedLinkModal, setGeneratedLinkModal] = useState<{
    name: string;
    email: string;
    link: string;
    copied: boolean;
    emailSent?: boolean;
  } | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function loadUsers() {
    try {
      const result = await listUsers();
      if (result.active && result.pending) {
        setActiveUsers(result.active as any);
        setPendingUsers(result.pending as any);
      } else {
        const all = (result.data || []) as any[];
        setActiveUsers(all.filter((u) => u.is_approved !== false));
        setPendingUsers(all.filter((u) => u.is_approved === false));
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load user accounts.');
    }
  }

  useEffect(() => {
    if (isAdmin) loadUsers();
  }, [isAdmin]);

  // If pending requests arrive and user is on active tab, we don't force switch,
  // but if active list is empty and pending has items, switch to pending tab.
  useEffect(() => {
    if (activeUsers.length === 0 && pendingUsers.length > 0) {
      setActiveTab('pending');
    }
  }, [activeUsers.length, pendingUsers.length]);

  // Filtered active users
  const filteredActiveUsers = activeUsers.filter((u) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      u.full_name.toLowerCase().includes(q) ||
      (u.email && u.email.toLowerCase().includes(q)) ||
      (u.location_name && u.location_name.toLowerCase().includes(q)) ||
      u.role.toLowerCase().includes(q)
    );
  });

  const totalPages = Math.ceil(filteredActiveUsers.length / ITEMS_PER_PAGE) || 1;
  const paginatedActiveUsers = filteredActiveUsers.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE
  );

  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editUserRole, setEditUserRole] = useState<UserRole>('SCR');
  const [editUserLocation, setEditUserLocation] = useState<string>('');

  async function handleSaveActiveUser(u: UserProfile) {
    setProcessingUserId(u.id);
    setError(null);
    setSuccess(null);

    const res = await updateUserRoleAndLocation({
      user_id: u.id,
      role: editUserRole,
      location_id: editUserLocation || null,
    });

    setProcessingUserId(null);
    if (res.error) {
      setError(res.error);
      return;
    }

    setEditingUserId(null);
    setSuccess(`Updated ${u.full_name} to ${editUserRole.replace('_', ' ')}.`);
    await loadUsers();
  }

  // ── Approval Handler ──────────────────────────────────────────
  async function handleApprove(u: UserProfile) {
    const formState = pendingFormStates[u.id] || {
      role: (u.role as UserRole) || 'BRANCH_STAFF',
      location_id: u.location_id || '',
    };

    setProcessingUserId(u.id);
    setError(null);
    setSuccess(null);

    const res = await approveUser({
      user_id: u.id,
      role: formState.role,
      location_id: formState.location_id || undefined,
    });

    setProcessingUserId(null);

    if (res.error) {
      setError(res.error);
      return;
    }

    setSuccess(`Approved ${u.full_name} as ${formState.role.replace('_', ' ')}!`);
    await loadUsers();
  }

  // ── Decline Handler ───────────────────────────────────────────
  async function handleConfirmReject() {
    if (!rejectConfirmUser) return;
    const target = rejectConfirmUser;
    setProcessingUserId(target.id);
    setError(null);
    setSuccess(null);

    const res = await rejectUser({
      user_id: target.id,
    });

    setProcessingUserId(null);
    setRejectConfirmUser(null);

    if (res.error) {
      setError(res.error);
      return;
    }

    setSuccess(`Registration request for ${target.full_name} declined and removed.`);
    await loadUsers();
  }

  // ── Manual Direct Invite Flow ──────────────────────────────────
  function handleInvitePreSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!inviteName.trim()) { setError('Full name is required'); return; }
    if (!inviteEmail.trim()) { setError('Email address is required'); return; }
    setShowInviteConfirm(true);
  }

  function handleConfirmedInvite() {
    startTransition(async () => {
      const result = await inviteUser({
        email: inviteEmail.trim(),
        full_name: inviteName.trim(),
        role: inviteRole,
        location_id: inviteLocation || undefined,
      });
      if (result.error) {
        setError(typeof result.error === 'string' && result.error !== '{}' ? result.error : 'Failed to send invite. Please try again.');
        setShowInviteConfirm(false);
        return;
      }
      if (result.inviteLink) {
        setGeneratedLinkModal({
          name: inviteName.trim(),
          email: inviteEmail.trim(),
          link: result.inviteLink,
          copied: false,
          emailSent: result.emailSent,
        });
      } else {
        setSuccess(`Invite sent to ${inviteEmail}`);
      }
      setInviteEmail('');
      setInviteName('');
      setInviteRole('VIEWER');
      setInviteLocation('');
      setShowInvite(false);
      setShowInviteConfirm(false);
      await loadUsers();
    });
  }

  if (!isAdmin) return null;

  return (
    <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] overflow-hidden border border-slate-100">
      {/* ── Section Header ────────────────────────────────────── */}
      <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-violet-50 text-violet-600 rounded-xl flex-shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-800">
              Staff Accounts & Access
            </h2>
            <p className="text-xs text-slate-400">
              {activeUsers.length} active staff · {pendingUsers.length} pending review
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Segmented Tab Switch */}
          <div className="flex p-1 bg-slate-100 rounded-xl text-xs font-semibold">
            <button
              type="button"
              onClick={() => setActiveTab('active')}
              className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                activeTab === 'active'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Active Staff ({activeUsers.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pending')}
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'pending'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <span>Pending Approvals</span>
              {pendingUsers.length > 0 && (
                <span className="flex items-center gap-1 px-1.5 py-0.2 bg-amber-500 text-white rounded-full text-[10px] font-bold animate-pulse">
                  {pendingUsers.length}
                </span>
              )}
            </button>
          </div>

          <button
            onClick={() => setShowInvite(!showInvite)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded-xl transition-colors cursor-pointer border border-indigo-200/60"
          >
            <Mail className="w-3.5 h-3.5" /> Direct Invite
          </button>
        </div>
      </div>

      {/* ── Status Messages ───────────────────────────────────── */}
      {error && (
        <div className="mx-5 mt-4 p-3 bg-red-50 border border-red-200 rounded-xl text-xs font-medium text-red-700 flex items-center justify-between animate-fade-in">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {success && (
        <div className="mx-5 mt-4 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-semibold text-emerald-800 flex items-center justify-between animate-fade-in">
          <span>{success}</span>
          <button onClick={() => setSuccess(null)} className="text-emerald-500 hover:text-emerald-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ── Manual Invite Dropdown Drawer ─────────────────────── */}
      {showInvite && (
        <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/50 animate-fade-in">
          <div className="mb-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Manual User Invitation
            </h3>
            <p className="text-xs text-slate-500">
              Pre-create an approved account directly and generate a direct activation link.
            </p>
          </div>
          <form onSubmit={handleInvitePreSubmit} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  required
                  placeholder="e.g. John Smith"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Email Address *
                </label>
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  required
                  placeholder="staff@company.com"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Role
                </label>
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as UserRole)}
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                >
                  <option value="VIEWER">Viewer (Read Only)</option>
                  <option value="SCR">SCR (Branch Stock Rep)</option>
                  <option value="ADMIN">Admin (Full Control)</option>
                  <option value="WAREHOUSE_MANAGER">Warehouse Manager</option>
                  <option value="BRANCH_STAFF">Branch Staff</option>
                </select>
                <p className="text-[11px] text-slate-500 mt-1 leading-snug">
                  {inviteRole === 'ADMIN'
                    ? '🛡️ Full access: SKU cataloguing, locations, user permissions, audit logs.'
                    : inviteRole === 'SCR'
                    ? '📱 SCR (Branch Stock Rep): Scoped strictly to their assigned branch for /scan, Verify Mode & branch stock.'
                    : inviteRole === 'VIEWER'
                    ? '👁️ Viewer: Read-only access to view stock, sales, inbound, and outbound operations.'
                    : inviteRole === 'WAREHOUSE_MANAGER'
                    ? '📦 Operations: Inbound receiving, serial uploads, outbound transits.'
                    : '🏪 Branch access: View stock, receive transfers, delivery notes.'}
                </p>
              </div>
              <div>
                <ComboboxSelect
                  label="Assign Location"
                  options={locations.map((l) => ({
                    value: l.id,
                    label: l.name,
                    sublabel: l.type,
                  }))}
                  value={inviteLocation}
                  onChange={setInviteLocation}
                  placeholder="No specific location"
                  searchPlaceholder="Type location name..."
                />
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowInvite(false);
                  setError(null);
                }}
                className="flex-1 py-2 text-xs font-semibold text-slate-600 bg-slate-100 rounded-xl hover:bg-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isPending}
                className="flex-1 flex items-center justify-center gap-2 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
              >
                {isPending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Mail className="w-3.5 h-3.5" />
                )}
                {isPending ? 'Sending…' : 'Generate Invitation'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ── TAB 1: PENDING APPROVALS QUEUE ─────────────────────── */}
      {activeTab === 'pending' && (
        <div className="p-5 space-y-4">
          {pendingUsers.length === 0 ? (
            <div className="p-12 text-center flex flex-col items-center justify-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center mb-1">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-bold text-slate-800">
                All Access Requests Reviewed
              </h3>
              <p className="text-xs text-slate-500 max-w-sm leading-relaxed">
                When new staff members create an account via the portal, their requests will arrive here immediately for role assignment and branch authorization.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between pb-1">
                <p className="text-xs font-semibold text-slate-600">
                  {pendingUsers.length} user request(s) waiting for approval
                </p>
                <span className="text-[11px] text-slate-400">
                  Review identity & assign permissions
                </span>
              </div>

              {pendingUsers.map((u) => {
                const currentForm = pendingFormStates[u.id] || {
                  role: (u.role as UserRole) || 'BRANCH_STAFF',
                  location_id: u.location_id || '',
                };

                return (
                  <div
                    key={u.id}
                    className="p-4 sm:p-5 bg-white border border-amber-200/80 rounded-2xl shadow-sm hover:border-amber-300 transition-all space-y-3.5 bg-gradient-to-r from-amber-50/20 to-transparent"
                  >
                    {/* Header Row: User Identity */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-800 text-sm font-bold flex items-center justify-center flex-shrink-0">
                          {u.full_name.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-bold text-slate-900">
                              {u.full_name}
                            </p>
                            <span className="text-[10px] font-semibold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full border border-amber-200">
                              Pending Review
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 font-mono mt-0.5">
                            {u.email || 'Email in auth profile'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                        <Clock className="w-3.5 h-3.5" />
                        <span>Registered {new Date(u.created_at).toLocaleDateString()}</span>
                      </div>
                    </div>

                    {/* Inline Role & Location Assignment */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">
                          Role Assignment *
                        </label>
                        <select
                          value={currentForm.role}
                          onChange={(e) =>
                            setPendingFormStates((prev) => ({
                              ...prev,
                              [u.id]: {
                                role: e.target.value as UserRole,
                                location_id: prev[u.id]?.location_id || u.location_id || '',
                              },
                            }))
                          }
                          className="w-full px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                        >
                          <option value="SCR">SCR (Branch Stock Rep)</option>
                          <option value="BRANCH_STAFF">Branch Staff</option>
                          <option value="WAREHOUSE_MANAGER">Warehouse Manager</option>
                          <option value="VIEWER">Viewer (Read Only)</option>
                          <option value="ADMIN">Admin (Full Control)</option>
                        </select>
                        <p className="text-[10px] text-slate-500 mt-1 leading-snug">
                          {currentForm.role === 'ADMIN'
                            ? '🛡️ Full access: SKU catalogue, locations, user permissions, audit logs.'
                            : currentForm.role === 'SCR'
                            ? '📱 SCR (Branch Stock Rep): Must be assigned to a branch; scoped strictly to that branch.'
                            : currentForm.role === 'WAREHOUSE_MANAGER'
                            ? '📦 Operations: Inbound receiving, serial uploads, outbound transits.'
                            : currentForm.role === 'VIEWER'
                            ? '👁️ Read-only: View stock, sales, and analytics without write access.'
                            : '🏪 Branch access: View stock, receive transfers, delivery notes.'}
                        </p>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">
                          Location Assignment
                        </label>
                        <select
                          value={currentForm.location_id}
                          onChange={(e) =>
                            setPendingFormStates((prev) => ({
                              ...prev,
                              [u.id]: {
                                role: prev[u.id]?.role || (u.role as UserRole) || 'BRANCH_STAFF',
                                location_id: e.target.value,
                              },
                            }))
                          }
                          className="w-full px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                        >
                          <option value="">No specific location</option>
                          {locations.map((loc) => (
                            <option key={loc.id} value={loc.id}>
                              {loc.name} ({loc.type})
                            </option>
                          ))}
                        </select>
                        <p className="text-[10px] text-slate-400 mt-1">
                          Optional: restricts branch staff to this specific facility.
                        </p>
                      </div>
                    </div>

                    {/* Action Pairing */}
                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => setRejectConfirmUser(u)}
                        disabled={processingUserId === u.id}
                        className="px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 rounded-xl transition-colors cursor-pointer"
                      >
                        Decline
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApprove(u)}
                        disabled={processingUserId === u.id}
                        className="px-4 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl shadow-sm transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {processingUserId === u.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Check className="w-3.5 h-3.5" />
                        )}
                        <span>{processingUserId === u.id ? 'Granting Access…' : 'Approve & Grant Access'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── TAB 2: ACTIVE STAFF DIRECTORY ──────────────────────── */}
      {activeTab === 'active' && (
        <div>
          {/* Quick Search */}
          <div className="p-4 border-b border-slate-100 bg-slate-50/30">
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="Search staff by name, email, or role..."
                className="w-full pl-10 pr-4 py-2 text-xs border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/30 text-slate-800 placeholder:text-slate-400"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {paginatedActiveUsers.length === 0 ? (
              <div className="p-12 text-center text-xs text-slate-400">
                {searchQuery ? 'No active staff match your search.' : 'No active staff members found.'}
              </div>
            ) : (
              paginatedActiveUsers.map((u) => (
                <div
                  key={u.id}
                  className="flex items-center justify-between px-5 py-3.5 hover:bg-slate-50/50 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-slate-900 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">
                      {u.full_name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-slate-800">
                        {u.full_name}
                      </p>
                      <div className="flex items-center gap-2 mt-0.5">
                        {u.email && (
                          <span className="text-xs text-slate-400 font-mono">
                            {u.email}
                          </span>
                        )}
                        {u.location_name && (
                          <span className="text-xs text-indigo-600 font-medium">
                            • {u.location_name}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {editingUserId === u.id ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          value={editUserRole}
                          onChange={(e) => setEditUserRole(e.target.value as UserRole)}
                          className="text-xs px-2 py-1 rounded-lg border border-slate-300 bg-white"
                        >
                          <option value="SCR">SCR</option>
                          <option value="BRANCH_STAFF">Branch Staff</option>
                          <option value="WAREHOUSE_MANAGER">Warehouse Manager</option>
                          <option value="VIEWER">Viewer</option>
                          <option value="ADMIN">Admin</option>
                        </select>
                        <select
                          value={editUserLocation}
                          onChange={(e) => setEditUserLocation(e.target.value)}
                          className="text-xs px-2 py-1 rounded-lg border border-slate-300 bg-white"
                        >
                          <option value="">No branch</option>
                          {locations.map((loc) => (
                            <option key={loc.id} value={loc.id}>
                              {loc.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={processingUserId === u.id}
                          onClick={() => handleSaveActiveUser(u)}
                          className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingUserId(null)}
                          className="px-2 py-1 text-xs font-semibold rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <span
                          className={`text-xs font-semibold rounded-full px-2.5 py-0.5 ${
                            u.role === 'ADMIN'
                              ? 'bg-red-50 text-red-600 border border-red-100'
                              : u.role === 'SCR'
                              ? 'bg-purple-50 text-purple-700 border border-purple-200'
                              : u.role === 'VIEWER'
                              ? 'bg-blue-50 text-blue-600 border border-blue-100'
                              : u.role === 'WAREHOUSE_MANAGER'
                              ? 'bg-indigo-50 text-indigo-600 border border-indigo-100'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          }`}
                        >
                          {u.role === 'VIEWER' ? 'VIEWER' : u.role?.replace('_', ' ')}
                        </span>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingUserId(u.id);
                              setEditUserRole((u.role as UserRole) || 'BRANCH_STAFF');
                              setEditUserLocation(u.location_id || '');
                            }}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
                            title="Edit Role & Branch"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Pagination Controls */}
          {filteredActiveUsers.length > 0 && (
            <div className="px-5 py-3 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50/50">
              <span className="text-xs text-slate-500 font-medium">
                Showing{' '}
                <strong className="text-slate-800">
                  {Math.min((currentPage - 1) * ITEMS_PER_PAGE + 1, filteredActiveUsers.length)}
                </strong>{' '}
                to{' '}
                <strong className="text-slate-800">
                  {Math.min(currentPage * ITEMS_PER_PAGE, filteredActiveUsers.length)}
                </strong>{' '}
                of <strong className="text-slate-800">{filteredActiveUsers.length}</strong> staff
              </span>

              <div className="flex items-center gap-1">
                <button
                  onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
                  disabled={currentPage === 1}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white transition-colors flex items-center gap-1 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Previous
                </button>

                <span className="px-3 py-1 text-xs font-semibold text-slate-700">
                  Page {currentPage} of {totalPages}
                </span>

                <button
                  onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
                  disabled={currentPage === totalPages}
                  className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:hover:bg-white transition-colors flex items-center gap-1 cursor-pointer"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Decline Confirmation Modal ────────────────────────── */}
      <ConfirmModal
        isOpen={!!rejectConfirmUser}
        onClose={() => setRejectConfirmUser(null)}
        onConfirm={handleConfirmReject}
        isLoading={!!processingUserId}
        title="Decline Registration Request"
        message={
          <div className="space-y-2">
            <p>
              Are you sure you want to decline and remove access for{' '}
              <strong className="text-slate-900">{rejectConfirmUser?.full_name}</strong> ({rejectConfirmUser?.email})?
            </p>
            <p className="text-xs text-rose-600 bg-rose-50 p-2.5 rounded-xl border border-rose-100">
              This will reject their registration request and delete their pending account record.
            </p>
          </div>
        }
        confirmText="Yes, Decline Request"
      />

      {/* ── Manual Invite Confirmation Modal ──────────────────── */}
      <ConfirmModal
        isOpen={showInviteConfirm}
        onClose={() => setShowInviteConfirm(false)}
        onConfirm={handleConfirmedInvite}
        isLoading={isPending}
        title="Confirm User Invitation"
        message={
          <div className="space-y-2">
            <p>Are you sure you want to create an account for this user?</p>
            <div className="p-3 bg-slate-50 border border-slate-100 rounded-xl text-xs space-y-1 text-slate-700">
              <p><strong className="text-slate-900">Name:</strong> {inviteName}</p>
              <p><strong className="text-slate-900">Email:</strong> {inviteEmail}</p>
              <p><strong className="text-slate-900">Assigned Role:</strong> {inviteRole}</p>
              {inviteLocation && (
                <p>
                  <strong className="text-slate-900">Assigned Location:</strong>{' '}
                  {locations.find((l) => l.id === inviteLocation)?.name || inviteLocation}
                </p>
              )}
            </div>
          </div>
        }
        confirmText="Yes, Create Account"
      />

      {/* ── Direct Link Modal ─────────────────────────────────── */}
      {generatedLinkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl p-6 max-w-lg w-full shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0">
                  <Check className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">User Account Created!</h3>
                  <p className="text-xs text-slate-500">
                    {generatedLinkModal.name} ({generatedLinkModal.email})
                  </p>
                </div>
              </div>
              <button
                onClick={() => setGeneratedLinkModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-amber-50/80 border border-amber-200 rounded-xl text-xs text-amber-800 space-y-1">
              <p className="font-semibold">Direct Activation Link</p>
              <p className="leading-relaxed">
                Send this link to the user so they can set their password and log in.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Set-Password Invite Link
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={generatedLinkModal.link}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-xl text-slate-700 focus:outline-none select-all"
                />
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(generatedLinkModal.link);
                    setGeneratedLinkModal({ ...generatedLinkModal, copied: true });
                  }}
                  className={`px-3.5 py-2 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer flex-shrink-0 ${
                    generatedLinkModal.copied
                      ? 'bg-emerald-600 text-white'
                      : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                  }`}
                >
                  {generatedLinkModal.copied ? (
                    <>
                      <Check className="w-3.5 h-3.5" /> Copied!
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" /> Copy Link
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setGeneratedLinkModal(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Admin Accessory Deletion Section ──────────────────────────
function AccessoryDeletionSection() {
  const [inbounds, setInbounds] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [isDeleting, setIsDeleting] = useState(false);

  async function load() {
    setLoading(true);
    const prodRes = await listProducts();
    const txnRes = await listInboundTransactions();

    const prods = prodRes.data || [];
    setProducts(prods);

    const txns = (txnRes.data || []).filter((t: any) => {
      const prod = prods.find((p: any) => p.sku === t.sku);
      return prod ? prod.is_serialized === false : false;
    });
    setInbounds(txns);
    setLoading(false);
  }

  useEffect(() => {
    load();
  }, []);

  const [txnToDelete, setTxnToDelete] = useState<any | null>(null);
  const [blockedModalState, setBlockedModalState] = useState<{
    isOpen: boolean;
    trackingNumber?: string | null;
    sku?: string | null;
    modelName?: string | null;
    totalItems?: number;
    customMessage?: string | null;
  }>({ isOpen: false });

  async function handleConfirmDelete() {
    if (!txnToDelete) return;
    const target = txnToDelete;
    setIsDeleting(true);
    const res = await deleteInboundTransaction(target.id);
    setIsDeleting(false);
    if (res.error) {
      setTxnToDelete(null);
      setBlockedModalState({
        isOpen: true,
        trackingNumber: target.tracking_number,
        sku: target.sku,
        modelName: target.model_name,
        totalItems: target.total_items,
        customMessage: res.error,
      });
    } else {
      setTxnToDelete(null);
      await load();
    }
  }

  if (loading || inbounds.length === 0) return null;

  return (
    <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] overflow-hidden border border-slate-100">
      <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-amber-50/10">
        <div>
          <h2 className="text-base font-semibold text-slate-800">
            Admin Stock Adjustments (Accessories)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Delete non-serialized receipts to correct stock errors
          </p>
        </div>
      </div>
      <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
        {inbounds.map((txn) => (
          <div
            key={txn.id}
            className="flex items-center justify-between px-5 py-3.5 hover:bg-slate-50/50"
          >
            <div>
              <p className="text-sm font-semibold text-slate-800">
                {txn.model_name}
              </p>
              <p className="text-xs font-mono text-slate-400 mt-0.5">
                Receipt: {txn.tracking_number} · SKU: {txn.sku}
              </p>
            </div>
            <div className="flex items-center gap-4">
              <div className="text-right">
                <p className="text-sm font-semibold text-slate-800">
                  Qty: {txn.total_items}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">
                  {new Date(txn.created_at).toLocaleDateString('en-GB', {
                    day: 'numeric',
                    month: 'short',
                  })}
                </p>
              </div>
              <button
                onClick={() => setTxnToDelete(txn)}
                disabled={isDeleting}
                className="p-2 text-red-600 hover:text-red-800 hover:bg-red-100/70 border border-red-100 rounded-xl transition-colors cursor-pointer"
                title="Delete accessory receipt"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <ConfirmModal
        isOpen={!!txnToDelete}
        onClose={() => setTxnToDelete(null)}
        onConfirm={handleConfirmDelete}
        isLoading={isDeleting}
        isDestructive={true}
        title="Delete Accessory Receipt"
        message={
          <div className="space-y-2">
            <p>
              Are you sure you want to delete accessory receipt{' '}
              <strong className="font-mono text-slate-800">{txnToDelete?.tracking_number || txnToDelete?.id}</strong>?
            </p>
            <p className="text-xs text-slate-500 leading-relaxed">
              This will remove all {txnToDelete?.total_items} units of {txnToDelete?.model_name} from active inventory.
            </p>
          </div>
        }
        confirmText="Yes, Delete Receipt"
      />

      <InboundDeleteBlockedModal
        isOpen={blockedModalState.isOpen}
        onClose={() => setBlockedModalState((prev) => ({ ...prev, isOpen: false }))}
        trackingNumber={blockedModalState.trackingNumber}
        sku={blockedModalState.sku}
        modelName={blockedModalState.modelName}
        totalItems={blockedModalState.totalItems}
        reason="OUTBOUND_DISPATCHED"
        customMessage={blockedModalState.customMessage}
      />
    </div>
  );
}

// ── Main Settings Page Component with Card-Based Navigation & Breadcrumb UX ──
export default function SettingsPage() {
  const [session, setSession] = useState<any>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  const [productsCount, setProductsCount] = useState(0);
  const [usersCount, setUsersCount] = useState(0);
  const [activeSection, setActiveSection] = useState<
    'overview' | 'skus' | 'locations' | 'staff'
  >('overview');

  useEffect(() => {
    async function load() {
      const s = await getSession();
      setSession(s);
      const locRes = await listLocations();
      setLocations(locRes.data || []);

      const prodRes = await listProducts();
      setProductsCount((prodRes.data || []).length);

      const uRes = await listUsers();
      setUsersCount((uRes.data || []).length);
    }
    load();
  }, []);

  const profile = session?.profile || {
    full_name: 'Loading…',
    role: 'BRANCH_STAFF',
  };
  const isAdmin = profile.role === 'ADMIN';
  const isViewer = profile.role === 'VIEWER';
  const isManager =
    profile.role === 'ADMIN' || profile.role === 'WAREHOUSE_MANAGER';

  if (isViewer) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center p-6 animate-fade-in">
        <div className="w-16 h-16 bg-red-50 text-red-600 rounded-2xl flex items-center justify-center mb-4 border border-red-100 shadow-sm">
          <ShieldAlert className="w-8 h-8" />
        </div>
        <h1 className="text-xl font-bold text-slate-900 mb-2">Access Restricted</h1>
        <p className="text-sm text-slate-500 max-w-md mb-6 leading-relaxed">
          Settings and system configuration are restricted to Admin accounts only. You are currently signed in with a View-Only account.
        </p>
        <Link
          href="/"
          className="px-5 py-2.5 bg-indigo-600 text-white text-sm font-semibold rounded-xl hover:bg-indigo-700 transition-colors shadow-sm shadow-indigo-200"
        >
          Return to Dashboard
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in pb-12">
      {/* ── Header & Breadcrumbs ─────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Settings &amp; Control Panel
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Manage system configurations, SKUs, locations, and staff access.
          </p>
        </div>

        {/* ── BREADCRUMB UX FEATURE ───────────────────────────────────────── */}
        {activeSection !== 'overview' && (
          <div className="flex items-center gap-2 text-xs text-slate-500 font-medium bg-white px-3.5 py-2 rounded-xl border border-slate-200 shadow-sm w-fit">
            <button
              onClick={() => setActiveSection('overview')}
              className="hover:text-indigo-600 transition-colors flex items-center gap-1.5 font-semibold text-slate-600 cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5 text-indigo-600" />
              Settings
            </button>
            <span className="text-slate-300">/</span>
            <span className="text-slate-800 font-bold flex items-center gap-1.5">
              {activeSection === 'skus' && (
                <>
                  <Barcode className="w-3.5 h-3.5 text-indigo-600" /> Product SKU
                  Catalogue
                </>
              )}
              {activeSection === 'locations' && (
                <>
                  <MapPin className="w-3.5 h-3.5 text-emerald-600" /> Operational
                  Locations
                </>
              )}
              {activeSection === 'staff' && (
                <>
                  <Users className="w-3.5 h-3.5 text-violet-600" /> Staff
                  Accounts
                </>
              )}
            </span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: Main Control Panel Content */}
        <div className="lg:col-span-2 space-y-6">
          {/* ── CARD-BASED SETTINGS OVERVIEW HUB ───────────────────────────── */}
          {activeSection === 'overview' && (
            <div className="space-y-4 animate-fade-in">
              <div className="grid grid-cols-1 gap-4">
                {/* CARD 1: Product SKU Catalogue */}
                <div
                  onClick={() => setActiveSection('skus')}
                  className="bg-white rounded-2xl p-6 shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] border border-slate-100 hover:border-indigo-300 hover:shadow-md transition-all cursor-pointer group"
                >
                  <div className="flex items-start justify-between">
                    <div className="flex items-start gap-4">
                      <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl group-hover:scale-105 transition-transform">
                        <Barcode className="w-6 h-6" />
                      </div>
                      <div>
                        <h3 className="text-base font-bold text-slate-800 group-hover:text-indigo-600 transition-colors flex items-center gap-2">
                          Product SKU Catalogue
                        </h3>
                        <p className="text-xs text-slate-500 mt-1 leading-relaxed max-w-md">
                          Manage product models, SKUs, descriptions, low stock
                          alert limits, and custom barcode tags.
                        </p>
                        <div className="mt-3 flex items-center gap-2">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-full bg-indigo-50 text-indigo-700 border border-indigo-100">
                            {productsCount} Registered SKUs
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="p-2 text-slate-400 group-hover:text-indigo-600 group-hover:translate-x-1 transition-all">
                      <ArrowRight className="w-5 h-5" />
                    </div>
                  </div>
                </div>

                {/* CARD 2: Operational Locations */}
                <div
                  onClick={() => setActiveSection('locations')}
                  className="bg-white rounded-2xl p-6 shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] border border-slate-100 hover:border-emerald-300 hover:shadow-md transition-all cursor-pointer group"
                >
                  <div className="flex items-start justify-between">
                    <div className="flex items-start gap-4">
                      <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl group-hover:scale-105 transition-transform">
                        <MapPin className="w-6 h-6" />
                      </div>
                      <div>
                        <h3 className="text-base font-bold text-slate-800 group-hover:text-emerald-600 transition-colors flex items-center gap-2">
                          Operational Locations
                        </h3>
                        <p className="text-xs text-slate-500 mt-1 leading-relaxed max-w-md">
                          Configure central warehouses, distribution hubs, and
                          retail branch locations across Nigeria. Edit branch names
                          and addresses.
                        </p>
                        <div className="mt-3 flex items-center gap-2">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100">
                            {locations.length} Active Locations
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="p-2 text-slate-400 group-hover:text-emerald-600 group-hover:translate-x-1 transition-all">
                      <ArrowRight className="w-5 h-5" />
                    </div>
                  </div>
                </div>

                {/* CARD 3: Staff Accounts & Access */}
                {isAdmin && (
                  <div
                    onClick={() => setActiveSection('staff')}
                    className="bg-white rounded-2xl p-6 shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] border border-slate-100 hover:border-violet-300 hover:shadow-md transition-all cursor-pointer group"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex items-start gap-4">
                        <div className="p-3 bg-violet-50 text-violet-600 rounded-2xl group-hover:scale-105 transition-transform">
                          <Users className="w-6 h-6" />
                        </div>
                        <div>
                          <h3 className="text-base font-bold text-slate-800 group-hover:text-violet-600 transition-colors flex items-center gap-2">
                            Staff Accounts &amp; Access
                          </h3>
                          <p className="text-xs text-slate-500 mt-1 leading-relaxed max-w-md">
                            Invite team members, assign access roles (Admin,
                            Warehouse Manager, Branch Staff), and location
                            permissions.
                          </p>
                          <div className="mt-3 flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-full bg-violet-50 text-violet-700 border border-violet-100">
                              {usersCount} Active Staff Members
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="p-2 text-slate-400 group-hover:text-violet-600 group-hover:translate-x-1 transition-all">
                        <ArrowRight className="w-5 h-5" />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── DEDICATED MODULE VIEWS ────────────────────────────────────── */}
          {activeSection === 'skus' && (
            <div className="space-y-6 animate-fade-in">
              <SkuSection isAdmin={isManager} />
              {isAdmin && <AccessoryDeletionSection />}
            </div>
          )}

          {activeSection === 'locations' && (
            <div className="space-y-6 animate-fade-in">
              <LocationSection isAdmin={isAdmin} />
            </div>
          )}

          {activeSection === 'staff' && (
            <div className="space-y-6 animate-fade-in">
              <UserSection isAdmin={isAdmin} locations={locations} />
            </div>
          )}
        </div>

        {/* Right: Profile Card & Quick Reference */}
        <div className="space-y-6">
          <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] p-5 border border-slate-100">
            <h2 className="text-base font-semibold text-slate-800 mb-4 flex items-center gap-2">
              <User className="w-5 h-5 text-indigo-600" /> Your Profile
            </h2>
            <div className="flex flex-col items-center py-6 text-center">
              <div className="flex items-center justify-center w-16 h-16 rounded-full bg-slate-900 text-white text-xl font-bold shadow-md mb-3">
                {profile.full_name.charAt(0).toUpperCase()}
              </div>
              <p className="text-base font-semibold text-slate-800">
                {profile.full_name}
              </p>
              <p className="text-xs text-slate-400 font-medium font-mono mt-1">
                {session?.user?.email || '—'}
              </p>
            </div>
            <div className="space-y-3 mt-2 border-t border-slate-100 pt-4">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-500">Access Level</span>
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-full px-2 py-0.5">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {profile.role?.replace('_', ' ')}
                </span>
              </div>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-500">System Mode</span>
                <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-full px-2 py-0.5">
                  Connected
                </span>
              </div>
            </div>
          </div>


        </div>
      </div>
    </div>
  );
}
