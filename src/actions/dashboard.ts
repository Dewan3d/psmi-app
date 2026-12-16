'use server';

// ============================================================
// PSMI System — Dashboard Server Actions
// ============================================================
// Aggregate queries for the home dashboard: stock per location,
// sales summaries, low-stock alerts, and recent activity.
// ============================================================

import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { LocationStock, LowStockAlert, ProductCategory, StockSummary, UnitStatus } from '@/lib/types/database';

async function getAuthorizedDashboardClient(): Promise<any> {
  try {
    return createAdminClient();
  } catch {
    return await createClient();
  }
}

const requireDashboardAccess = cache(async () =>
  requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'dashboardRead',
    resourceTable: 'inventory_units',
  })
);

// Request-scoped deduplication so the 6 parallel Home Dashboard actions share
// a single fetch of `products` and `inventory_stock_summary` per render!
const getRequestProducts = cache(async () => {
  const supabase = await getAuthorizedDashboardClient();
  const { data, error } = await supabase
    .from('products')
    .select('sku, model_name, category_badge, low_stock_threshold');
  return { data: (data || []) as any[], error: error?.message || null };
});

const getRequestStockSummary = cache(async () => {
  const supabase = await getAuthorizedDashboardClient();
  const { data, error } = await supabase
    .from('inventory_stock_summary')
    .select('sku, status, count');
  return { data: (data || []) as any[], error: error?.message || null };
});

export async function getInventoryByLocation(): Promise<{
  data: LocationStock[];
  error: string | null;
}> {
  const auth = await requireDashboardAccess();
  if (!auth.ok) return { data: [], error: auth.error };

  const supabase = await getAuthorizedDashboardClient();

  const [locRes, summaryRes] = await Promise.all([
    supabase.from('locations').select('*'),
    supabase
      .from('location_stock_summary')
      .select('location_id, status, count')
      .neq('status', 'SOLD'),
  ]);

  if (locRes.error) {
    return { data: [], error: locRes.error.message };
  }
  if (summaryRes.error) {
    return { data: [], error: summaryRes.error.message };
  }

  const locations = locRes.data;
  const summaryRows = summaryRes.data;

  // Build location stock map
  const stockMap = new Map<string, LocationStock>();

  for (const loc of locations || []) {
    stockMap.set(loc.id, {
      location_id: loc.id,
      location_name: loc.name,
      location_type: loc.type as 'WAREHOUSE' | 'BRANCH',
      total_units: 0,
      status_breakdown: {
        IN_WAREHOUSE: 0,
        RESERVED: 0,
        IN_TRANSIT: 0,
        IN_BRANCH: 0,
        SOLD: 0,
        DAMAGED_REPAIR: 0,
        PENDING_SERIAL: 0,
        REPOSSESSED: 0,
      },
    });
  }

  for (const row of summaryRows || []) {
    const stock = stockMap.get(row.location_id);
    if (!stock) continue;
    const count = row.count || 0;
    stock.total_units += count;
    stock.status_breakdown[row.status as UnitStatus] += count;
  }

  return { data: Array.from(stockMap.values()), error: null };
}

export async function getSalesSummary(filters?: {
  from_date?: string;
  to_date?: string;
  location_id?: string;
  route?: string;
}): Promise<{
  data: {
    total_sold: number;
    by_route: { route: string; count: number }[];
    by_month: { month: string; count: number }[];
  };
  error: string | null;
}> {
  const auth = await requireDashboardAccess();
  if (!auth.ok) {
    return {
      data: { total_sold: 0, by_route: [], by_month: [] },
      error: auth.error,
    };
  }

  const supabase = await getAuthorizedDashboardClient();

  let query = supabase
    .from('transactions')
    .select('id, route, created_at, verified, transaction_items(count)')
    .eq('type', 'OUTBOUND')
    .eq('verified', true)
    .in('route', filters?.route ? [filters.route] : ['B2B', 'B2C']);

  if (filters?.from_date) {
    query = query.gte('created_at', filters.from_date);
  }
  if (filters?.to_date) {
    query = query.lte('created_at', filters.to_date);
  }

  const { data: transactions, error } = await query;

  if (error) {
    return {
      data: { total_sold: 0, by_route: [], by_month: [] },
      error: error.message,
    };
  }

  // Aggregate by route using SQL count aggregate (avoids 2nd query & 1,000-row cap)
  const routeCounts: Record<string, number> = {};
  const monthCounts: Record<string, number> = {};

  for (const txn of transactions || []) {
    const count = Number(txn.transaction_items?.[0]?.count || 0);
    const route = txn.route || 'UNKNOWN';
    routeCounts[route] = (routeCounts[route] || 0) + count;

    const month = new Date(txn.created_at).toISOString().slice(0, 7);
    monthCounts[month] = (monthCounts[month] || 0) + count;
  }

  const totalSold = Object.values(routeCounts).reduce((a, b) => a + b, 0);

  return {
    data: {
      total_sold: totalSold,
      by_route: Object.entries(routeCounts).map(([route, count]) => ({
        route,
        count,
      })),
      by_month: Object.entries(monthCounts)
        .sort()
        .map(([month, count]) => ({ month, count })),
    },
    error: null,
  };
}

export async function getLowStockAlerts(): Promise<{
  data: LowStockAlert[];
  error: string | null;
}> {
  const auth = await requireDashboardAccess();
  if (!auth.ok) return { data: [], error: auth.error };

  const [prodRes, summaryRes] = await Promise.all([
    getRequestProducts(),
    getRequestStockSummary(),
  ]);

  if (prodRes.error) {
    return { data: [], error: prodRes.error };
  }
  if (summaryRes.error) {
    return { data: [], error: summaryRes.error };
  }

  const products = prodRes.data;
  const summaryRows = summaryRes.data;

  // Track SKUs that have ever been inbounded & current warehouse stock count
  const everInboundedSkus = new Set<string>();
  const skuWarehouseCounts: Record<string, number> = {};

  for (const row of summaryRows || []) {
    everInboundedSkus.add(row.sku);
    if (row.status === 'IN_WAREHOUSE' || row.status === 'PENDING_SERIAL') {
      skuWarehouseCounts[row.sku] = (skuWarehouseCounts[row.sku] || 0) + (row.count || 0);
    }
  }

  // Find low stock ONLY for SKUs that have been inbounded at least once
  const alerts: LowStockAlert[] = [];
  for (const product of products || []) {
    // Skip brand new SKUs that have never been inbounded
    if (!everInboundedSkus.has(product.sku)) {
      continue;
    }

    const count = skuWarehouseCounts[product.sku] || 0;
    if (count < product.low_stock_threshold) {
      alerts.push({
        sku: product.sku,
        model_name: product.model_name,
        current_count: count,
        threshold: product.low_stock_threshold,
      });
    }
  }

  return { data: alerts, error: null };
}

export async function getRecentActivity(
  limit: number = 10
): Promise<{
  data: {
    id: string;
    type: string;
    route: string | null;
    tracking_number: string | null;
    user_name: string;
    created_at: string;
    item_count: number;
  }[];
  error: string | null;
}> {
  const auth = await requireDashboardAccess();
  if (!auth.ok) return { data: [], error: auth.error };

  const supabase = await getAuthorizedDashboardClient();

  const { data, error } = await supabase
    .from('transactions')
    .select(
      `
      id,
      type,
      route,
      tracking_number,
      created_at,
      profiles(full_name),
      transaction_items(count)
    `
    )
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    return { data: [], error: error.message };
  }

  const activities = (data || []).map((t: any) => ({
    id: t.id,
    type: t.type,
    route: t.route,
    tracking_number: t.tracking_number,
    user_name:
      (t.profiles as unknown as { full_name: string })?.full_name || 'Unknown',
    created_at: t.created_at,
    item_count: Number(t.transaction_items?.[0]?.count || 0),
  }));

  return { data: activities, error: null };
}

// ── Stock By Category (for dashboard infographics) ───────────
export async function getStockByCategory(): Promise<{
  data: {
    totals: Record<UnitStatus, number>;
    by_category: {
      category: ProductCategory;
      count: number;
      status_breakdown: Record<UnitStatus, number>;
    }[];
    by_model: {
      sku: string;
      model_name: string;
      category_badge: ProductCategory;
      total: number;
      low_stock_threshold: number;
      status_breakdown: Record<UnitStatus, number>;
    }[];
  };
  error: string | null;
}> {
  const auth = await requireDashboardAccess();
  if (!auth.ok) {
    return {
      data: { totals: {} as any, by_category: [], by_model: [] },
      error: auth.error,
    };
  }

  const [prodRes, summaryRes] = await Promise.all([
    getRequestProducts(),
    getRequestStockSummary(),
  ]);

  if (prodRes.error) {
    return {
      data: { totals: {} as any, by_category: [], by_model: [] },
      error: prodRes.error,
    };
  }
  if (summaryRes.error) {
    return {
      data: { totals: {} as any, by_category: [], by_model: [] },
      error: summaryRes.error,
    };
  }

  const products = prodRes.data;
  const summaryRows = summaryRes.data.filter((r: any) => r.status !== 'SOLD');

  // Build product lookup
  const productMap = new Map<string, {
    model_name: string;
    category_badge: ProductCategory;
    low_stock_threshold: number;
  }>();
  for (const p of products || []) {
    productMap.set(p.sku, {
      model_name: p.model_name,
      category_badge: p.category_badge || 'POWER_STATION',
      low_stock_threshold: p.low_stock_threshold,
    });
  }

  // Initialize status keys
  const statusKeys: UnitStatus[] = [
    'IN_WAREHOUSE', 'RESERVED', 'IN_TRANSIT', 'IN_BRANCH',
    'SOLD', 'DAMAGED_REPAIR', 'PENDING_SERIAL',
  ];
  const emptyBreakdown = (): Record<UnitStatus, number> => {
    const b: any = {};
    for (const s of statusKeys) b[s] = 0;
    return b;
  };

  // Aggregate totals
  const totals = emptyBreakdown();

  // Aggregate by category
  const categoryMap = new Map<ProductCategory, {
    count: number;
    status_breakdown: Record<UnitStatus, number>;
  }>();
  for (const cat of ['POWER_STATION', 'SHS', 'ACCESSORIES'] as ProductCategory[]) {
    categoryMap.set(cat, { count: 0, status_breakdown: emptyBreakdown() });
  }

  // Aggregate by model
  const modelMap = new Map<string, {
    sku: string;
    model_name: string;
    category_badge: ProductCategory;
    total: number;
    low_stock_threshold: number;
    status_breakdown: Record<UnitStatus, number>;
  }>();
  for (const p of products || []) {
    modelMap.set(p.sku, {
      sku: p.sku,
      model_name: p.model_name,
      category_badge: p.category_badge || 'POWER_STATION',
      total: 0,
      low_stock_threshold: p.low_stock_threshold,
      status_breakdown: emptyBreakdown(),
    });
  }

  // Process each aggregated stock summary row
  for (const row of summaryRows || []) {
    const product = productMap.get(row.sku);
    if (!product) continue;

    const status = row.status as UnitStatus;
    const count = row.count || 0;

    // Global totals
    totals[status] += count;

    // Category aggregation
    const catEntry = categoryMap.get(product.category_badge);
    if (catEntry) {
      catEntry.count += count;
      catEntry.status_breakdown[status] += count;
    }

    // Model aggregation
    const modelEntry = modelMap.get(row.sku);
    if (modelEntry) {
      modelEntry.total += count;
      modelEntry.status_breakdown[status] += count;
    }
  }

  return {
    data: {
      totals,
      by_category: Array.from(categoryMap.entries()).map(([category, data]) => ({
        category,
        count: data.count,
        status_breakdown: data.status_breakdown,
      })),
      by_model: Array.from(modelMap.values()),
    },
    error: null,
  };
}

// ── Main Warehouse Models Stock (for Bubble Map Chart) ────────
export interface MainWarehouseModelStock {
  model_name: string;
  category: ProductCategory;
  total_available: number;
  in_warehouse_count: number;
  pending_serial_count: number;
  skus: { sku: string; count: number; in_warehouse: number; pending_serial: number }[];
}

export async function getMainWarehouseStockByModel(): Promise<{
  data: MainWarehouseModelStock[];
  error: string | null;
}> {
  const auth = await requireDashboardAccess();
  if (!auth.ok) return { data: [], error: auth.error };

  const [prodRes, summaryRes] = await Promise.all([
    getRequestProducts(),
    getRequestStockSummary(),
  ]);

  if (prodRes.error) {
    return { data: [], error: prodRes.error };
  }
  if (summaryRes.error) {
    return { data: [], error: summaryRes.error };
  }

  const products = prodRes.data;
  const summaryRows = summaryRes.data.filter(
    (r: any) => r.status === 'IN_WAREHOUSE' || r.status === 'PENDING_SERIAL'
  );

  const productMap = new Map<string, { model_name: string; category_badge: ProductCategory }>();
  for (const p of products || []) {
    productMap.set(p.sku, {
      model_name: p.model_name,
      category_badge: p.category_badge || 'POWER_STATION',
    });
  }

  const modelMap = new Map<string, MainWarehouseModelStock>();

  for (const row of summaryRows || []) {
    const product = productMap.get(row.sku);
    if (!product) continue;

    const count = row.count || 0;
    if (count <= 0) continue;

    const modelName = product.model_name;
    let entry = modelMap.get(modelName);
    if (!entry) {
      entry = {
        model_name: modelName,
        category: product.category_badge,
        total_available: 0,
        in_warehouse_count: 0,
        pending_serial_count: 0,
        skus: [],
      };
      modelMap.set(modelName, entry);
    }

    entry.total_available += count;
    if (row.status === 'IN_WAREHOUSE') {
      entry.in_warehouse_count += count;
    } else if (row.status === 'PENDING_SERIAL') {
      entry.pending_serial_count += count;
    }

    let skuEntry = entry.skus.find((s) => s.sku === row.sku);
    if (!skuEntry) {
      skuEntry = {
        sku: row.sku,
        count: 0,
        in_warehouse: 0,
        pending_serial: 0,
      };
      entry.skus.push(skuEntry);
    }
    skuEntry.count += count;
    if (row.status === 'IN_WAREHOUSE') {
      skuEntry.in_warehouse += count;
    } else if (row.status === 'PENDING_SERIAL') {
      skuEntry.pending_serial = (skuEntry.pending_serial || 0) + count;
    }
  }

  const result = Array.from(modelMap.values()).sort(
    (a, b) => b.total_available - a.total_available
  );

  return { data: result, error: null };
}

