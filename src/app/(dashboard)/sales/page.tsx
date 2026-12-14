// ============================================================
// PSMI System — Sales Dashboard Page
// ============================================================
// Displays B2B/B2C outbound transactions as sales with KPI
// cards, searchable table, expandable row details, inline
// price editing, and CSV export.
// ============================================================

'use client';

import { useState, useEffect, useTransition, useRef, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  TrendingUp,
  DollarSign,
  ShoppingBag,
  BarChart3,
  Search,
  Download,
  FileSpreadsheet,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Users,
  User,
  Edit3,
  Check,
  X,
  Filter,
  Calendar,
  Package,
  CreditCard,
  FileText,
  Sliders,
  ShieldCheck,
  Clock,
  CheckCircle2,
  AlertCircle,
  CalendarDays,
  Sparkles,
  Copy,
} from 'lucide-react';
import {
  fetchSalesPageData,
  SalesTimeSeriesPoint,
  updateSalePrice,
  updateSaleDate,
  batchUpdateSalePrices,
  updateSaleNotes,
  updateSalePayment,
  exportSalesCSV,
  exportSalesXLSX,
} from '@/actions/sales';
import { formatNaira, formatNairaCompact } from '@/lib/utils/currency';
import { SaleRecord } from '@/lib/types/database';
import { useUser } from '../components/user-context';
import { LoadErrorBanner } from '../components/load-error-banner';
import { fetchReadJson, getCachedRead } from '@/lib/utils/client-read-cache';
import { ModalWrapper } from '../components/modal-wrapper';
import SalesTrendChart from './components/sales-trend-chart';

// ── Route badge config ────────────────────────────────────────
const routeBadge: Record<string, { label: string; color: string; icon: React.ReactNode }> = {
  B2B: { label: 'B2B', color: 'bg-violet-100 text-violet-700', icon: <Users className="w-3 h-3" /> },
  B2C: { label: 'B2C', color: 'bg-emerald-100 text-emerald-700', icon: <User className="w-3 h-3" /> },
};

// ── Precise Date Range & Preset Definitions ───────────────────
export type FilterScope = 'this_week' | 'this_month' | 'custom_date' | 'today' | '7d' | '30d' | 'all';

function getScopeDateRange(
  scope: FilterScope,
  customFrom?: string,
  customTo?: string
): { from?: string; to?: string; filter_mode: 'week' | 'month' | 'today' | 'date_range' | 'preset'; title: string } {
  const now = new Date();

  switch (scope) {
    case 'this_week': {
      // The week ALWAYS starts on Sunday
      const currentDay = now.getDay(); // 0 is Sunday
      const sunday = new Date(now);
      sunday.setDate(now.getDate() - currentDay);
      sunday.setHours(0, 0, 0, 0);

      const saturday = new Date(sunday);
      saturday.setDate(sunday.getDate() + 6);
      saturday.setHours(23, 59, 59, 999);

      const sunLabel = sunday.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
      const satLabel = saturday.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

      return {
        from: sunday.toISOString(),
        to: saturday.toISOString(),
        filter_mode: 'week',
        title: `This Week (${sunLabel} – ${satLabel})`,
      };
    }

    case 'this_month': {
      // 1st of the current month to the last day of the current month
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
      const monthName = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

      return {
        from: startOfMonth.toISOString(),
        to: endOfMonth.toISOString(),
        filter_mode: 'month',
        title: `This Month (${monthName})`,
      };
    }

    case 'today': {
      const startOfDay = new Date(now);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(now);
      endOfDay.setHours(23, 59, 59, 999);
      return {
        from: startOfDay.toISOString(),
        to: endOfDay.toISOString(),
        filter_mode: 'today',
        title: 'Today',
      };
    }

    case 'custom_date': {
      if (customFrom && customTo) {
        const start = new Date(customFrom);
        start.setHours(0, 0, 0, 0);
        const end = new Date(customTo);
        end.setHours(23, 59, 59, 999);
        const fLabel = start.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        const tLabel = end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        return {
          from: start.toISOString(),
          to: end.toISOString(),
          filter_mode: 'date_range',
          title: `${fLabel} – ${tLabel}`,
        };
      }
      return {
        filter_mode: 'date_range',
        title: 'Select Date Range',
      };
    }

    case '7d': {
      const start = new Date(now);
      start.setDate(start.getDate() - 7);
      return {
        from: start.toISOString(),
        to: now.toISOString(),
        filter_mode: 'preset',
        title: 'Last 7 Days',
      };
    }

    case '30d': {
      const start = new Date(now);
      start.setDate(start.getDate() - 30);
      return {
        from: start.toISOString(),
        to: now.toISOString(),
        filter_mode: 'preset',
        title: 'Last 30 Days',
      };
    }

    case 'all':
    default:
      return {
        filter_mode: 'preset',
        title: 'All Time',
      };
  }
}

// ── KPI Card ──────────────────────────────────────────────────
function KpiCard({
  title,
  value,
  subtitle,
  icon,
  accent = 'indigo',
}: {
  title: string;
  value: string;
  subtitle?: string;
  icon: React.ReactNode;
  accent?: 'indigo' | 'emerald' | 'violet' | 'amber';
}) {
  const accentColors = {
    indigo: 'bg-indigo-50 text-indigo-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    violet: 'bg-violet-50 text-violet-600',
    amber: 'bg-amber-50 text-amber-600',
  };

  return (
    <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] border border-slate-100 p-5 flex items-start justify-between">
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">{title}</p>
        <p className="text-2xl font-bold text-slate-900 tracking-tight">{value}</p>
        {subtitle && (
          <p className="text-xs text-slate-500">{subtitle}</p>
        )}
      </div>
      <div className={`p-2.5 rounded-xl ${accentColors[accent]}`}>
        {icon}
      </div>
    </div>
  );
}

// ── Inline Price Editor ───────────────────────────────────────
function InlinePriceEditor({
  transactionId,
  serialNumber,
  currentPrice,
  onSaved,
}: {
  transactionId: string;
  serialNumber: string;
  currentPrice: number | null;
  onSaved: (newPrice: number) => void;
}) {
  const { isViewer } = useUser();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(currentPrice ?? ''));
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (isViewer) {
    return (
      <span className="text-sm font-mono text-slate-800">
        {formatNaira(currentPrice)}
      </span>
    );
  }

  function handleSave() {
    const num = parseFloat(value.replace(/[₦,\s]/g, ''));
    if (isNaN(num) || num < 0) {
      setError('Invalid price');
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await updateSalePrice({
        transaction_id: transactionId,
        serial_number: serialNumber,
        new_price: num,
      });
      if (result.error) {
        setError(result.error);
      } else {
        onSaved(num);
        setEditing(false);
      }
    });
  }

  if (!editing) {
    return (
      <button
        onClick={() => { setEditing(true); setValue(String(currentPrice ?? '')); }}
        className="inline-flex items-center gap-1.5 text-sm font-mono text-slate-800 hover:text-indigo-600 group transition-colors"
        title="Click to edit price"
      >
        {formatNaira(currentPrice)}
        <Edit3 className="w-3 h-3 text-slate-300 group-hover:text-indigo-400 transition-colors" />
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1">
      <div className="relative">
        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">₦</span>
        <input
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSave();
            if (e.key === 'Escape') setEditing(false);
          }}
          className="w-28 pl-6 pr-2 py-1 text-sm font-mono border border-indigo-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30 bg-white"
          autoFocus
        />
      </div>
      <button
        onClick={handleSave}
        disabled={isPending}
        className="p-1 text-emerald-600 hover:bg-emerald-50 rounded-md transition-colors"
      >
        {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
      </button>
      <button
        onClick={() => setEditing(false)}
        className="p-1 text-slate-400 hover:bg-slate-100 rounded-md transition-colors"
      >
        <X className="w-3.5 h-3.5" />
      </button>
      {error && <span className="text-[10px] text-red-500">{error}</span>}
    </div>
  );
}

// ── Inline Date of Sale Editor ─────────────────────────────────
function InlineDateEditor({
  transactionId,
  currentDate,
  onSaved,
}: {
  transactionId: string;
  currentDate: string;
  onSaved: () => void;
}) {
  const { isViewer } = useUser();
  const [editing, setEditing] = useState(false);
  const initialDateStr = (() => {
    try {
      return new Date(currentDate).toISOString().slice(0, 10);
    } catch {
      return '';
    }
  })();
  const [dateValue, setDateValue] = useState(initialDateStr);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const displayFormatted = (() => {
    try {
      return new Date(currentDate).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return currentDate;
    }
  })();

  if (isViewer) {
    return (
      <span className="text-sm text-slate-600 whitespace-nowrap">
        {displayFormatted}
      </span>
    );
  }

  function handleSave(e?: React.MouseEvent | React.FormEvent) {
    if (e) e.stopPropagation();
    if (!dateValue) {
      setError('Required');
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await updateSaleDate({
        transaction_id: transactionId,
        sold_at: dateValue,
      });
      if (res.error) {
        setError(res.error);
      } else {
        setEditing(false);
        onSaved();
      }
    });
  }

  if (!editing) {
    return (
      <button
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
        className="group inline-flex items-center gap-1.5 text-sm text-slate-700 hover:text-indigo-600 transition-colors whitespace-nowrap"
        title="Click to edit date of sale"
      >
        <span>{displayFormatted}</span>
        <Calendar className="w-3.5 h-3.5 text-slate-300 group-hover:text-indigo-500 transition-colors" />
      </button>
    );
  }

  return (
    <div
      className="inline-flex items-center gap-1 bg-white p-1 rounded-lg border border-indigo-200 shadow-sm"
      onClick={(e) => e.stopPropagation()}
    >
      <input
        type="date"
        value={dateValue}
        onChange={(e) => setDateValue(e.target.value)}
        className="px-1.5 py-0.5 text-xs text-slate-800 border border-slate-200 rounded focus:outline-none focus:ring-1 focus:ring-indigo-500 bg-white"
        autoFocus
      />
      <button
        onClick={handleSave}
        disabled={isPending}
        className="p-1 text-emerald-600 hover:bg-emerald-50 rounded transition-colors"
        title="Save date"
      >
        {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
      </button>
      <button
        onClick={(e) => {
          e.stopPropagation();
          setEditing(false);
        }}
        className="p-1 text-slate-400 hover:bg-slate-100 rounded transition-colors"
        title="Cancel"
      >
        <X className="w-3.5 h-3.5" />
      </button>
      {error && <span className="text-[10px] text-rose-500">{error}</span>}
    </div>
  );
}

// ── SKU Batch Price Editor ────────────────────────────────────
function SkuBatchPriceEditor({
  transactionId,
  sku,
  modelName,
  items,
  onSaved,
}: {
  transactionId: string;
  sku: string;
  modelName: string;
  items: Array<{ serial_number: string; sale_price: number | null }>;
  onSaved: () => void;
}) {
  const [mode, setMode] = useState<'total' | 'unit'>('total');
  const [val, setVal] = useState('');
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const currentTotal = items.reduce((sum, i) => sum + (i.sale_price || 0), 0);
  const allPriced = items.every((i) => i.sale_price != null && i.sale_price > 0);

  function handleBatchSave() {
    const raw = parseFloat(val.replace(/[₦,\s]/g, ''));
    if (isNaN(raw) || raw < 0) {
      setError('Please enter a valid positive number');
      return;
    }
    const unitPrice = mode === 'total' ? raw / items.length : raw;
    setError(null);
    startTransition(async () => {
      const result = await batchUpdateSalePrices({
        transaction_id: transactionId,
        serial_numbers: items.map((i) => i.serial_number),
        unit_price: Math.round(unitPrice * 100) / 100,
      });
      if (result.error) {
        setError(result.error);
      } else {
        setVal('');
        onSaved();
      }
    });
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-slate-50/80 border border-slate-200/80 rounded-xl">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-xs text-slate-800">{modelName}</span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-600">{sku}</span>
          <span className="text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-100 px-2 py-0.5 rounded-full">
            {items.length} unit{items.length > 1 ? 's' : ''}
          </span>
        </div>
        <p className="text-[11px] text-slate-500 mt-0.5">
          Subtotal: <strong className="font-mono text-emerald-700">{formatNaira(currentTotal)}</strong>
          {!allPriced && (
            <span className="text-amber-600 font-medium ml-1.5">⚠️ Unpriced items</span>
          )}
        </p>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex rounded-lg border border-slate-200 overflow-hidden bg-white text-[11px] shadow-xs">
          <button
            type="button"
            onClick={() => setMode('total')}
            className={`px-2.5 py-1 transition-colors cursor-pointer ${mode === 'total'
                ? 'bg-indigo-600 text-white font-semibold'
                : 'text-slate-600 hover:bg-slate-50'
              }`}
          >
            Total Price
          </button>
          <button
            type="button"
            onClick={() => setMode('unit')}
            className={`px-2.5 py-1 transition-colors cursor-pointer ${mode === 'unit'
                ? 'bg-indigo-600 text-white font-semibold'
                : 'text-slate-600 hover:bg-slate-50'
              }`}
          >
            Unit Price
          </button>
        </div>

        <div className="relative w-36">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-400">₦</span>
          <input
            type="text"
            value={val}
            onChange={(e) => setVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleBatchSave();
            }}
            placeholder={mode === 'total' ? `Total for ${items.length}` : 'Per unit'}
            className="w-full pl-6 pr-2 py-1 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
          />
        </div>

        <button
          type="button"
          onClick={handleBatchSave}
          disabled={isPending || !val.trim()}
          className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-40 transition-colors shadow-xs cursor-pointer"
        >
          {isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
          Apply
        </button>
      </div>
      {error && <p className="w-full text-[10px] text-red-500">{error}</p>}
    </div>
  );
}

// ── Admin-Only Edit Payment Modal ───────────────────────────────
function EditPaymentModal({
  sale,
  isOpen,
  onClose,
  onSaved,
}: {
  sale: SaleRecord;
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [totalOrderAmount, setTotalOrderAmount] = useState(
    sale.total_order_amount != null ? String(sale.total_order_amount) : String(sale.total_sale)
  );
  const [amountPaid, setAmountPaid] = useState(
    sale.amount_paid != null ? String(sale.amount_paid) : (sale.verified ? String(sale.total_sale) : '0')
  );
  const [totalUnitsOrdered, setTotalUnitsOrdered] = useState(
    sale.total_units_ordered != null ? String(sale.total_units_ordered) : String(sale.items.length)
  );
  const [paymentStatus, setPaymentStatus] = useState<'PAID' | 'PARTIAL' | 'PENDING'>(
    sale.payment_status || (sale.verified ? 'PAID' : 'PENDING')
  );
  const [notes, setNotes] = useState(sale.notes || '');
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const paidNum = parseFloat(amountPaid.replace(/[₦,\s]/g, ''));
    const totalNum = parseFloat(totalOrderAmount.replace(/[₦,\s]/g, ''));
    const unitsNum = parseInt(totalUnitsOrdered, 10);

    if (isNaN(paidNum) || paidNum < 0) {
      setError('Amount paid must be a valid non-negative number.');
      return;
    }
    if (isNaN(totalNum) || totalNum < 0) {
      setError('Total order amount must be a valid non-negative number.');
      return;
    }

    setError(null);
    startTransition(async () => {
      const res = await updateSalePayment({
        transaction_id: sale.transaction_id,
        amount_paid: paidNum,
        payment_status: paymentStatus,
        total_order_amount: totalNum,
        total_units_ordered: !isNaN(unitsNum) && unitsNum > 0 ? unitsNum : sale.items.length,
        notes,
      });

      if (res.error) {
        setError(res.error);
      } else {
        onSaved();
        onClose();
      }
    });
  }

  return (
    <ModalWrapper isOpen={isOpen} onClose={onClose} maxWidth="max-w-lg" zIndex="z-50">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/70">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-indigo-50 text-indigo-600">
            <CreditCard className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-slate-900 text-base">Edit Payment & Terms</h3>
            <p className="text-xs text-slate-500">
              Tracking #{sale.tracking_number || sale.transaction_id.slice(0, 8)} • Admin Exclusive
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <form onSubmit={handleSave} className="p-6 space-y-4">
        {error && (
          <div className="p-3 text-xs bg-rose-50 text-rose-700 border border-rose-200 rounded-xl flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Agreed Total Order Amount (₦)
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-400">₦</span>
              <input
                type="text"
                value={totalOrderAmount}
                onChange={(e) => setTotalOrderAmount(e.target.value)}
                placeholder="e.g. 100,000"
                className="w-full pl-7 pr-3 py-2 text-sm font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 bg-white"
                required
              />
            </div>
            <p className="text-[10px] text-slate-400 mt-1">
              Released Items Value: {formatNaira(sale.total_sale)}
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Total Units in Agreement
            </label>
            <input
                type="number"
                min={sale.items.length}
                value={totalUnitsOrdered}
                onChange={(e) => setTotalUnitsOrdered(e.target.value)}
                placeholder={String(sale.items.length)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 bg-white"
              />
            <p className="text-[10px] text-slate-400 mt-1">
              Currently Released: {sale.items.length} unit{sale.items.length > 1 ? 's' : ''}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Amount Paid So Far (₦)
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-400">₦</span>
              <input
                type="text"
                value={amountPaid}
                onChange={(e) => setAmountPaid(e.target.value)}
                placeholder="0"
                className="w-full pl-7 pr-3 py-2 text-sm font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 bg-white"
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Payment Status
            </label>
            <select
              value={paymentStatus}
              onChange={(e) => setPaymentStatus(e.target.value as any)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 bg-white font-medium"
            >
              <option value="PAID">Paid in Full</option>
              <option value="PARTIAL">Installment / Partial</option>
              <option value="PENDING">Pending / Unpaid</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Payment / Terms Notes
          </label>
          <textarea
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. ₦30k paid, 3 units released. Balance due Oct 15."
            className="w-full p-3 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 bg-white resize-none"
          />
        </div>

        <div className="pt-2 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isPending}
            className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 disabled:opacity-50 transition-colors shadow-sm cursor-pointer"
          >
            {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            Save Payment Details
          </button>
        </div>
      </form>
    </ModalWrapper>
  );
}

// ── Inline Note Editor Component ──────────────────────────────
function SaleNotesSection({
  sale,
  onSaved,
}: {
  sale: SaleRecord;
  onSaved: () => void;
}) {
  const { isViewer } = useUser();
  const [editing, setEditing] = useState(false);
  const [noteText, setNoteText] = useState(sale.notes || '');
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleSaveNote() {
    setError(null);
    startTransition(async () => {
      const res = await updateSaleNotes({
        transaction_id: sale.transaction_id,
        notes: noteText,
      });
      if (res.error) {
        setError(res.error);
      } else {
        setEditing(false);
        onSaved();
      }
    });
  }

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4 text-indigo-600" />
          <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">Sale Notes & Terms</h4>
        </div>
        {!isViewer && !editing && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 transition-colors cursor-pointer"
          >
            <Edit3 className="w-3.5 h-3.5" />
            {sale.notes ? 'Edit Notes' : 'Add Notes'}
          </button>
        )}
      </div>

      {editing ? (
        <div className="space-y-2">
          <textarea
            rows={3}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            placeholder="e.g. Installment schedule, delivery terms, or notes..."
            className="w-full p-2.5 text-xs text-slate-800 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 bg-white resize-none"
            autoFocus
          />
          {error && <p className="text-[10px] text-rose-500">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setNoteText(sale.notes || '');
              }}
              className="px-3 py-1 text-xs text-slate-500 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveNote}
              disabled={isPending}
              className="inline-flex items-center gap-1 px-3 py-1 text-xs font-semibold bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-40 transition-colors cursor-pointer"
            >
              {isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
              Save Notes
            </button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-slate-600 whitespace-pre-wrap leading-relaxed">
          {sale.notes ? (
            sale.notes
          ) : (
            <span className="text-slate-400 italic">No notes recorded for this transaction yet.</span>
          )}
        </p>
      )}
    </div>
  );
}

// ── Serial Number Display & Copy Component for Sale Breakdown ──
function SkuSerialsCell({
  items,
  highlightSerial,
}: {
  items: Array<{
    serial_number: string;
    sale_price: number | null;
  }>;
  highlightSerial?: string;
}) {
  const [copiedSn, setCopiedSn] = useState<string | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);

  // Filter serialized devices vs non-serialized bulk accessories
  const rawSerialized = items.filter(
    (i) => i.serial_number && i.serial_number !== 'N/A' && !i.serial_number.startsWith('NS-')
  );
  const highlightLower = (highlightSerial || '').trim().toLowerCase();
  // Always surface a matched serial first so users don't have to hunt behind "+N more"
  const serializedItems = highlightLower
    ? [...rawSerialized].sort((a, b) => {
        const aMatch = a.serial_number.toLowerCase() === highlightLower ? 1 : 0;
        const bMatch = b.serial_number.toLowerCase() === highlightLower ? 1 : 0;
        return bMatch - aMatch;
      })
    : rawSerialized;
  const nonSerializedCount = items.length - serializedItems.length;

  const handleCopy = (sn: string, e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(sn);
    setCopiedSn(sn);
    setTimeout(() => setCopiedSn(null), 1800);
  };

  const handleCopyAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    const text = serializedItems.map((i) => i.serial_number).join(', ');
    navigator.clipboard.writeText(text);
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 1800);
  };

  if (serializedItems.length === 0 && nonSerializedCount === 0) {
    return <span className="text-xs text-slate-400 italic">—</span>;
  }

  if (serializedItems.length === 0 && nonSerializedCount > 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 bg-slate-100/80 px-2 py-0.5 rounded-md border border-slate-200/60 font-medium">
        <Package className="w-3 h-3 text-slate-400" />
        Non-serialized ({nonSerializedCount} {nonSerializedCount === 1 ? 'unit' : 'units'})
      </span>
    );
  }

  // Show first 2 serials by default if more than 2, with expand toggle
  const displayItems = isExpanded ? serializedItems : serializedItems.slice(0, 2);
  const hasMore = serializedItems.length > 2;

  return (
    <div className="space-y-1.5 py-0.5 max-w-sm">
      <div className="flex flex-wrap items-center gap-1.5">
        {displayItems.map((item) => {
          const isCopied = copiedSn === item.serial_number;
          const isMatched =
            Boolean(highlightLower) && item.serial_number.toLowerCase() === highlightLower;
          return (
            <div
              key={item.serial_number}
              onClick={(e) => handleCopy(item.serial_number, e)}
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-mono font-medium border transition-all cursor-pointer group shadow-2xs select-none ${
                isMatched
                  ? 'bg-teal-100 border-teal-400 text-teal-950 ring-1 ring-teal-400/50'
                  : 'bg-slate-50 hover:bg-indigo-50/80 text-slate-800 border-slate-200/90 hover:border-indigo-300'
              }`}
              title={`Serial: ${item.serial_number}${item.sale_price != null ? ` • ${formatNaira(item.sale_price)}` : ''}\nClick to copy`}
            >
              <span
                className={`select-all tracking-tight font-semibold ${
                  isMatched ? 'text-teal-950' : 'text-slate-900 group-hover:text-indigo-950'
                }`}
              >
                {item.serial_number}
              </span>
              {isMatched && (
                <span className="font-sans text-[10px] font-semibold text-teal-800">
                  Match
                </span>
              )}
              <span
                className={`transition-colors p-0.5 ${
                  isMatched ? 'text-teal-700' : 'text-slate-400 group-hover:text-indigo-600'
                }`}
                aria-label={`Copy ${item.serial_number}`}
              >
                {isCopied ? (
                  <Check className="w-3 h-3 text-emerald-600 stroke-[2.5]" />
                ) : (
                  <Copy className="w-3 h-3 opacity-60 group-hover:opacity-100" />
                )}
              </span>
            </div>
          );
        })}

        {hasMore && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsExpanded(!isExpanded);
            }}
            className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 bg-indigo-50/80 hover:bg-indigo-100 border border-indigo-200/80 rounded px-1.5 py-0.5 transition-colors cursor-pointer"
          >
            {isExpanded ? 'Show less' : `+${serializedItems.length - 2} more`}
          </button>
        )}

        {serializedItems.length > 1 && (
          <button
            type="button"
            onClick={handleCopyAll}
            className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 hover:text-indigo-700 bg-slate-100/90 hover:bg-indigo-50 border border-slate-200/80 hover:border-indigo-200 rounded px-1.5 py-0.5 transition-colors cursor-pointer"
            title="Copy all serial numbers separated by comma"
          >
            {copiedAll ? (
              <>
                <Check className="w-3 h-3 text-emerald-600 stroke-[2.5]" />
                <span className="text-emerald-700">Copied!</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3 text-slate-400" />
                <span>Copy All</span>
              </>
            )}
          </button>
        )}
      </div>

      {nonSerializedCount > 0 && (
        <span className="block text-[10px] text-slate-400 italic">
          + {nonSerializedCount} non-serialized {nonSerializedCount === 1 ? 'unit' : 'units'}
        </span>
      )}
    </div>
  );
}

// ── Expandable Sale Row ───────────────────────────────────────
function SaleRow({
  sale,
  onPriceUpdated,
  defaultExpanded = false,
  highlightSerial,
}: {
  sale: SaleRecord;
  onPriceUpdated: () => void;
  defaultExpanded?: boolean;
  highlightSerial?: string;
}) {
  const { isViewer, isAdmin } = useUser();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [showDevicePrices, setShowDevicePrices] = useState(false);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  const badge = routeBadge[sale.route] || routeBadge.B2C;

  // Group items by SKU for batch editing
  const skuGroups = sale.items.reduce((acc, item) => {
    if (!acc[item.sku]) {
      acc[item.sku] = {
        sku: item.sku,
        model_name: item.model_name,
        items: [],
      };
    }
    acc[item.sku].items.push(item);
    return acc;
  }, {} as Record<string, { sku: string; model_name: string; items: typeof sale.items }>);

  // Financial calculations with backwards-compatible defaults
  const totalAgreed = sale.total_order_amount ?? sale.total_sale;
  const unitsAgreed = sale.total_units_ordered ?? sale.items.length;
  const amountPaid = sale.amount_paid ?? (sale.verified ? totalAgreed : 0);
  const balanceRemaining = Math.max(0, totalAgreed - amountPaid);
  const paymentStatus = sale.payment_status || (sale.verified ? 'PAID' : (amountPaid > 0 ? 'PARTIAL' : 'PENDING'));

  const paymentStatusConfig = {
    PAID: {
      label: 'Paid in Full',
      color: 'bg-emerald-100 text-emerald-800 border-emerald-200',
      icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />,
    },
    PARTIAL: {
      label: 'Installment / Partial',
      color: 'bg-amber-100 text-amber-800 border-amber-200',
      icon: <Clock className="w-3.5 h-3.5 text-amber-600" />,
    },
    PENDING: {
      label: 'Pending Payment',
      color: 'bg-slate-100 text-slate-700 border-slate-200',
      icon: <AlertCircle className="w-3.5 h-3.5 text-slate-500" />,
    },
  }[paymentStatus] || {
    label: 'Pending',
    color: 'bg-slate-100 text-slate-700 border-slate-200',
    icon: <AlertCircle className="w-3.5 h-3.5 text-slate-500" />,
  };

  return (
    <>
      <tr
        className={`transition-colors cursor-pointer border-b border-slate-100 last:border-0 ${
          defaultExpanded
            ? 'bg-teal-50/40 hover:bg-teal-50/60'
            : 'hover:bg-slate-50/60'
        }`}
        onClick={() => setExpanded(!expanded)}
      >
        <td className="px-4 py-3.5 text-sm text-slate-600 whitespace-nowrap">
          <InlineDateEditor
            transactionId={sale.transaction_id}
            currentDate={sale.sold_at || sale.created_at}
            onSaved={onPriceUpdated}
          />
        </td>

        {/* ── Products Sold (Replaces Tracking Number) ─────────── */}
        <td className="px-4 py-3.5">
          {sale.items.length === 0 ? (
            <span className="text-xs text-slate-400 italic">
              {unitsAgreed > 0 ? `${unitsAgreed} ordered (pending allocation)` : 'No products'}
            </span>
          ) : (
            <div className="flex items-center gap-1.5 flex-wrap max-w-[260px]">
              {Object.values(skuGroups).slice(0, 2).map((grp) => {
                const serSns = grp.items.filter((i) => i.serial_number && !i.serial_number.startsWith('NS-')).map((i) => i.serial_number);
                return (
                  <span
                    key={grp.sku}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-medium bg-slate-100 text-slate-800 border border-slate-200/80"
                    title={`${grp.model_name} (${grp.sku}) — ${grp.items.length} unit(s)${serSns.length > 0 ? `\nSN: ${serSns.join(', ')}` : ''}`}
                  >
                    <span className="font-semibold text-indigo-600">{grp.items.length}×</span>
                    <span className="truncate max-w-[120px]">{grp.model_name}</span>
                  </span>
                );
              })}
              {Object.values(skuGroups).length > 2 && (
                <span
                  className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100 cursor-help"
                  title={Object.values(skuGroups).slice(2).map((g) => `${g.items.length}× ${g.model_name}`).join(', ')}
                >
                  +{Object.values(skuGroups).length - 2} more
                </span>
              )}
            </div>
          )}
        </td>

        <td className="px-4 py-3.5">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${badge.color}`}>
            {badge.icon}
            {badge.label}
          </span>
        </td>
        <td className="px-4 py-3.5 text-sm text-slate-700 max-w-[180px] truncate">
          {sale.customer_name || <span className="text-slate-300 italic">No customer</span>}
        </td>
        <td className="px-4 py-3.5 text-sm text-slate-700 max-w-[160px] truncate">
          {sale.sales_manager ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 flex-shrink-0" />
              {sale.sales_manager}
            </span>
          ) : (
            <span className="text-slate-300 italic">—</span>
          )}
        </td>
        <td className="px-4 py-3.5 text-sm text-slate-600 text-center">
          {sale.items.length}
          {unitsAgreed > sale.items.length && (
            <span className="text-[11px] text-slate-400 font-mono"> / {unitsAgreed}</span>
          )}
        </td>
        <td className="px-4 py-3.5 text-sm font-mono font-semibold text-slate-900 text-right">
          {formatNaira(totalAgreed)}
        </td>
        <td className="px-4 py-3.5 text-center">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${paymentStatusConfig.color}`}>
            {paymentStatusConfig.icon}
            {paymentStatusConfig.label}
          </span>
        </td>
        <td className="px-4 py-3.5 text-center">
          <ChevronDown
            className={`w-4 h-4 text-slate-400 inline transition-transform duration-500 ease-in-out ${
              expanded ? 'rotate-180 text-indigo-600' : 'rotate-0'
            }`}
          />
        </td>
      </tr>

      {/* Expanded Order Overview & Details with smooth accordion transition */}
      <tr className="bg-slate-50/50">
        <td colSpan={9} className="p-0">
          <div className={`accordion-grid ${expanded ? 'accordion-open' : ''}`}>
            <div className="accordion-inner p-4 space-y-4">
              {/* ── 1. Order Overview Top Cards ── */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* Order & Customer Card */}
                <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-xs flex flex-col justify-between">
                  <div className="space-y-1">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Customer & Rep</p>
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {sale.customer_name || 'No Customer Specified'}
                    </p>
                    <p className="text-xs text-slate-600">
                      Sales Rep: <strong className="text-slate-800">{sale.sales_manager || 'Not Assigned'}</strong>
                    </p>
                  </div>
                  <div className="pt-2 mt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                    <span>Route: <strong className="text-slate-700">{sale.route}</strong></span>
                    <span>Tracking: <strong className="font-mono text-slate-700">{sale.tracking_number || '—'}</strong></span>
                  </div>
                </div>

                {/* Financial & Terms Status Card */}
                <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-xs flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Payment Status</p>
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${paymentStatusConfig.color}`}>
                        {paymentStatusConfig.label}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between mt-1">
                      <span className="text-xs text-slate-500">Total Agreed:</span>
                      <span className="text-sm font-mono font-bold text-slate-900">{formatNaira(totalAgreed)}</span>
                    </div>
                    <div className="flex items-baseline justify-between mt-0.5">
                      <span className="text-xs text-slate-500">Paid so far:</span>
                      <span className="text-xs font-mono font-semibold text-emerald-700">{formatNaira(amountPaid)}</span>
                    </div>
                    {balanceRemaining > 0 && (
                      <div className="flex items-baseline justify-between mt-0.5">
                        <span className="text-xs text-slate-500">Balance Due:</span>
                        <span className="text-xs font-mono font-semibold text-rose-600">{formatNaira(balanceRemaining)}</span>
                      </div>
                    )}
                  </div>
                  <div className="pt-2 mt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                    <span>Released: <strong className="font-semibold text-indigo-700">{sale.items.length} of {unitsAgreed} Units</strong></span>
                    <span className="text-[10px] text-slate-400">
                      {unitsAgreed > sale.items.length ? '⚠️ Partial Release' : '✓ Fully Released'}
                    </span>
                  </div>
                </div>

                {/* Actions & Control Panel Card */}
                <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-xs flex flex-col justify-between">
                  <div>
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2">Actions</p>
                    <div className="flex flex-col gap-2">
                      {/* Admin-Only Edit Payment Button */}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => setIsPaymentModalOpen(true)}
                          className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors shadow-xs cursor-pointer"
                        >
                          <CreditCard className="w-3.5 h-3.5" />
                          <span>Edit Payment & Terms</span>
                          <span className="text-[9px] uppercase px-1.5 py-0.2 rounded bg-indigo-800/60 ml-auto font-mono">
                            Admin
                          </span>
                        </button>
                      )}

                      {/* Admin-Only Modify Device Prices Toggle */}
                      {isAdmin && Object.keys(skuGroups).length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowDevicePrices(!showDevicePrices)}
                          className={`w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg transition-colors border cursor-pointer ${
                            showDevicePrices
                              ? 'bg-slate-800 text-white border-slate-800 shadow-xs'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <Sliders className="w-3.5 h-3.5 text-slate-400" />
                          <span>{showDevicePrices ? 'Close Batch Price Editor' : 'Quick Batch Price Adjuster'}</span>
                          <span className="text-[9px] uppercase px-1.5 py-0.2 rounded bg-slate-200 text-slate-700 ml-auto font-mono">
                            Admin
                          </span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="pt-2 mt-2 border-t border-slate-100 text-[10px] text-slate-400 flex items-center justify-between">
                    <span>Recorded by {sale.user_name}</span>
                    {sale.verified && <span className="text-emerald-600 font-medium">✓ Verified</span>}
                  </div>
                </div>
              </div>

              {/* ── 2. Products Sold in this Sale (Clean SKU & Amount Summary) ── */}
              <div className="rounded-xl border border-slate-200 overflow-hidden bg-white shadow-xs">
                <div className="px-4 py-2.5 bg-slate-50/90 border-b border-slate-200 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Package className="w-4 h-4 text-indigo-600" />
                    <span className="text-xs font-bold text-slate-800">
                      Products Sold in this Sale ({Object.keys(skuGroups).length} product{Object.keys(skuGroups).length !== 1 ? 's' : ''}, {sale.items.length} unit{sale.items.length !== 1 ? 's' : ''})
                    </span>
                  </div>
                  <span className="text-xs font-mono font-semibold text-slate-700">
                    Total Amount: <strong className="text-indigo-700">{formatNaira(sale.total_sale)}</strong>
                  </span>
                </div>

                {Object.keys(skuGroups).length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-400">
                    No physical units have been dispatched yet for this sale order.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left">
                      <thead>
                        <tr className="bg-white border-b border-slate-100 text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                          <th className="px-4 py-2.5">Product Model</th>
                          <th className="px-4 py-2.5">SKU Code</th>
                          <th className="px-4 py-2.5 min-w-[200px]">Serial Number(s) (SN)</th>
                          <th className="px-4 py-2.5 text-center">Quantity Sold</th>
                          <th className="px-4 py-2.5 text-right">Avg Unit Price</th>
                          <th className="px-4 py-2.5 text-right">Total Amount Sold (₦)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {Object.values(skuGroups).map((grp) => {
                          const skuTotalAmount = grp.items.reduce((sum, i) => sum + (i.sale_price || 0), 0);
                          const avgUnitPrice = grp.items.length > 0 ? skuTotalAmount / grp.items.length : 0;
                          const hasUnpriced = grp.items.some((i) => i.sale_price == null || i.sale_price === 0);

                          return (
                            <tr key={grp.sku} className="hover:bg-slate-50/60 transition-colors">
                              <td className="px-4 py-3 align-middle">
                                <span className="text-xs font-bold text-slate-800 block">
                                  {grp.model_name}
                                </span>
                              </td>
                              <td className="px-4 py-3 align-middle">
                                <span className="text-xs font-mono font-medium text-slate-600 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200/60">
                                  {grp.sku}
                                </span>
                              </td>
                              <td className="px-4 py-3 align-middle">
                                <SkuSerialsCell
                                  items={grp.items}
                                  highlightSerial={highlightSerial}
                                />
                              </td>
                              <td className="px-4 py-3 text-center align-middle">
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100">
                                  {grp.items.length} {grp.items.length === 1 ? 'unit' : 'units'}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right align-middle">
                                <span className="text-xs font-mono text-slate-700">
                                  {formatNaira(avgUnitPrice)}
                                </span>
                                {hasUnpriced && (
                                  <span className="block text-[10px] text-amber-600 font-medium">⚠️ Unpriced unit</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right align-middle">
                                <span className="text-xs font-mono font-bold text-slate-900">
                                  {formatNaira(skuTotalAmount)}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* ── 3. Dedicated Notes & Terms Section ── */}
              <SaleNotesSection sale={sale} onSaved={onPriceUpdated} />

              {/* ── 4. Admin Batch Price Adjuster (ON-DEMAND) ── */}
              {isAdmin && showDevicePrices && Object.keys(skuGroups).length > 0 && (
                <div className="space-y-3 pt-1 animate-in fade-in-50 duration-150">
                  <div className="p-3.5 bg-indigo-50/40 border border-indigo-100 rounded-xl space-y-2.5">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-slate-800">Quick Batch Price Update by Model / SKU:</p>
                      <span className="text-[10px] text-indigo-600 font-medium">Updates all units for that SKU in this transaction</span>
                    </div>
                    {Object.values(skuGroups).map((group) => (
                      <SkuBatchPriceEditor
                        key={group.sku}
                        transactionId={sale.transaction_id}
                        sku={group.sku}
                        modelName={group.model_name}
                        items={group.items}
                        onSaved={onPriceUpdated}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </td>
      </tr>

      {/* Admin Payment Modal */}
      {isAdmin && isPaymentModalOpen && (
        <EditPaymentModal
          sale={sale}
          isOpen={isPaymentModalOpen}
          onClose={() => setIsPaymentModalOpen(false)}
          onSaved={onPriceUpdated}
        />
      )}
    </>
  );
}

// ── Main Sales Page Inner (reads URL deep-link params) ────────
function SalesPageInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const urlSn = (searchParams.get('sn') || '').trim();
  const urlSaleId = (searchParams.get('saleId') || '').trim();

  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [stats, setStats] = useState<{
    total_revenue: number;
    total_cost: number;
    gross_profit: number;
    profit_margin: number;
    units_sold: number;
    transaction_count: number;
    cash_collected: number;
    balance_due: number;
  } | null>(null);

  // Time Series Chart State
  const [chartData, setChartData] = useState<SalesTimeSeriesPoint[]>([]);
  const [chartMeta, setChartMeta] = useState<{
    period_total: number;
    period_units: number;
    period_txns: number;
    average_per_bucket: number;
    peak_bucket: { label: string; amount: number } | null;
  }>({
    period_total: 0,
    period_units: 0,
    period_txns: 0,
    average_per_bucket: 0,
    peak_bucket: null,
  });
  const [chartLoading, setChartLoading] = useState(true);

  // Filter States (default to 'all' when arriving from a serial / sale deep-link)
  const [filterScope, setFilterScope] = useState<FilterScope>(() =>
    urlSn || urlSaleId ? 'all' : 'this_week'
  );
  const [customFromDate, setCustomFromDate] = useState<string>('');
  const [customToDate, setCustomToDate] = useState<string>('');
  const [routeFilter, setRouteFilter] = useState<'all' | 'B2B' | 'B2C'>('all');
  const [searchQuery, setSearchQuery] = useState(() => urlSn);
  const [activeHighlightSn, setActiveHighlightSn] = useState(() => urlSn);
  const [activeTargetSaleId, setActiveTargetSaleId] = useState(() => urlSaleId);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'xlsx' | null>(null);
  const didMountSearchRef = useRef(false);
  const ITEMS_PER_PAGE = 20;
  const currentScopeConfig = getScopeDateRange(filterScope, customFromDate, customToDate);

  // Sync if user navigates to another ?sn=... / ?saleId=... while already on /sales
  useEffect(() => {
    if (urlSn || urlSaleId) {
      setFilterScope('all');
      setSearchQuery(urlSn);
      setActiveHighlightSn(urlSn);
      setActiveTargetSaleId(urlSaleId);
      setCurrentPage(1);
    }
  }, [urlSn, urlSaleId]);

  function clearDeepLinkFilter() {
    setSearchQuery('');
    setActiveHighlightSn('');
    setActiveTargetSaleId('');
    setCurrentPage(1);
    if (urlSn || urlSaleId) {
      router.replace('/sales');
    }
  }

  async function fetchData(opts?: { bypassCache?: boolean }) {
    // If user selected custom_date filter, do NOT trigger loading or queries until BOTH customFromDate and customToDate are filled!
    if (filterScope === 'custom_date' && (!customFromDate || !customToDate)) {
      setLoading(false);
      setChartLoading(false);
      setSales([]);
      setTotalCount(0);
      setStats(null);
      setChartData([]);
      setChartMeta({
        period_total: 0,
        period_units: 0,
        period_txns: 0,
        average_per_bucket: 0,
        peak_bucket: null,
      });
      return;
    }

    const range = getScopeDateRange(filterScope, customFromDate, customToDate);
    const route = routeFilter !== 'all' ? routeFilter : undefined;
    const qs = new URLSearchParams({
      limit: String(ITEMS_PER_PAGE),
      offset: String((currentPage - 1) * ITEMS_PER_PAGE),
      filter_mode: range.filter_mode,
    });
    if (range.from) qs.set('from_date', range.from);
    if (range.to) qs.set('to_date', range.to);
    if (route) qs.set('route', route);
    if (searchQuery) qs.set('search', searchQuery);
    const url = `/api/read/sales?${qs.toString()}`;

    const applyResult = (result: any) => {
      if (result.error) setLoadError(result.error);
      else setLoadError(null);
      setSales(result.sales || []);
      setTotalCount(result.total || 0);
      setStats(result.stats || null);
      setChartData(result.chart?.data || []);
      setChartMeta({
        period_total: result.chart?.period_total || 0,
        period_units: result.chart?.period_units || 0,
        period_txns: result.chart?.period_txns || 0,
        average_per_bucket: result.chart?.average_per_bucket || 0,
        peak_bucket: result.chart?.peak_bucket || null,
      });
    };

    if (!opts?.bypassCache) {
      const cached = getCachedRead<any>(url);
      if (cached) {
        applyResult(cached);
        setLoading(false);
        setChartLoading(false);
        fetchReadJson<any>(url, { bypassCache: true })
          .then((fresh) => {
            if (fresh && !fresh.error) applyResult(fresh);
          })
          .catch(() => {});
        return;
      }
    }

    setLoading(true);
    setChartLoading(true);
    setLoadError(null);

    try {
      const result = await fetchReadJson<any>(url, { bypassCache: opts?.bypassCache });
      applyResult(result);
    } catch (err: any) {
      console.error('Failed to fetch sales data:', err);
      setLoadError(err?.message || 'Unable to load sales data right now.');
    } finally {
      setLoading(false);
      setChartLoading(false);
    }
  }

  useEffect(() => {
    // If Date Filter is selected, do NOT start loading or fetching until the FULL range (both From and To dates) is entered!
    if (filterScope === 'custom_date' && (!customFromDate || !customToDate)) {
      setLoading(false);
      setChartLoading(false);
      setSales([]);
      setTotalCount(0);
      setStats(null);
      setChartData([]);
      setChartMeta({
        period_total: 0,
        period_units: 0,
        period_txns: 0,
        average_per_bucket: 0,
        peak_bucket: null,
      });
      return;
    }
    fetchData();
  }, [filterScope, customFromDate, customToDate, routeFilter, currentPage]);

  useEffect(() => {
    // Skip duplicate fetch on initial mount (handled by the filterScope/currentPage effect above)
    if (!didMountSearchRef.current) {
      didMountSearchRef.current = true;
      return;
    }
    const timeout = setTimeout(() => {
      setCurrentPage(1);
      if (filterScope === 'custom_date' && (!customFromDate || !customToDate)) {
        return;
      }
      fetchData();
    }, 400);
    return () => clearTimeout(timeout);
  }, [searchQuery]);

  async function handleExport(format: 'csv' | 'xlsx') {
    if (exportingFormat) return;
    setExportingFormat(format);
    try {
      const range = getScopeDateRange(filterScope, customFromDate, customToDate);
      const route = routeFilter !== 'all' ? routeFilter : undefined;
      const search = searchQuery || undefined;
      const dateStr = new Date().toISOString().slice(0, 10);

      if (format === 'csv') {
        const result = await exportSalesCSV({
          from_date: range.from,
          to_date: range.to,
          route,
          search,
        });
        if (result.csv) {
          const blob = new Blob([result.csv], { type: 'text/csv;charset=utf-8;' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `psmi-sales-${filterScope}-${dateStr}.csv`;
          a.click();
          URL.revokeObjectURL(url);
        }
      } else {
        const result = await exportSalesXLSX({
          from_date: range.from,
          to_date: range.to,
          route,
          search,
        });
        if (result.base64) {
          const byteCharacters = atob(result.base64);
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
          a.download = `psmi-sales-${filterScope}-${dateStr}.xlsx`;
          a.click();
          URL.revokeObjectURL(url);
        }
      }
    } catch (err) {
      console.error('Export error:', err);
    } finally {
      setExportingFormat(null);
    }
  }

  const totalPages = Math.ceil(totalCount / ITEMS_PER_PAGE) || 1;

  // Filter Preset Definitions
  const primaryFilters: { key: FilterScope; label: string; icon?: React.ReactNode; hint: string }[] = [
    { key: 'this_week', label: 'This Week', hint: 'Starts on Sunday' },
    { key: 'this_month', label: 'This Month', hint: 'Full calendar month' },
    { key: 'today', label: 'Today', hint: 'Pacing for current day' },
    { key: 'custom_date', label: 'Date Filter', hint: 'Pick specific date or range' },
  ];

  const secondaryPresets: { key: FilterScope; label: string }[] = [
    { key: '7d', label: '7 Days' },
    { key: '30d', label: '30 Days' },
    { key: 'all', label: 'All Time' },
  ];

  return (
    <div className="space-y-6 animate-fade-in">
      {loadError && (
        <LoadErrorBanner
          title="Could not load sales records"
          message={loadError}
          autoRetryOnce={false}
          onRetry={() => fetchData({ bypassCache: true })}
        />
      )}
      {/* ── Page Header ──────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Sales</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Track revenue velocity, analyze products sold, and monitor installment balances.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => handleExport('csv')}
            disabled={!!exportingFormat || sales.length === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold bg-white text-slate-700 border border-slate-200 rounded-xl hover:bg-slate-50 hover:border-slate-300 disabled:opacity-50 transition-all shadow-xs flex-shrink-0 cursor-pointer"
            title="Export sales data as CSV spreadsheet"
          >
            {exportingFormat === 'csv' ? (
              <Loader2 className="w-4 h-4 animate-spin text-slate-500" />
            ) : (
              <Download className="w-4 h-4 text-slate-500" />
            )}
            Export CSV
          </button>
          <button
            onClick={() => handleExport('xlsx')}
            disabled={!!exportingFormat || sales.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 disabled:opacity-50 transition-all shadow-sm shadow-emerald-200 flex-shrink-0 cursor-pointer"
            title="Export sales data as formatted Excel Table (.xlsx)"
          >
            {exportingFormat === 'xlsx' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-4 h-4" />
            )}
            Export Excel (.xlsx)
          </button>
        </div>
      </div>

      {/* ── Filters & Controls Bar ────────────────────────────── */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3 sm:p-4 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Main Scope Tabs */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1 hidden sm:inline">
              Period:
            </span>
            <div className="flex items-center p-1 bg-slate-100/90 rounded-xl gap-1">
              {primaryFilters.map((tab) => {
                const isActive = filterScope === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setFilterScope(tab.key);
                      setCurrentPage(1);
                    }}
                    title={tab.hint}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                      isActive
                        ? 'bg-white text-indigo-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/50'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Quick Presets Dropdown/Pills */}
            <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 p-1 rounded-xl">
              {secondaryPresets.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => {
                    setFilterScope(p.key);
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                    filterScope === p.key
                      ? 'bg-slate-800 text-white font-semibold shadow-xs'
                      : 'text-slate-500 hover:text-slate-800 hover:bg-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Right: Route & Search */}
          <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
            {/* Route filter */}
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
              {(['all', 'B2B', 'B2C'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => {
                    setRouteFilter(r);
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                    routeFilter === r
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {r === 'all' ? 'All' : r}
                </button>
              ))}
            </div>

            {/* Search */}
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  if (!val.trim() && (activeHighlightSn || activeTargetSaleId)) {
                    setActiveHighlightSn('');
                    setActiveTargetSaleId('');
                  }
                }}
                placeholder="Search customer, rep, model, SKU, serial number..."
                className="w-full pl-9 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 focus:bg-white transition-all shadow-xs"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={clearDeepLinkFilter}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Custom Date Range Picker Bar (Shown when Date Filter is selected) */}
        {filterScope === 'custom_date' && (
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-3 animate-in fade-in-50 duration-150">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <CalendarDays className="w-4 h-4 text-indigo-600" />
              <span>Filter by Date Range:</span>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400">From:</span>
                <input
                  type="date"
                  value={customFromDate}
                  onChange={(e) => {
                    setCustomFromDate(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="px-2.5 py-1 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400">To:</span>
                <input
                  type="date"
                  value={customToDate}
                  onChange={(e) => {
                    setCustomToDate(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="px-2.5 py-1 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400"
                />
              </div>
              {(customFromDate || customToDate) && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomFromDate('');
                    setCustomToDate('');
                  }}
                  className="text-xs text-rose-600 hover:underline px-2 py-1 cursor-pointer"
                >
                  Clear Date
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── Interactive Sales Amount vs. Time Chart (Positioned Directly Under Filters) ── */}
      <SalesTrendChart
        data={chartData}
        periodTotal={chartMeta.period_total}
        periodUnits={chartMeta.period_units}
        periodTxns={chartMeta.period_txns}
        averagePerBucket={chartMeta.average_per_bucket}
        peakBucket={chartMeta.peak_bucket}
        filterMode={currentScopeConfig.filter_mode}
        periodTitle={currentScopeConfig.title}
        loading={chartLoading}
      />

      {/* ── KPI Summary Cards ─────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="Total Revenue"
          value={stats ? formatNairaCompact(stats.total_revenue) : '—'}
          subtitle={stats ? `${stats.transaction_count} transaction(s)` : undefined}
          icon={<DollarSign className="w-5 h-5" />}
          accent="indigo"
        />
        <KpiCard
          title="Cash Collected"
          value={stats ? formatNairaCompact(stats.cash_collected) : '—'}
          subtitle={stats && stats.total_revenue > 0 ? `${Math.round((stats.cash_collected / stats.total_revenue) * 100)}% of total sales` : undefined}
          icon={<CheckCircle2 className="w-5 h-5" />}
          accent="emerald"
        />
        <KpiCard
          title="Balance Due"
          value={stats ? formatNairaCompact(stats.balance_due) : '—'}
          subtitle={stats && stats.balance_due > 0 ? 'Pending installment payments' : 'All accounts settled'}
          icon={<Clock className="w-5 h-5" />}
          accent="amber"
        />
        <KpiCard
          title="Units Sold"
          value={stats ? stats.units_sold.toLocaleString() : '—'}
          subtitle={stats ? `${stats.gross_profit > 0 ? `${stats.profit_margin}% margin` : 'Released items'}` : undefined}
          icon={<Package className="w-5 h-5" />}
          accent="violet"
        />
      </div>

      {/* ── Sales Transactions Table ──────────────────────────── */}
      <div className="bg-white rounded-2xl shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] border border-slate-100 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-800">Sales Transactions</h2>
              <p className="text-xs text-slate-500">{totalCount} sale(s) found in {currentScopeConfig.title}</p>
            </div>
          </div>

          {activeHighlightSn && (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-teal-50 border border-teal-200 text-xs text-teal-900">
              <span>
                Filtered to serial{' '}
                <strong className="font-mono font-semibold text-teal-950">{activeHighlightSn}</strong>
              </span>
              <button
                type="button"
                onClick={clearDeepLinkFilter}
                className="inline-flex items-center gap-0.5 font-semibold text-teal-800 hover:text-teal-950 underline cursor-pointer"
              >
                Clear
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="w-6 h-6 text-slate-300 animate-spin" />
          </div>
        ) : sales.length === 0 ? (
          <div className="text-center py-16">
            <ShoppingBag className="w-10 h-10 text-slate-200 mx-auto mb-3" />
            <p className="text-sm text-slate-400">
              {filterScope === 'custom_date' && (!customFromDate || !customToDate)
                ? 'Please select both a From and To date above to view sales records.'
                : 'No sales found for the selected filters.'}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200">
                    <th className="px-4 py-3 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Date</th>
                    <th className="px-4 py-3 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Products Sold</th>
                    <th className="px-4 py-3 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Route</th>
                    <th className="px-4 py-3 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Customer</th>
                    <th className="px-4 py-3 text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Sales Manager</th>
                    <th className="px-4 py-3 text-[10px] font-semibold text-slate-500 uppercase tracking-wider text-center">Items</th>
                    <th className="px-4 py-3 text-[10px] font-semibold text-slate-500 uppercase tracking-wider text-right">Total (₦)</th>
                    <th className="px-4 py-3 text-[10px] font-semibold text-slate-500 uppercase tracking-wider text-center">Status</th>
                    <th className="px-4 py-3 w-10" />
                  </tr>
                </thead>
                <tbody>
                  {sales.map((sale) => {
                    const isMatchedSale = Boolean(
                      (activeTargetSaleId && sale.transaction_id === activeTargetSaleId) ||
                        (activeHighlightSn &&
                          sale.items.some(
                            (i) => i.serial_number.toLowerCase() === activeHighlightSn.toLowerCase()
                          ))
                    );
                    return (
                      <SaleRow
                        key={sale.transaction_id}
                        sale={sale}
                        onPriceUpdated={fetchData}
                        defaultExpanded={isMatchedSale}
                        highlightSerial={activeHighlightSn || undefined}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100">
                <span className="text-xs text-slate-400">
                  Page {currentPage} of {totalPages}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 disabled:opacity-30 transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 disabled:opacity-30 transition-colors cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default function SalesPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6 pb-12 animate-pulse">
          <div className="h-10 w-64 bg-slate-200/70 rounded-xl" />
          <div className="h-32 bg-white border border-slate-200 rounded-2xl" />
          <div className="h-72 bg-white border border-slate-200 rounded-2xl" />
        </div>
      }
    >
      <SalesPageInner />
    </Suspense>
  );
}
