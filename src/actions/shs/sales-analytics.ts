'use server';

// ============================================================
// PSMI System — SHS Sales Analytics Server Actions
// ============================================================
// Multi-horizon branch sales analytics (Daily / Weekly / Monthly /
// Quarterly / Yearly / Custom) + server-paginated sale-by-sale
// detail ledger + 2-sheet Excel export.
// Powered by pre-aggregated `sales_analytics_rollup_v1` + indexed
// `shs_sales` queries (sub-second reads, zero 1,000-row caps).
// ============================================================

import * as XLSX from 'xlsx';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { canonicalizeGroundZeroBranch, isAccessorySku } from '@/lib/shs/ground-zero-engine';
import {
  fetchAllParallel,
  getCachedSalesDailyRollup,
  getLiveSkuLabel,
  isHqEntity,
  parseSaleProductDetail,
  type SalesDailyTuple,
} from '@/lib/shs/live-ledger-engine';

export type SalesGranularity = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY' | 'CUSTOM';
export type SalesStatusFilter =
  | 'PAID'
  | 'ALL'
  | 'PENDING'
  | 'FULLY_PAID'
  | 'NORMAL'
  | 'OVERDUE'
  | 'RECOVERED';

export interface SalesTrendPoint {
  key: string;
  label: string;
  shortLabel: string;
  startDate: string;
  endDate: string;
  paidUnits: number;
  paidAmount: number;
  pendingUnits: number;
  isSelected: boolean;
}

export interface BranchSalesLeaderRow {
  branch: string;
  paidUnits: number;
  paidAmount: number;
  prevPaidUnits: number;
  deltaPct: number | null;
  pendingUnits: number;
  sharePct: number;
}

export interface SalesBundleBreakdownRow {
  productName: string;
  units: number;
  amount: number;
  sharePct: number;
}

export interface SalesDsaLeaderboardRow {
  name: string;
  branch: string;
  units: number;
  amount: number;
  sharePct: number;
}

export interface SalesAnalyticsOverview {
  ok: boolean;
  error?: string;
  selectedBranch: string;
  granularity: SalesGranularity;
  periodLabel: string;
  startDate: string;
  endDate: string;
  prevPeriodLabel: string;
  prevStartDate: string;
  prevEndDate: string;
  earliestDate: string;
  latestDate: string;
  branches: string[];
  kpis: {
    paidUnits: number;
    prevPaidUnits: number;
    unitsDeltaPct: number | null;
    paidAmount: number;
    prevPaidAmount: number;
    amountDeltaPct: number | null;
    avgAmountPerOrder: number;
    dailyPace: number;
    daysInPeriod: number;
    pendingUnits: number;
    activeBranchesCount: number;
    topPerformer: {
      kind: 'BRANCH' | 'DSA';
      name: string;
      units: number;
      amount: number;
      sharePct: number;
    } | null;
  };
  trendSeries: SalesTrendPoint[];
  branchLeaderboard: BranchSalesLeaderRow[];
  topBundles: SalesBundleBreakdownRow[];
  topDsas: SalesDsaLeaderboardRow[];
  statusBreakdown: {
    fullyPaid: number;
    normal: number;
    overdue: number;
    recovered: number;
    pending: number;
  };
}

export interface SalesOrderDecomposedItem {
  sku: string;
  label: string;
  category: 'SHS' | 'ACCESSORY';
  qty: number;
}

export interface SalesAnalyticsOrderRow {
  orderNo: string;
  orderDate: string;
  dateOnly: string;
  branch: string;
  customerName: string;
  dsaName: string;
  commissionName: string | null;
  sn: string | null;
  productName: string;
  productDetail: string | null;
  orderStatus: string;
  isPaid: boolean;
  amountPaid: number;
  decomposedItems: SalesOrderDecomposedItem[];
}

export interface SalesAnalyticsOrdersPage {
  ok: boolean;
  error?: string;
  rows: SalesAnalyticsOrderRow[];
  total: number;
  page: number;
  pageSize: number;
}

// ── Date Helpers (Pure UTC YYYY-MM-DD arithmetic, zero TZ drift) ──
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseYmd(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

function toYmd(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(ymd: string, delta: number): string {
  const d = parseYmd(ymd);
  d.setUTCDate(d.getUTCDate() + delta);
  return toYmd(d);
}

function addMonths(year: number, monthIdx0: number, deltaMonths: number): { year: number; monthIdx0: number } {
  const d = new Date(Date.UTC(year, monthIdx0 + deltaMonths, 1));
  return { year: d.getUTCFullYear(), monthIdx0: d.getUTCMonth() };
}

function endOfMonthYmd(year: number, monthIdx0: number): string {
  const d = new Date(Date.UTC(year, monthIdx0 + 1, 0));
  return toYmd(d);
}

function getMondayOfWeek(ymd: string): string {
  const d = parseYmd(ymd);
  const dow = d.getUTCDay(); // 0=Sun..6=Sat
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setUTCDate(d.getUTCDate() + diff);
  return toYmd(d);
}

function formatDayShort(ymd: string): string {
  const d = parseYmd(ymd);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${SHORT_MONTHS[d.getUTCMonth()]}`;
}

function formatDayFull(ymd: string): string {
  const d = parseYmd(ymd);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function formatMonthLabel(year: number, monthIdx0: number): string {
  return `${SHORT_MONTHS[monthIdx0]} ${year}`;
}

function daysBetweenInclusive(startYmd: string, endYmd: string): number {
  const ms = parseYmd(endYmd).getTime() - parseYmd(startYmd).getTime();
  return Math.max(1, Math.round(ms / 86400_000) + 1);
}

function computeDeltaPct(curr: number, prev: number): number | null {
  if (prev === 0) return curr > 0 ? 100 : null;
  return Math.round(((curr - prev) / prev) * 1000) / 10;
}

function isValidYmd(s?: string | null): s is string {
  return Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s.trim()));
}

function resolvePeriodWindows(params: {
  granularity: SalesGranularity;
  anchorDate: string;
  customFrom?: string;
  customTo?: string;
  earliestDate: string;
  latestDate: string;
}): {
  startDate: string;
  endDate: string;
  periodLabel: string;
  prevStartDate: string;
  prevEndDate: string;
  prevPeriodLabel: string;
  buckets: Array<{ key: string; label: string; shortLabel: string; startDate: string; endDate: string; isSelected: boolean }>;
} {
  const { granularity, earliestDate, latestDate } = params;
  const anchor = isValidYmd(params.anchorDate) ? params.anchorDate.trim() : latestDate;

  if (granularity === 'DAILY') {
    const startDate = anchor;
    const endDate = anchor;
    const prevStartDate = addDays(anchor, -1);
    const prevEndDate = prevStartDate;
    const buckets = [];
    for (let i = 13; i >= 0; i--) {
      const d = addDays(anchor, -i);
      buckets.push({
        key: d,
        label: formatDayFull(d),
        shortLabel: formatDayShort(d),
        startDate: d,
        endDate: d,
        isSelected: d === anchor,
      });
    }
    return {
      startDate,
      endDate,
      periodLabel: formatDayFull(anchor),
      prevStartDate,
      prevEndDate,
      prevPeriodLabel: formatDayShort(prevStartDate),
      buckets,
    };
  }

  if (granularity === 'WEEKLY') {
    const mon = getMondayOfWeek(anchor);
    const sun = addDays(mon, 6);
    const prevMon = addDays(mon, -7);
    const prevSun = addDays(mon, -1);
    const buckets = [];
    for (let i = 11; i >= 0; i--) {
      const wStart = addDays(mon, -i * 7);
      const wEnd = addDays(wStart, 6);
      buckets.push({
        key: wStart,
        label: `${formatDayShort(wStart)} – ${formatDayFull(wEnd)}`,
        shortLabel: formatDayShort(wStart),
        startDate: wStart,
        endDate: wEnd,
        isSelected: wStart === mon,
      });
    }
    return {
      startDate: mon,
      endDate: sun,
      periodLabel: `${formatDayShort(mon)} – ${formatDayFull(sun)}`,
      prevStartDate: prevMon,
      prevEndDate: prevSun,
      prevPeriodLabel: `Wk ${formatDayShort(prevMon)}`,
      buckets,
    };
  }

  if (granularity === 'MONTHLY') {
    const d = parseYmd(anchor);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const startDate = toYmd(new Date(Date.UTC(y, m, 1)));
    const endDate = endOfMonthYmd(y, m);
    const prev = addMonths(y, m, -1);
    const prevStartDate = toYmd(new Date(Date.UTC(prev.year, prev.monthIdx0, 1)));
    const prevEndDate = endOfMonthYmd(prev.year, prev.monthIdx0);

    const buckets = [];
    for (let i = 11; i >= 0; i--) {
      const bm = addMonths(y, m, -i);
      const bStart = toYmd(new Date(Date.UTC(bm.year, bm.monthIdx0, 1)));
      const bEnd = endOfMonthYmd(bm.year, bm.monthIdx0);
      buckets.push({
        key: `${bm.year}-${String(bm.monthIdx0 + 1).padStart(2, '0')}`,
        label: formatMonthLabel(bm.year, bm.monthIdx0),
        shortLabel: `${SHORT_MONTHS[bm.monthIdx0]} '${String(bm.year).slice(-2)}`,
        startDate: bStart,
        endDate: bEnd,
        isSelected: bm.year === y && bm.monthIdx0 === m,
      });
    }
    return {
      startDate,
      endDate,
      periodLabel: formatMonthLabel(y, m),
      prevStartDate,
      prevEndDate,
      prevPeriodLabel: formatMonthLabel(prev.year, prev.monthIdx0),
      buckets,
    };
  }

  if (granularity === 'QUARTERLY') {
    const d = parseYmd(anchor);
    const y = d.getUTCFullYear();
    const q = Math.floor(d.getUTCMonth() / 3); // 0..3
    const qStartMonth = q * 3;
    const startDate = toYmd(new Date(Date.UTC(y, qStartMonth, 1)));
    const endDate = endOfMonthYmd(y, qStartMonth + 2);
    const prevQ = addMonths(y, qStartMonth, -3);
    const prevQNum = Math.floor(prevQ.monthIdx0 / 3) + 1;
    const prevStartDate = toYmd(new Date(Date.UTC(prevQ.year, prevQ.monthIdx0, 1)));
    const prevEndDate = endOfMonthYmd(prevQ.year, prevQ.monthIdx0 + 2);

    const buckets = [];
    for (let i = 7; i >= 0; i--) {
      const bq = addMonths(y, qStartMonth, -i * 3);
      const qNum = Math.floor(bq.monthIdx0 / 3) + 1;
      const bStart = toYmd(new Date(Date.UTC(bq.year, bq.monthIdx0, 1)));
      const bEnd = endOfMonthYmd(bq.year, bq.monthIdx0 + 2);
      buckets.push({
        key: `${bq.year}-Q${qNum}`,
        label: `Q${qNum} ${bq.year} (${SHORT_MONTHS[bq.monthIdx0]}–${SHORT_MONTHS[bq.monthIdx0 + 2]})`,
        shortLabel: `Q${qNum} '${String(bq.year).slice(-2)}`,
        startDate: bStart,
        endDate: bEnd,
        isSelected: bq.year === y && bq.monthIdx0 === qStartMonth,
      });
    }
    return {
      startDate,
      endDate,
      periodLabel: `Q${q + 1} ${y} (${SHORT_MONTHS[qStartMonth]}–${SHORT_MONTHS[qStartMonth + 2]})`,
      prevStartDate,
      prevEndDate,
      prevPeriodLabel: `Q${prevQNum} ${prevQ.year}`,
      buckets,
    };
  }

  if (granularity === 'YEARLY') {
    const y = parseYmd(anchor).getUTCFullYear();
    const startDate = `${y}-01-01`;
    const endDate = `${y}-12-31`;
    const prevY = y - 1;
    const minY = Math.min(y, parseYmd(earliestDate).getUTCFullYear());
    const maxY = Math.max(y, parseYmd(latestDate).getUTCFullYear());
    const buckets = [];
    for (let yr = minY; yr <= maxY; yr++) {
      buckets.push({
        key: String(yr),
        label: `${yr} Full Year`,
        shortLabel: String(yr),
        startDate: `${yr}-01-01`,
        endDate: `${yr}-12-31`,
        isSelected: yr === y,
      });
    }
    return {
      startDate,
      endDate,
      periodLabel: `${y} Full Year`,
      prevStartDate: `${prevY}-01-01`,
      prevEndDate: `${prevY}-12-31`,
      prevPeriodLabel: String(prevY),
      buckets,
    };
  }

  // CUSTOM
  let startDate = isValidYmd(params.customFrom) ? params.customFrom.trim() : addDays(latestDate, -29);
  let endDate = isValidYmd(params.customTo) ? params.customTo.trim() : latestDate;
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }
  const spanDays = daysBetweenInclusive(startDate, endDate);
  const prevEndDate = addDays(startDate, -1);
  const prevStartDate = addDays(prevEndDate, -(spanDays - 1));

  const buckets: Array<{
    key: string;
    label: string;
    shortLabel: string;
    startDate: string;
    endDate: string;
    isSelected: boolean;
  }> = [];

  if (spanDays <= 45) {
    for (let i = 0; i < spanDays; i++) {
      const d = addDays(startDate, i);
      buckets.push({
        key: d,
        label: formatDayFull(d),
        shortLabel: formatDayShort(d),
        startDate: d,
        endDate: d,
        isSelected: true,
      });
    }
  } else if (spanDays <= 180) {
    let cur = getMondayOfWeek(startDate);
    while (cur <= endDate) {
      const wStart = cur < startDate ? startDate : cur;
      const wEndRaw = addDays(cur, 6);
      const wEnd = wEndRaw > endDate ? endDate : wEndRaw;
      buckets.push({
        key: cur,
        label: `${formatDayShort(wStart)} – ${formatDayFull(wEnd)}`,
        shortLabel: formatDayShort(wStart),
        startDate: wStart,
        endDate: wEnd,
        isSelected: true,
      });
      cur = addDays(cur, 7);
    }
  } else {
    const sd = parseYmd(startDate);
    let cy = sd.getUTCFullYear();
    let cm = sd.getUTCMonth();
    while (toYmd(new Date(Date.UTC(cy, cm, 1))) <= endDate) {
      const mStartRaw = toYmd(new Date(Date.UTC(cy, cm, 1)));
      const mEndRaw = endOfMonthYmd(cy, cm);
      const mStart = mStartRaw < startDate ? startDate : mStartRaw;
      const mEnd = mEndRaw > endDate ? endDate : mEndRaw;
      buckets.push({
        key: `${cy}-${String(cm + 1).padStart(2, '0')}`,
        label: formatMonthLabel(cy, cm),
        shortLabel: `${SHORT_MONTHS[cm]} '${String(cy).slice(-2)}`,
        startDate: mStart,
        endDate: mEnd,
        isSelected: true,
      });
      const next = addMonths(cy, cm, 1);
      cy = next.year;
      cm = next.monthIdx0;
    }
  }

  return {
    startDate,
    endDate,
    periodLabel: `${formatDayFull(startDate)} – ${formatDayFull(endDate)}`,
    prevStartDate,
    prevEndDate,
    prevPeriodLabel: `${formatDayShort(prevStartDate)} – ${formatDayShort(prevEndDate)}`,
    buckets,
  };
}

// Fast date-bounded `shs_sales` loader (1 query for <= 1,000 rows; parallel waves for larger periods)
async function fetchScopedSalesRows(startDate: string, endDate: string) {
  const admin = createAdminClient();
  const startIso = `${startDate}T00:00:00.000Z`;
  const endIso = `${endDate}T23:59:59.999Z`;
  const pageSize = 1000;

  const buildPage = (from: number, to: number) =>
    admin
      .from('shs_sales')
      .select(
        'order_no, order_date, customer_name, dsa_name, commission_name, branch, sn, product_name, product_detail, order_status, amount_paid'
      )
      .gte('order_date', startIso)
      .lte('order_date', endIso)
      .order('order_date', { ascending: false })
      .order('order_no', { ascending: false })
      .range(from, to);

  const first = await buildPage(0, pageSize - 1);
  if (first.error) {
    console.error('[fetchScopedSalesRows] Supabase error:', first.error.message);
    return [];
  }
  const firstRows = first.data || [];
  if (firstRows.length < pageSize) return firstRows;

  const rest = await fetchAllParallel(
    (from, to) => buildPage(from + pageSize, to + pageSize),
    6,
    pageSize
  );
  return [...firstRows, ...rest];
}

// Build staff -> canonical branch fallback lookup (cached via small roster load only when needed)
async function loadStaffBranchFallbackMap(): Promise<Map<string, string>> {
  const admin = createAdminClient();
  const roster = await fetchAllParallel(
    (from, to) =>
      admin
        .from('shs_staff_roster')
        .select('staff_name, branch, is_active')
        .order('id', { ascending: true })
        .range(from, to),
    3,
    1000
  );
  const map = new Map<string, string>();
  for (const r of roster) {
    const nk = String(r.staff_name || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (!nk) continue;
    const c = canonicalizeGroundZeroBranch(r.branch);
    if (!c.isUnclaimed && (!map.has(nk) || r.is_active)) {
      map.set(nk, c.branch);
    }
  }
  return map;
}

function classifySaleStatus(orderStatus?: string | null, amountPaid?: number | null) {
  const st = String(orderStatus || '').trim().toLowerCase();
  const amt = Number(amountPaid || 0);
  const isVoid = st.includes('refund') || st.includes('cancel');
  const isPending = !isVoid && (amt <= 0 || st.includes('pending'));
  const isPaid = !isVoid && !isPending;
  const isFullyPaid = isPaid && st.includes('fully paid');
  const isRecovered = isPaid && st.includes('recover');
  const isOverdue = isPaid && st.includes('overdue') && !st.includes('previously');
  const isNormal = isPaid && !isFullyPaid && !isRecovered && !isOverdue;
  return { isVoid, isPending, isPaid, isFullyPaid, isRecovered, isOverdue, isNormal };
}

function matchesStatusFilter(
  filter: SalesStatusFilter,
  cls: ReturnType<typeof classifySaleStatus>
): boolean {
  if (cls.isVoid) return false;
  switch (filter) {
    case 'PAID':
      return cls.isPaid;
    case 'PENDING':
      return cls.isPending;
    case 'FULLY_PAID':
      return cls.isFullyPaid;
    case 'NORMAL':
      return cls.isNormal;
    case 'OVERDUE':
      return cls.isOverdue;
    case 'RECOVERED':
      return cls.isRecovered;
    case 'ALL':
    default:
      return true;
  }
}

function parseDecomposedItems(
  productDetail?: string | null,
  productNames?: Map<string, string>
): SalesOrderDecomposedItem[] {
  const raw = String(productDetail || '').trim();
  if (!raw) return [];
  const parsed = parseSaleProductDetail(raw);
  const items: SalesOrderDecomposedItem[] = [];
  if (parsed.primaryUnitSku) {
    items.push({
      sku: parsed.primaryUnitSku,
      label: getLiveSkuLabel(parsed.primaryUnitSku, productNames),
      category: 'SHS',
      qty: 1,
    });
  }
  for (const acc of parsed.accessories) {
    items.push({
      sku: acc.sku,
      label: getLiveSkuLabel(acc.sku, productNames),
      category: isAccessorySku(acc.sku) ? 'ACCESSORY' : 'SHS',
      qty: acc.qty,
    });
  }
  return items;
}

// ── 1. Sales Analytics Overview (KPIs, Trend, Leaderboard, Bundles, DSAs) ──
export async function getSalesAnalyticsOverviewAction(params: {
  branch?: string;
  granularity?: SalesGranularity;
  anchorDate?: string;
  customFrom?: string;
  customTo?: string;
  forceFresh?: boolean;
}): Promise<SalesAnalyticsOverview> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getSalesAnalyticsOverview',
    resourceTable: 'shs_sales',
  });

  const emptyOverview = (err: string): SalesAnalyticsOverview => ({
    ok: false,
    error: err,
    selectedBranch: params.branch || 'ALL',
    granularity: params.granularity || 'MONTHLY',
    periodLabel: '—',
    startDate: '',
    endDate: '',
    prevPeriodLabel: '—',
    prevStartDate: '',
    prevEndDate: '',
    earliestDate: '',
    latestDate: '',
    branches: [],
    kpis: {
      paidUnits: 0,
      prevPaidUnits: 0,
      unitsDeltaPct: null,
      paidAmount: 0,
      prevPaidAmount: 0,
      amountDeltaPct: null,
      avgAmountPerOrder: 0,
      dailyPace: 0,
      daysInPeriod: 1,
      pendingUnits: 0,
      activeBranchesCount: 0,
      topPerformer: null,
    },
    trendSeries: [],
    branchLeaderboard: [],
    topBundles: [],
    topDsas: [],
    statusBreakdown: { fullyPaid: 0, normal: 0, overdue: 0, recovered: 0, pending: 0 },
  });

  if (!auth.ok) return emptyOverview(auth.error);

  try {
    const rollup = await getCachedSalesDailyRollup({ forceFresh: params.forceFresh });
    const cleanBranch = (params.branch || 'ALL').trim();
    const isAll = cleanBranch.toUpperCase() === 'ALL';
    const targetBranchCanon = isAll
      ? 'ALL'
      : canonicalizeGroundZeroBranch(cleanBranch).branch || cleanBranch;
    const targetBranchIdx = isAll
      ? -1
      : rollup.branches.findIndex((b) => b.toLowerCase() === targetBranchCanon.toLowerCase());

    const granularity: SalesGranularity = params.granularity || 'MONTHLY';
    const win = resolvePeriodWindows({
      granularity,
      anchorDate: params.anchorDate || rollup.latestDate,
      customFrom: params.customFrom,
      customTo: params.customTo,
      earliestDate: rollup.earliestDate,
      latestDate: rollup.latestDate,
    });

    // Aggregate active period, previous period, branch leaderboard, and trend buckets in 1 pass
    let paidUnits = 0;
    let paidAmount = 0;
    let prevPaidUnits = 0;
    let prevPaidAmount = 0;
    let pendingUnits = 0;
    let fullyPaid = 0;
    let normal = 0;
    let overdue = 0;
    let recovered = 0;

    const branchCurr = new Map<number, { units: number; amount: number; pending: number }>();
    const branchPrev = new Map<number, number>();
    const activeBranchSet = new Set<number>();

    const trendSeries: SalesTrendPoint[] = win.buckets.map((b) => ({
      ...b,
      paidUnits: 0,
      paidAmount: 0,
      pendingUnits: 0,
    }));

    const minHorizon = trendSeries.length > 0 ? trendSeries[0].startDate : win.startDate;
    const maxHorizon =
      trendSeries.length > 0 ? trendSeries[trendSeries.length - 1].endDate : win.endDate;

    for (const tuple of rollup.daily as SalesDailyTuple[]) {
      const [bIdx, date, pUnits, pAmt, pend, fp, norm, ovd, rec] = tuple;
      const inCurr = date >= win.startDate && date <= win.endDate;
      const inPrev = date >= win.prevStartDate && date <= win.prevEndDate;

      // Always track network-wide branch leaderboard in active & previous period
      if (inCurr) {
        const prevB = branchCurr.get(bIdx) || { units: 0, amount: 0, pending: 0 };
        prevB.units += pUnits;
        prevB.amount += pAmt;
        prevB.pending += pend;
        branchCurr.set(bIdx, prevB);
        if (pUnits > 0) activeBranchSet.add(bIdx);
      }
      if (inPrev && pUnits > 0) {
        branchPrev.set(bIdx, (branchPrev.get(bIdx) || 0) + pUnits);
      }

      // Filter scope for KPIs, status mix, and trend series
      if (!isAll && bIdx !== targetBranchIdx) continue;

      if (inCurr) {
        paidUnits += pUnits;
        paidAmount += pAmt;
        pendingUnits += pend;
        fullyPaid += fp;
        normal += norm;
        overdue += ovd;
        recovered += rec;
      }
      if (inPrev) {
        prevPaidUnits += pUnits;
        prevPaidAmount += pAmt;
      }

      if (date >= minHorizon && date <= maxHorizon) {
        for (const tp of trendSeries) {
          if (date >= tp.startDate && date <= tp.endDate) {
            tp.paidUnits += pUnits;
            tp.paidAmount += pAmt;
            tp.pendingUnits += pend;
            break;
          }
        }
      }
    }

    // Build full Branch Sales Leaderboard for the selected period
    let networkCurrTotal = 0;
    for (const v of branchCurr.values()) networkCurrTotal += v.units;

    const branchLeaderboard: BranchSalesLeaderRow[] = rollup.branches
      .map((br, idx) => {
        const curr = branchCurr.get(idx) || { units: 0, amount: 0, pending: 0 };
        const prevU = branchPrev.get(idx) || 0;
        return {
          branch: br,
          paidUnits: curr.units,
          paidAmount: curr.amount,
          prevPaidUnits: prevU,
          deltaPct: computeDeltaPct(curr.units, prevU),
          pendingUnits: curr.pending,
          sharePct: networkCurrTotal > 0 ? Math.round((curr.units / networkCurrTotal) * 1000) / 10 : 0,
        };
      })
      .filter((r) => r.paidUnits > 0 || r.prevPaidUnits > 0 || r.pendingUnits > 0)
      .sort((a, b) => b.paidUnits - a.paidUnits || b.paidAmount - a.paidAmount || a.branch.localeCompare(b.branch));

    // Scoped period query for Top Product Bundles & Top DSAs
    const scopedRaw = await fetchScopedSalesRows(win.startDate, win.endDate);
    let staffFallback: Map<string, string> | null = null;
    const needsFallback = scopedRaw.some((r) => canonicalizeGroundZeroBranch(r.branch, r.order_date).isUnclaimed);
    if (needsFallback) {
      staffFallback = await loadStaffBranchFallbackMap();
    }

    const bundleMap = new Map<string, { units: number; amount: number }>();
    const dsaMap = new Map<string, { name: string; branch: string; units: number; amount: number }>();

    for (const s of scopedRaw) {
      const cls = classifySaleStatus(s.order_status, s.amount_paid);
      if (!cls.isPaid) continue;

      const bCanon = canonicalizeGroundZeroBranch(s.branch, s.order_date);
      const rawAgent = String(s.commission_name || s.dsa_name || 'Direct / Branch Sale').trim();
      const agentNorm = rawAgent.replace(/\s+/g, ' ').toLowerCase();
      const effBranch = !bCanon.isUnclaimed
        ? bCanon.branch
        : staffFallback?.get(agentNorm) || '';
      if (!effBranch || isHqEntity(effBranch)) continue;
      if (!isAll && effBranch.toLowerCase() !== targetBranchCanon.toLowerCase()) continue;

      const amt = Math.round(Number(s.amount_paid || 0));
      const pName = String(s.product_name || 'Standard SHS Bundle').trim();
      const prevBund = bundleMap.get(pName) || { units: 0, amount: 0 };
      prevBund.units += 1;
      prevBund.amount += amt;
      bundleMap.set(pName, prevBund);

      if (agentNorm && agentNorm !== 'direct / branch sale') {
        const dKey = `${effBranch}|||${agentNorm}`;
        const prevD = dsaMap.get(dKey) || { name: rawAgent, branch: effBranch, units: 0, amount: 0 };
        prevD.units += 1;
        prevD.amount += amt;
        dsaMap.set(dKey, prevD);
      }
    }

    const topBundles: SalesBundleBreakdownRow[] = Array.from(bundleMap.entries())
      .map(([productName, v]) => ({
        productName,
        units: v.units,
        amount: v.amount,
        sharePct: paidUnits > 0 ? Math.round((v.units / paidUnits) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.units - a.units || b.amount - a.amount)
      .slice(0, 10);

    const topDsas: SalesDsaLeaderboardRow[] = Array.from(dsaMap.values())
      .map((v) => ({
        ...v,
        sharePct: paidUnits > 0 ? Math.round((v.units / paidUnits) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.units - a.units || b.amount - a.amount)
      .slice(0, 12);

    // Clamp effective elapsed days for pace calculation when period extends past latestDate
    const effectiveEndForPace = win.endDate > rollup.latestDate && win.startDate <= rollup.latestDate
      ? rollup.latestDate
      : win.endDate;
    const daysInPeriod = daysBetweenInclusive(win.startDate, effectiveEndForPace);
    const dailyPace = Math.round((paidUnits / daysInPeriod) * 10) / 10;

    let topPerformer: SalesAnalyticsOverview['kpis']['topPerformer'] = null;
    if (isAll && branchLeaderboard.length > 0 && branchLeaderboard[0].paidUnits > 0) {
      const topB = branchLeaderboard[0];
      topPerformer = {
        kind: 'BRANCH',
        name: topB.branch,
        units: topB.paidUnits,
        amount: topB.paidAmount,
        sharePct: topB.sharePct,
      };
    } else if (!isAll && topDsas.length > 0) {
      const topD = topDsas[0];
      topPerformer = {
        kind: 'DSA',
        name: topD.name,
        units: topD.units,
        amount: topD.amount,
        sharePct: topD.sharePct,
      };
    }

    return {
      ok: true,
      selectedBranch: isAll ? 'ALL' : targetBranchCanon,
      granularity,
      periodLabel: win.periodLabel,
      startDate: win.startDate,
      endDate: win.endDate,
      prevPeriodLabel: win.prevPeriodLabel,
      prevStartDate: win.prevStartDate,
      prevEndDate: win.prevEndDate,
      earliestDate: rollup.earliestDate,
      latestDate: rollup.latestDate,
      branches: rollup.branches,
      kpis: {
        paidUnits,
        prevPaidUnits,
        unitsDeltaPct: computeDeltaPct(paidUnits, prevPaidUnits),
        paidAmount,
        prevPaidAmount,
        amountDeltaPct: computeDeltaPct(paidAmount, prevPaidAmount),
        avgAmountPerOrder: paidUnits > 0 ? Math.round(paidAmount / paidUnits) : 0,
        dailyPace,
        daysInPeriod,
        pendingUnits,
        activeBranchesCount: isAll ? activeBranchSet.size : paidUnits > 0 ? 1 : 0,
        topPerformer,
      },
      trendSeries,
      branchLeaderboard,
      topBundles,
      topDsas,
      statusBreakdown: {
        fullyPaid,
        normal,
        overdue,
        recovered,
        pending: pendingUnits,
      },
    };
  } catch (err: any) {
    console.error('Error computing sales analytics overview:', err);
    return emptyOverview(err?.message || 'Failed to compute sales analytics.');
  }
}

// ── 2. Server-Paginated Sale-by-Sale Detail Ledger ───────────
export async function getSalesAnalyticsOrdersPageAction(params: {
  branch?: string;
  startDate: string;
  endDate: string;
  statusFilter?: SalesStatusFilter;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<SalesAnalyticsOrdersPage> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getSalesAnalyticsOrdersPage',
    resourceTable: 'shs_sales',
  });
  if (!auth.ok) {
    return { ok: false, error: auth.error, rows: [], total: 0, page: 1, pageSize: 50 };
  }

  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(Math.max(params.pageSize ?? 50, 10), 100);

  if (!isValidYmd(params.startDate) || !isValidYmd(params.endDate)) {
    return { ok: false, error: 'Invalid date range.', rows: [], total: 0, page, pageSize };
  }

  try {
    const cleanBranch = (params.branch || 'ALL').trim();
    const isAll = cleanBranch.toUpperCase() === 'ALL';
    const targetBranchCanon = isAll
      ? 'ALL'
      : canonicalizeGroundZeroBranch(cleanBranch).branch || cleanBranch;
    const statusFilter: SalesStatusFilter = params.statusFilter || 'PAID';
    const q = (params.search || '').trim().toLowerCase();

    const admin = createAdminClient();
    const [rawRows, prodsRes] = await Promise.all([
      fetchScopedSalesRows(params.startDate, params.endDate),
      admin.from('products').select('sku, model_name'),
    ]);

    const productNames = new Map<string, string>();
    for (const p of prodsRes.data || []) {
      if (p.sku && p.model_name) productNames.set(String(p.sku).trim().toUpperCase(), p.model_name);
    }

    let staffFallback: Map<string, string> | null = null;
    if (rawRows.some((r) => canonicalizeGroundZeroBranch(r.branch, r.order_date).isUnclaimed)) {
      staffFallback = await loadStaffBranchFallbackMap();
    }

    const matched: SalesAnalyticsOrderRow[] = [];
    for (const s of rawRows) {
      const cls = classifySaleStatus(s.order_status, s.amount_paid);
      if (!matchesStatusFilter(statusFilter, cls)) continue;

      const bCanon = canonicalizeGroundZeroBranch(s.branch, s.order_date);
      const rawAgent = String(s.commission_name || s.dsa_name || '').trim();
      const agentNorm = rawAgent.replace(/\s+/g, ' ').toLowerCase();
      const effBranch = !bCanon.isUnclaimed
        ? bCanon.branch
        : staffFallback?.get(agentNorm) || '';
      if (!effBranch || isHqEntity(effBranch)) continue;
      if (!isAll && effBranch.toLowerCase() !== targetBranchCanon.toLowerCase()) continue;

      const orderNo = String(s.order_no || '').trim();
      const customerName = String(s.customer_name || 'Verified Customer').trim();
      const dsaName = String(s.dsa_name || 'DSA Agent').trim();
      const commissionName = s.commission_name ? String(s.commission_name).trim() : null;
      const sn = s.sn ? String(s.sn).trim() : null;
      const productName = String(s.product_name || 'Bluetti SHS Bundle').trim();
      const productDetail = s.product_detail ? String(s.product_detail).trim() : null;

      if (q) {
        const hay = `${orderNo} ${customerName} ${dsaName} ${commissionName || ''} ${sn || ''} ${productName} ${productDetail || ''} ${effBranch}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }

      const rawDate = String(s.order_date || '').trim();
      const dateOnly = rawDate.slice(0, 10);

      matched.push({
        orderNo,
        orderDate: rawDate,
        dateOnly,
        branch: effBranch,
        customerName,
        dsaName,
        commissionName,
        sn,
        productName,
        productDetail,
        orderStatus: String(s.order_status || (cls.isPaid ? 'Normal' : 'Pending Down Payment')).trim(),
        isPaid: cls.isPaid,
        amountPaid: Math.round(Number(s.amount_paid || 0)),
        decomposedItems: [],
      });
    }

    const total = matched.length;
    const from = (page - 1) * pageSize;
    const slice = matched.slice(from, from + pageSize).map((row) => ({
      ...row,
      decomposedItems: parseDecomposedItems(row.productDetail, productNames),
    }));

    return {
      ok: true,
      rows: slice,
      total,
      page,
      pageSize,
    };
  } catch (err: any) {
    console.error('Error fetching sales analytics orders page:', err);
    return {
      ok: false,
      error: err?.message || 'Failed to load sale details.',
      rows: [],
      total: 0,
      page,
      pageSize,
    };
  }
}

// ── 3. Export Filtered Sales Window to 2-Sheet Excel (.xlsx) ─
export async function exportSalesAnalyticsExcelAction(params: {
  branch?: string;
  startDate: string;
  endDate: string;
  statusFilter?: SalesStatusFilter;
  search?: string;
}): Promise<{ ok: boolean; base64?: string; filename?: string; count?: number; error?: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'exportSalesAnalyticsExcel',
    resourceTable: 'shs_sales',
  });
  if (!auth.ok) return { ok: false, error: auth.error };

  if (!isValidYmd(params.startDate) || !isValidYmd(params.endDate)) {
    return { ok: false, error: 'Invalid date range for export.' };
  }

  try {
    const cleanBranch = (params.branch || 'ALL').trim();
    const isAll = cleanBranch.toUpperCase() === 'ALL';
    const targetBranchCanon = isAll
      ? 'ALL'
      : canonicalizeGroundZeroBranch(cleanBranch).branch || cleanBranch;
    const statusFilter: SalesStatusFilter = params.statusFilter || 'PAID';
    const q = (params.search || '').trim().toLowerCase();

    const rawRows = await fetchScopedSalesRows(params.startDate, params.endDate);
    let staffFallback: Map<string, string> | null = null;
    if (rawRows.some((r) => canonicalizeGroundZeroBranch(r.branch, r.order_date).isUnclaimed)) {
      staffFallback = await loadStaffBranchFallbackMap();
    }

    const branchAgg = new Map<string, { paid: number; amount: number; pending: number }>();
    const detailRows: Record<string, any>[] = [];

    for (const s of rawRows) {
      const cls = classifySaleStatus(s.order_status, s.amount_paid);
      if (!matchesStatusFilter(statusFilter, cls)) continue;

      const bCanon = canonicalizeGroundZeroBranch(s.branch, s.order_date);
      const rawAgent = String(s.commission_name || s.dsa_name || '').trim();
      const agentNorm = rawAgent.replace(/\s+/g, ' ').toLowerCase();
      const effBranch = !bCanon.isUnclaimed
        ? bCanon.branch
        : staffFallback?.get(agentNorm) || '';
      if (!effBranch || isHqEntity(effBranch)) continue;
      if (!isAll && effBranch.toLowerCase() !== targetBranchCanon.toLowerCase()) continue;

      const orderNo = String(s.order_no || '').trim();
      const customerName = String(s.customer_name || 'Verified Customer').trim();
      const dsaName = String(s.dsa_name || 'DSA Agent').trim();
      const commissionName = s.commission_name ? String(s.commission_name).trim() : '';
      const sn = s.sn ? String(s.sn).trim() : '';
      const productName = String(s.product_name || 'Bluetti SHS Bundle').trim();
      const productDetail = s.product_detail ? String(s.product_detail).trim() : '';

      if (q) {
        const hay = `${orderNo} ${customerName} ${dsaName} ${commissionName} ${sn} ${productName} ${productDetail} ${effBranch}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }

      const amt = Math.round(Number(s.amount_paid || 0));
      const bEntry = branchAgg.get(effBranch) || { paid: 0, amount: 0, pending: 0 };
      if (cls.isPaid) {
        bEntry.paid += 1;
        bEntry.amount += amt;
      } else if (cls.isPending) {
        bEntry.pending += 1;
      }
      branchAgg.set(effBranch, bEntry);

      detailRows.push({
        'Order No': orderNo,
        Date: String(s.order_date || '').slice(0, 10),
        Time: String(s.order_date || '').slice(11, 16),
        Branch: effBranch,
        Status: String(s.order_status || '').trim(),
        Customer: customerName,
        'DSA Agent': dsaName,
        'Commission Agent': commissionName || dsaName,
        'Serial Number': sn,
        'Product Bundle': productName,
        'Decomposed SKUs': productDetail,
        'Amount Paid (NGN)': amt,
      });
    }

    const totalPaid = Array.from(branchAgg.values()).reduce((a, b) => a + b.paid, 0);
    const summaryRows = Array.from(branchAgg.entries())
      .map(([br, v]) => ({
        Branch: br,
        'Verified Paid Orders': v.paid,
        'Amount Paid (NGN)': v.amount,
        'Avg per Order (NGN)': v.paid > 0 ? Math.round(v.amount / v.paid) : 0,
        'Share (%)': totalPaid > 0 ? Math.round((v.paid / totalPaid) * 1000) / 10 : 0,
        'Pending Down Payment': v.pending,
      }))
      .sort((a, b) => b['Verified Paid Orders'] - a['Verified Paid Orders']);

    const wb = XLSX.utils.book_new();
    const wsSummary = XLSX.utils.json_to_sheet(
      summaryRows.length > 0 ? summaryRows : [{ Branch: 'No matching sales', 'Verified Paid Orders': 0 }]
    );
    wsSummary['!cols'] = [
      { wch: 20 },
      { wch: 20 },
      { wch: 20 },
      { wch: 20 },
      { wch: 12 },
      { wch: 22 },
    ];
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Branch Summary');

    const wsDetails = XLSX.utils.json_to_sheet(
      detailRows.length > 0 ? detailRows : [{ 'Order No': 'No matching sales' }]
    );
    wsDetails['!cols'] = [
      { wch: 18 },
      { wch: 12 },
      { wch: 8 },
      { wch: 16 },
      { wch: 22 },
      { wch: 26 },
      { wch: 24 },
      { wch: 24 },
      { wch: 22 },
      { wch: 28 },
      { wch: 48 },
      { wch: 18 },
    ];
    XLSX.utils.book_append_sheet(wb, wsDetails, 'Sale Details');

    const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
    const branchSlug = isAll ? 'All_Branches' : targetBranchCanon.replace(/[^A-Za-z0-9]+/g, '_');
    const filename = `PSMI_SHS_Sales_${branchSlug}_${params.startDate}_to_${params.endDate}.xlsx`;

    return { ok: true, base64, filename, count: detailRows.length };
  } catch (err: any) {
    console.error('Error exporting sales analytics Excel:', err);
    return { ok: false, error: err?.message || 'Failed to generate Excel export.' };
  }
}
