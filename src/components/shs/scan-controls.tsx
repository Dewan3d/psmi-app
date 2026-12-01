'use client';

// ============================================================
// PSMI System — Reusable Mobile-First Scan Controls
// ============================================================
// 1. BranchCombobox      — Fused searchable dropdown (type OR pick)
// 2. ReasonSelectorModal — Crisp bottom-sheet / modal with Confirm CTA
// 3. MultiAccessorySheet — Multi-select accessory picker with inline steppers
// ============================================================

import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Building2,
  ChevronDown,
  X,
  Check,
  Search,
  Package,
} from 'lucide-react';
import type { ReturnReason } from '@/lib/types/database';

export interface BranchOption {
  id: string;
  name: string;
  type: string;
}

export interface AccessoryProductOption {
  sku: string;
  model_name: string;
}

export interface ReasonMeta {
  value: ReturnReason;
  label: string;
  description: string;
  requiresOrderNo: boolean | 'conditional';
}

export const SCAN_REASON_OPTIONS: ReasonMeta[] = [
  {
    value: 'BRANCH_TRANSFER',
    label: 'Transfer to Branch',
    description: 'Moving unsold stock to another branch or HQ Warehouse.',
    requiresOrderNo: false,
  },
  {
    value: 'FAULTY_REPLACEMENT',
    label: 'Customer Replacement',
    description: 'Unit replaced for a customer — requires CRM Order #.',
    requiresOrderNo: true,
  },
  {
    value: 'REPOSSESSED',
    label: 'Repossession / Recovery',
    description: 'Recovered customer device — held separately in Repossessed stock.',
    requiresOrderNo: true,
  },
  {
    value: 'FAULTY_DEFECT',
    label: 'Faulty / Damaged Device',
    description: 'Defective unit (either customer-returned or unsold DOA).',
    requiresOrderNo: 'conditional',
  },
];

// ── 1. FUSED SEARCHABLE BRANCH COMBOBOX ────────────────────────
export function BranchCombobox({
  label,
  placeholder = 'Type branch name or tap to browse...',
  options,
  value,
  onChange,
  accent = 'indigo',
}: {
  label?: string;
  placeholder?: string;
  options: BranchOption[];
  value: string;
  onChange: (id: string) => void;
  accent?: 'indigo' | 'emerald';
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedOption = useMemo(
    () => options.find((o) => o.id === value) || null,
    [options, value]
  );

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // Keep input text synced when value changes externally
  useEffect(() => {
    if (!open) {
      setQuery(selectedOption ? selectedOption.name : '');
    }
  }, [selectedOption, open]);

  // Close on outside click
  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener('mousedown', handleOutside);
    }
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    // If the input text exactly equals the selected branch name, show all options so user can switch easily
    if (!q || (selectedOption && q === selectedOption.name.toLowerCase())) {
      return options;
    }
    return options.filter(
      (o) => o.name.toLowerCase().includes(q) || o.type.toLowerCase().includes(q)
    );
  }, [options, query, selectedOption]);

  const ringClass =
    accent === 'emerald'
      ? 'focus-within:ring-2 focus-within:ring-emerald-500/40 focus-within:border-emerald-500'
      : 'focus-within:ring-2 focus-within:ring-indigo-500/40 focus-within:border-indigo-500';

  const activeBgClass =
    accent === 'emerald'
      ? 'bg-emerald-50 text-emerald-900'
      : 'bg-indigo-50 text-indigo-900';

  const checkClass = accent === 'emerald' ? 'text-emerald-600' : 'text-indigo-600';

  return (
    <div ref={containerRef} className="relative w-full min-w-0">
      {label && (
        <label className="block text-xs font-semibold text-slate-700 mb-1.5">{label}</label>
      )}

      <div
        className={`flex items-center gap-2 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 transition ${ringClass}`}
      >
        <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          value={query}
          onFocus={() => {
            setOpen(true);
            // Select all text on focus so typing immediately filters cleanly
            inputRef.current?.select();
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
            if (!e.target.value.trim()) onChange('');
          }}
          placeholder={placeholder}
          className="flex-1 min-w-0 text-sm font-medium text-slate-900 placeholder:text-slate-400 bg-transparent focus:outline-none"
        />

        {(query || value) && (
          <button
            type="button"
            onClick={() => {
              onChange('');
              setQuery('');
              setOpen(true);
              inputRef.current?.focus();
            }}
            className="p-1 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer shrink-0"
            aria-label="Clear branch selection"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            setOpen((prev) => !prev);
            if (!open) inputRef.current?.focus();
          }}
          className="p-1 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer shrink-0"
          aria-label="Toggle branch list"
        >
          <ChevronDown
            className={`w-4 h-4 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 right-0 mt-1.5 z-40 bg-white border border-slate-200 rounded-xl shadow-xl max-h-64 overflow-y-auto divide-y divide-slate-100"
        >
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500">
              No branch matches &ldquo;{query}&rdquo;
            </div>
          ) : (
            filtered.map((opt) => {
              const isSelected = opt.id === value;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    onChange(opt.id);
                    setQuery(opt.name);
                    setOpen(false);
                  }}
                  className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                    isSelected ? activeBgClass : 'hover:bg-slate-50 text-slate-900'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{opt.name}</p>
                    <p className="text-[11px] text-slate-500">{opt.type}</p>
                  </div>
                  {isSelected && <Check className={`w-4 h-4 shrink-0 ${checkClass}`} />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

// ── 2. REASON SELECTOR MODAL / BOTTOM SHEET ────────────────────
export function ReasonSelectorModal({
  isOpen,
  initialValue,
  onClose,
  onConfirm,
}: {
  isOpen: boolean;
  initialValue: ReturnReason | '';
  onClose: () => void;
  onConfirm: (reason: ReturnReason) => void;
}) {
  const [draft, setDraft] = useState<ReturnReason | ''>(initialValue);

  useEffect(() => {
    if (isOpen) setDraft(initialValue);
  }, [isOpen, initialValue]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reason-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 overflow-hidden apple-page-forward"
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-2">
          <h3 id="reason-modal-title" className="text-base font-bold text-slate-900">
            Select Dispatch Reason
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-2 max-h-[60vh] overflow-y-auto">
          {SCAN_REASON_OPTIONS.map((opt) => {
            const selected = draft === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setDraft(opt.value)}
                className={`w-full p-3.5 rounded-xl border text-left transition flex items-start justify-between gap-3 cursor-pointer ${
                  selected
                    ? 'border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900">{opt.label}</p>
                  <p className="text-xs text-slate-500 mt-0.5">{opt.description}</p>
                </div>
                <span
                  className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 mt-0.5 transition ${
                    selected
                      ? 'bg-indigo-600 border-indigo-600 text-white'
                      : 'border-slate-300 bg-white'
                  }`}
                >
                  {selected && <Check className="w-3 h-3" />}
                </span>
              </button>
            );
          })}
        </div>

        <div className="p-4 border-t border-slate-100 bg-slate-50/60 flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!draft}
            onClick={() => {
              if (draft) onConfirm(draft);
            }}
            className="flex-1 py-2.5 px-4 text-sm font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm cursor-pointer disabled:opacity-40"
          >
            Confirm Reason
          </button>
        </div>
      </div>
    </div>
  );
}

// ── 3. MULTI-SELECT ACCESSORIES SHEET ──────────────────────────
export function MultiAccessorySheet({
  isOpen,
  products,
  currentItems,
  onClose,
  onSave,
}: {
  isOpen: boolean;
  products: AccessoryProductOption[];
  currentItems: Array<{ sku: string; qty: number }>;
  onClose: () => void;
  onSave: (items: Array<{ sku: string; qty: number }>) => void;
}) {
  const [search, setSearch] = useState('');
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});

  useEffect(() => {
    if (isOpen) {
      const next: Record<string, number> = {};
      for (const item of currentItems) {
        if (item.qty > 0) next[item.sku] = item.qty;
      }
      setQtyMap(next);
      setSearch('');
    }
  }, [isOpen, currentItems]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) => p.sku.toLowerCase().includes(q) || p.model_name.toLowerCase().includes(q)
    );
  }, [products, search]);

  const summary = useMemo(() => {
    const list = Object.entries(qtyMap)
      .filter(([, q]) => q > 0)
      .map(([sku, qty]) => ({ sku, qty }));
    const totalUnits = list.reduce((sum, x) => sum + x.qty, 0);
    return { list, skuCount: list.length, totalUnits };
  }, [qtyMap]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="accessories-sheet-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 flex flex-col max-h-[85vh] overflow-hidden apple-page-forward"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Package className="w-4 h-4 text-indigo-600 shrink-0" />
            <h3 id="accessories-sheet-title" className="text-base font-bold text-slate-900 truncate">
              Add Accessories
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search */}
        <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/50 shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search accessory SKU or name..."
              className="w-full text-xs pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        </div>

        {/* Multi-Select List with Inline Steppers */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 px-4">
          {filtered.length === 0 ? (
            <p className="py-10 text-center text-xs text-slate-400">
              No accessories match &ldquo;{search}&rdquo;.
            </p>
          ) : (
            filtered.map((p) => {
              const qty = qtyMap[p.sku] || 0;
              return (
                <div
                  key={p.sku}
                  className="py-3 flex items-center justify-between gap-3 min-w-0"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-xs font-bold text-slate-900 truncate">{p.sku}</p>
                    <p className="text-[11px] text-slate-500 truncate">{p.model_name}</p>
                  </div>

                  <div className="flex items-center border border-slate-300 rounded-xl bg-white overflow-hidden shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setQtyMap((m) => ({
                          ...m,
                          [p.sku]: Math.max(0, (m[p.sku] || 0) - 1),
                        }))
                      }
                      className="w-9 h-9 text-sm font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                      aria-label={`Decrease ${p.sku}`}
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={qty}
                      onChange={(e) =>
                        setQtyMap((m) => ({
                          ...m,
                          [p.sku]: Math.max(0, parseInt(e.target.value, 10) || 0),
                        }))
                      }
                      className={`w-11 h-9 text-xs text-center font-bold focus:outline-none ${
                        qty > 0 ? 'text-indigo-700 bg-indigo-50/50' : 'text-slate-700 bg-white'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setQtyMap((m) => ({
                          ...m,
                          [p.sku]: (m[p.sku] || 0) + 1,
                        }))
                      }
                      className="w-9 h-9 text-sm font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                      aria-label={`Increase ${p.sku}`}
                    >
                      +
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Sticky Footer */}
        <div className="p-4 border-t border-slate-100 bg-slate-50/70 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onSave(summary.list);
              onClose();
            }}
            className="flex-1 py-2.5 px-4 text-sm font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm cursor-pointer"
          >
            {summary.skuCount > 0
              ? `Save ${summary.skuCount} Accessory SKU${summary.skuCount === 1 ? '' : 's'} (${summary.totalUnits} units)`
              : 'Done (0 selected)'}
          </button>
        </div>
      </div>
    </div>
  );
}
