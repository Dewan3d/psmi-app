'use server';

// ============================================================
// PSMI System — Inventory Server Actions
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { InventoryUnit, StockSummary, UnitStatus, ProductCategory } from '@/lib/types/database';

export async function addUnit(data: {
  serial_number: string;
  sku: string;
  location_id: string;
}): Promise<{ data: InventoryUnit | null; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'addUnit',
    resourceTable: 'inventory_units',
    resourceId: data.serial_number,
  });
  if (!auth.ok) return { data: null, error: auth.error };

  const supabase = await createClient();

  const { data: unit, error } = await supabase
    .from('inventory_units')
    .insert({
      serial_number: data.serial_number.trim(),
      sku: data.sku.trim(),
      location_id: data.location_id,
      status: 'IN_WAREHOUSE',
    })
    .select()
    .single();

  if (error) {
    if (error.code === '23505') {
      return {
        data: null,
        error: `Serial number "${data.serial_number}" already exists in inventory`,
      };
    }
    if (error.code === '23503') {
      return {
        data: null,
        error: `Invalid SKU or location ID provided`,
      };
    }
    return { data: null, error: error.message };
  }

  return { data: unit, error: null };
}

export async function addUnitsBulk(data: {
  serial_numbers: string[];
  sku: string;
  location_id: string;
}): Promise<{
  inserted: number;
  errors: { serial_number: string; error: string }[];
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'addUnitsBulk',
    resourceTable: 'inventory_units',
    resourceId: data.sku,
  });
  if (!auth.ok) {
    return { inserted: 0, errors: [{ serial_number: 'AUTH', error: auth.error }] };
  }

  const supabase = await createClient();

  const rows = data.serial_numbers.map((sn) => ({
    serial_number: sn.trim(),
    sku: data.sku.trim(),
    location_id: data.location_id,
    status: 'IN_WAREHOUSE' as UnitStatus,
  }));

  // Check for existing serial numbers first
  const { data: existing } = await supabase
    .from('inventory_units')
    .select('serial_number')
    .in(
      'serial_number',
      rows.map((r) => r.serial_number)
    );

  const existingSet = new Set((existing || []).map((e) => e.serial_number));
  const newRows = rows.filter((r) => !existingSet.has(r.serial_number));
  const duplicateErrors = rows
    .filter((r) => existingSet.has(r.serial_number))
    .map((r) => ({
      serial_number: r.serial_number,
      error: 'Already exists in inventory',
    }));

  if (newRows.length === 0) {
    return { inserted: 0, errors: duplicateErrors };
  }

  const { error } = await supabase.from('inventory_units').insert(newRows);

  if (error) {
    return {
      inserted: 0,
      errors: [
        ...duplicateErrors,
        { serial_number: 'BATCH', error: error.message },
      ],
    };
  }

  return { inserted: newRows.length, errors: duplicateErrors };
}

export interface SoldUnitSaleLink {
  saleHref: string;
  customerName: string | null;
  referenceNo: string | null;
  soldAt: string | null;
  channel: 'HQ' | 'SHS' | 'OUTBOUND';
}

export interface SkuDetailPageData {
  units: InventoryUnit[];
  totalMatching: number;
  statusBreakdown: Record<UnitStatus, number>;
  soldSalesMap: Record<string, SoldUnitSaleLink>;
  error: string | null;
}

export async function getSkuDetailPageData(
  sku: string,
  opts?: {
    statusFilter?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<SkuDetailPageData> {
  const emptyBreakdown: Record<UnitStatus, number> = {
    IN_WAREHOUSE: 0,
    RESERVED: 0,
    IN_TRANSIT: 0,
    IN_BRANCH: 0,
    SOLD: 0,
    DAMAGED_REPAIR: 0,
    PENDING_SERIAL: 0,
    REPOSSESSED: 0,
  };

  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getSkuDetailPageData',
    resourceTable: 'inventory_units',
    resourceId: sku,
  });
  if (!auth.ok) {
    return {
      units: [],
      totalMatching: 0,
      statusBreakdown: emptyBreakdown,
      soldSalesMap: {},
      error: auth.error,
    };
  }

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = await createClient();
  }

  const pageSize = Math.max(1, Math.min(100, opts?.pageSize || 10));
  const page = Math.max(1, opts?.page || 1);
  const offset = (page - 1) * pageSize;
  const cleanSearch = (opts?.search || '').trim();
  const statusFilter = opts?.statusFilter || (cleanSearch ? 'ALL' : 'ACTIVE');

  let unitsQuery = supabase
    .from('inventory_units')
    .select('serial_number, sku, status, location_id, upload_date, locations(name, type)', {
      count: 'exact',
    })
    .eq('sku', sku)
    .order('upload_date', { ascending: true })
    .order('serial_number', { ascending: true })
    .range(offset, offset + pageSize - 1);

  if (cleanSearch) {
    unitsQuery = unitsQuery.ilike('serial_number', `%${cleanSearch}%`);
  }

  if (statusFilter === 'ACTIVE') {
    // When searching directly under Active Stock, include SOLD matches so searches never miss
    if (!cleanSearch) {
      unitsQuery = unitsQuery.neq('status', 'SOLD');
    }
  } else if (statusFilter !== 'ALL') {
    unitsQuery = unitsQuery.eq('status', statusFilter);
  }

  const [summaryRes, unitsRes] = await Promise.all([
    supabase
      .from('inventory_stock_summary')
      .select('status, count')
      .eq('sku', sku),
    unitsQuery,
  ]);

  if (summaryRes.error) {
    return {
      units: [],
      totalMatching: 0,
      statusBreakdown: emptyBreakdown,
      soldSalesMap: {},
      error: summaryRes.error.message,
    };
  }
  if (unitsRes.error) {
    return {
      units: [],
      totalMatching: 0,
      statusBreakdown: emptyBreakdown,
      soldSalesMap: {},
      error: unitsRes.error.message,
    };
  }

  const breakdown: Record<UnitStatus, number> = { ...emptyBreakdown };
  for (const row of summaryRes.data || []) {
    const st = row.status as UnitStatus;
    if (st in breakdown) {
      breakdown[st] += Number(row.count) || 0;
    }
  }

  const pageUnits = (unitsRes.data || []) as InventoryUnit[];
  const soldSerialsOnPage = pageUnits
    .filter((u) => u.status === 'SOLD' && u.serial_number)
    .map((u) => u.serial_number);

  const soldSalesMap =
    soldSerialsOnPage.length > 0 ? await getSoldUnitSalesMap(soldSerialsOnPage) : {};

  return {
    units: pageUnits,
    totalMatching: typeof unitsRes.count === 'number' ? unitsRes.count : pageUnits.length,
    statusBreakdown: breakdown,
    soldSalesMap,
    error: null,
  };
}

export async function getUnitsBySku(
  sku: string,
  filters?: {
    status?: UnitStatus;
    location_id?: string;
    includeSold?: boolean;
  }
): Promise<{ data: InventoryUnit[]; error: string | null }> {
  const supabase = await createClient();
  const includeSold = filters?.includeSold ?? true;

  const PAGE_SIZE = 1000;
  let allUnits: InventoryUnit[] = [];
  let from = 0;
  let hasMore = true;

  while (hasMore) {
    let query = supabase
      .from('inventory_units')
      .select('*, locations(name, type)')
      .eq('sku', sku)
      .order('upload_date', { ascending: true })
      .order('serial_number', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (!includeSold) {
      query = query.neq('status', 'SOLD');
    }
    if (filters?.status) {
      query = query.eq('status', filters.status);
    }
    if (filters?.location_id) {
      query = query.eq('location_id', filters.location_id);
    }

    const { data, error } = await query;

    if (error) {
      return { data: allUnits, error: error.message };
    }

    if (!data || data.length === 0) {
      hasMore = false;
    } else {
      allUnits = allUnits.concat(data as InventoryUnit[]);
      if (data.length < PAGE_SIZE) {
        hasMore = false;
      } else {
        from += PAGE_SIZE;
      }
    }
  }

  return { data: allUnits, error: null };
}

export async function getSoldUnitSalesMap(
  serialNumbers: string[]
): Promise<Record<string, SoldUnitSaleLink>> {
  const uniqueSns = Array.from(
    new Set(serialNumbers.map((sn) => String(sn || '').trim()).filter(Boolean))
  );
  if (uniqueSns.length === 0) return {};

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = (await createClient()) as any;
  }
  const result: Record<string, SoldUnitSaleLink> = {};
  const CHUNK_SIZE = 200;

  for (let i = 0; i < uniqueSns.length; i += CHUNK_SIZE) {
    const chunk = uniqueSns.slice(i, i + CHUNK_SIZE);
    const [hqRes, shsRes] = await Promise.all([
      supabase
        .from('transaction_items')
        .select(
          'serial_number, transaction_id, transactions(id, type, route, verified, tracking_number, customer_name, sold_at, created_at)'
        )
        .in('serial_number', chunk),
      supabase
        .from('shs_sales')
        .select('order_no, order_date, branch, customer_name, sn')
        .in('sn', chunk)
        .order('order_date', { ascending: false }),
    ]);

    const hqCandidates = new Map<string, any[]>();
    for (const row of hqRes.data || []) {
      const txn = Array.isArray(row.transactions) ? row.transactions[0] : row.transactions;
      if (!txn || txn.type !== 'OUTBOUND') continue;
      const sn = String(row.serial_number);
      const list = hqCandidates.get(sn) || [];
      list.push(txn);
      hqCandidates.set(sn, list);
    }

    for (const [sn, txns] of hqCandidates.entries()) {
      txns.sort((a, b) => {
        const scoreA = a.verified && (a.route === 'B2B' || a.route === 'B2C') ? 2 : a.verified ? 1 : 0;
        const scoreB = b.verified && (b.route === 'B2B' || b.route === 'B2C') ? 2 : b.verified ? 1 : 0;
        if (scoreB !== scoreA) return scoreB - scoreA;
        return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
      });
      const best = txns[0];
      if (!best) continue;
      const isDirectSale = best.verified && (best.route === 'B2B' || best.route === 'B2C');
      result[sn] = {
        saleHref: isDirectSale
          ? `/sales?sn=${encodeURIComponent(sn)}&saleId=${encodeURIComponent(best.id)}`
          : '/outbound',
        customerName: best.customer_name || null,
        referenceNo: best.tracking_number || null,
        soldAt: best.sold_at || best.created_at || null,
        channel: isDirectSale ? 'HQ' : 'OUTBOUND',
      };
    }

    for (const s of shsRes.data || []) {
      const sn = String(s.sn || '').trim();
      if (!sn || result[sn]) continue;
      const orderDate = s.order_date ? String(s.order_date).slice(0, 10) : null;
      const branch = s.branch ? String(s.branch).trim() : null;
      const params = new URLSearchParams({ view: 'sales' });
      if (branch) params.set('branch', branch);
      if (orderDate) params.set('anchor', orderDate);
      result[sn] = {
        saleHref: `/shs/analytics?${params.toString()}`,
        customerName: s.customer_name ? String(s.customer_name).trim() : null,
        referenceNo: s.order_no ? String(s.order_no).trim() : null,
        soldAt: s.order_date || null,
        channel: 'SHS',
      };
    }
  }

  return result;
}

export async function getUnitsByLocation(
  locationId: string,
  filters?: {
    status?: UnitStatus;
    sku?: string;
  }
): Promise<{ data: InventoryUnit[]; error: string | null }> {
  const supabase = await createClient();

  const PAGE_SIZE = 1000;
  let allUnits: InventoryUnit[] = [];
  let from = 0;
  let hasMore = true;

  while (hasMore) {
    let query = supabase
      .from('inventory_units')
      .select('*')
      .eq('location_id', locationId)
      .order('upload_date', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (filters?.status) {
      query = query.eq('status', filters.status);
    }
    if (filters?.sku) {
      query = query.eq('sku', filters.sku);
    }

    const { data, error } = await query;

    if (error) {
      return { data: allUnits, error: error.message };
    }

    if (!data || data.length === 0) {
      hasMore = false;
    } else {
      allUnits = allUnits.concat(data as InventoryUnit[]);
      if (data.length < PAGE_SIZE) {
        hasMore = false;
      } else {
        from += PAGE_SIZE;
      }
    }
  }

  return { data: allUnits, error: null };
}

export async function getStockSummary(): Promise<{
  data: StockSummary[];
  error: string | null;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getStockSummary',
    resourceTable: 'inventory_units',
  });
  if (!auth.ok) return { data: [], error: auth.error };

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = await createClient();
  }

  const [productsRes, summaryRes] = await Promise.all([
    supabase
      .from('products')
      .select('sku, model_name, category_badge, image_url'),
    supabase
      .from('inventory_stock_summary')
      .select('sku, status, count')
      .neq('status', 'SOLD'),
  ]);

  if (productsRes.error) {
    return { data: [], error: productsRes.error.message };
  }
  if (summaryRes.error) {
    return { data: [], error: summaryRes.error.message };
  }

  const products = productsRes.data;
  const summaryRows = summaryRes.data;

  // Aggregate counts
  const summaryMap = new Map<string, StockSummary>();

  for (const product of products || []) {
    summaryMap.set(product.sku, {
      sku: product.sku,
      model_name: product.model_name,
      category_badge: product.category_badge || 'POWER_STATION',
      image_url: product.image_url || null,
      total: 0,
      in_warehouse: 0,
      reserved: 0,
      in_transit: 0,
      in_branch: 0,
      sold: 0,
      damaged_repair: 0,
      pending_serial: 0,
    });
  }

  for (const row of summaryRows || []) {
    const summary = summaryMap.get(row.sku);
    if (!summary) continue;

    const count = row.count || 0;
    summary.total += count;
    switch (row.status) {
      case 'IN_WAREHOUSE':
        summary.in_warehouse += count;
        break;
      case 'RESERVED':
        summary.reserved += count;
        break;
      case 'IN_TRANSIT':
        summary.in_transit += count;
        break;
      case 'IN_BRANCH':
        summary.in_branch += count;
        break;
      case 'SOLD':
        summary.sold += count;
        break;
      case 'DAMAGED_REPAIR':
        summary.damaged_repair += count;
        break;
      case 'PENDING_SERIAL':
        summary.pending_serial += count;
        break;
    }
  }

  return { data: Array.from(summaryMap.values()), error: null };
}

export async function getFifoQueue(
  sku: string,
  locationId: string
): Promise<{ data: InventoryUnit[]; error: string | null }> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('inventory_units')
    .select('*')
    .eq('sku', sku)
    .eq('location_id', locationId)
    .in('status', ['IN_WAREHOUSE', 'IN_BRANCH'])
    .order('upload_date', { ascending: true });

  if (error) {
    return { data: [], error: error.message };
  }

  return { data: data || [], error: null };
}

// ── Get in-stock and pending unit counts for a location ────────
export async function getLocationStockCounts(
  locationId: string
): Promise<{
  data: Record<string, number>;
  pending: Record<string, number>;
  error: string | null;
}> {
  const supabase = await createClient();

  // Query aggregated view to avoid PostgREST row limits (e.g. 1000 rows) on large inventories
  const { data, error } = await supabase
    .from('location_sku_stock_summary')
    .select('sku, status, count')
    .eq('location_id', locationId)
    .in('status', ['IN_WAREHOUSE', 'IN_BRANCH', 'PENDING_SERIAL']);

  if (error) {
    // Fallback if view is not accessible
    const { data: fallbackData, error: fallbackError } = await supabase
      .from('inventory_units')
      .select('sku, status')
      .eq('location_id', locationId)
      .in('status', ['IN_WAREHOUSE', 'IN_BRANCH', 'PENDING_SERIAL']);

    if (fallbackError) {
      return { data: {}, pending: {}, error: error.message };
    }

    const counts: Record<string, number> = {};
    const pending: Record<string, number> = {};
    for (const row of fallbackData || []) {
      if (row.status === 'PENDING_SERIAL') {
        pending[row.sku] = (pending[row.sku] || 0) + 1;
      } else {
        counts[row.sku] = (counts[row.sku] || 0) + 1;
      }
    }
    return { data: counts, pending, error: null };
  }

  const counts: Record<string, number> = {};
  const pending: Record<string, number> = {};
  for (const row of data || []) {
    const qty = Number(row.count) || 0;
    if (row.status === 'PENDING_SERIAL') {
      pending[row.sku] = (pending[row.sku] || 0) + qty;
    } else {
      counts[row.sku] = (counts[row.sku] || 0) + qty;
    }
  }

  return { data: counts, pending, error: null };
}

// ── Get all SKU stock counts grouped by location and status ────────
export async function getLocationSkuStock(): Promise<{
  data: { location_id: string; sku: string; status: string; count: number }[];
  error: string | null;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getLocationSkuStock',
    resourceTable: 'inventory_units',
  });
  if (!auth.ok) return { data: [], error: auth.error };

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = await createClient();
  }

  const { data, error } = await supabase
    .from('location_sku_stock_summary')
    .select('location_id, sku, status, count')
    .neq('status', 'SOLD');

  if (error) {
    return { data: [], error: error.message };
  }
  return { data: (data as any) || [], error: null };
}

// ── Export Inventory / Available Stock to Formatted Excel (.xlsx) ──
export async function exportInventoryXLSX(filters?: {
  location_id?: string;
  category?: ProductCategory | 'ALL';
  search?: string;
  onlyInStock?: boolean;
}): Promise<{ base64?: string; filename?: string; error: string | null }> {
  try {
    const supabase = await createClient();

    // 1. Fetch all products
    const { data: products, error: productsError } = await supabase
      .from('products')
      .select('sku, model_name, category_badge, is_serialized, low_stock_threshold')
      .order('model_name', { ascending: true });

    if (productsError) {
      return { error: productsError.message };
    }

    // 2. Determine location name if specific location requested
    let locationName = 'All Locations (Main Warehouse & Branches)';
    let isSpecificLocation = false;
    if (filters?.location_id && filters.location_id !== 'ALL') {
      const { data: loc } = await supabase
        .from('locations')
        .select('name, type')
        .eq('id', filters.location_id)
        .single();
      if (loc) {
        locationName = `${loc.name} (${loc.type === 'BRANCH' ? 'Branch' : 'Warehouse'})`;
        isSpecificLocation = true;
      }
    }

    // 3. Fetch stock counts
    // For products with serial numbers, include both in warehouse/branch and pending serial!
    const availableStockBySku = new Map<string, number>();

    if (isSpecificLocation && filters?.location_id) {
      const { data: locRows, error: locError } = await supabase
        .from('location_sku_stock_summary')
        .select('sku, status, count')
        .eq('location_id', filters.location_id)
        .neq('status', 'SOLD');

      if (locError) {
        return { error: locError.message };
      }

      for (const row of locRows || []) {
        if (['IN_WAREHOUSE', 'IN_BRANCH', 'PENDING_SERIAL'].includes(row.status)) {
          const prev = availableStockBySku.get(row.sku) || 0;
          availableStockBySku.set(row.sku, prev + (Number(row.count) || 0));
        }
      }
    } else {
      const { data: summaryRows, error: summaryError } = await supabase
        .from('inventory_stock_summary')
        .select('sku, status, count')
        .neq('status', 'SOLD');

      if (summaryError) {
        return { error: summaryError.message };
      }

      for (const row of summaryRows || []) {
        if (['IN_WAREHOUSE', 'IN_BRANCH', 'PENDING_SERIAL'].includes(row.status)) {
          const prev = availableStockBySku.get(row.sku) || 0;
          availableStockBySku.set(row.sku, prev + (Number(row.count) || 0));
        }
      }
    }

    // 4. Filter products
    const query = filters?.search?.trim().toLowerCase();
    const activeCategory = filters?.category;

    const filtered = (products || []).filter((p) => {
      if (activeCategory && activeCategory !== 'ALL' && p.category_badge !== activeCategory) {
        return false;
      }
      if (query) {
        const matchesSku = p.sku.toLowerCase().includes(query);
        const matchesName = (p.model_name || '').toLowerCase().includes(query);
        if (!matchesSku && !matchesName) return false;
      }
      return true;
    });

    const formatCategory = (badge: string) => {
      switch (badge) {
        case 'POWER_STATION': return 'Power Station';
        case 'SHS': return 'SHS';
        case 'ACCESSORIES': return 'Accessories';
        default: return badge || 'General';
      }
    };

    // 5. Build table rows (sorted by available quantity descending, then model name)
    const tableRows: any[][] = [];
    let snIndex = 1;

    const sortedProducts = [...filtered].sort((a, b) => {
      const qtyA = availableStockBySku.get(a.sku) || 0;
      const qtyB = availableStockBySku.get(b.sku) || 0;
      if (qtyB !== qtyA) return qtyB - qtyA;
      return (a.model_name || '').localeCompare(b.model_name || '');
    });

    for (const prod of sortedProducts) {
      const qty = availableStockBySku.get(prod.sku) || 0;

      let stockStatus = 'In Stock';
      if (qty === 0) {
        stockStatus = 'Out of Stock';
      } else if (qty <= (prod.low_stock_threshold || 10)) {
        stockStatus = 'Low Stock';
      }

      tableRows.push([
        snIndex++,
        prod.model_name || '—',
        prod.sku,
        formatCategory(prod.category_badge),
        qty, // Clean unified quantity column without dividing into In Warehouse and Pending Serial
        locationName,
        stockStatus,
      ]);
    }

    const hasRows = tableRows.length > 0;
    const rowsToInsert = hasRows
      ? tableRows
      : [[1, 'No products found', '—', '—', 0, locationName, 'N/A']];

    // 6. Generate Excel workbook using exceljs
    const { Workbook } = await import('exceljs');
    const workbook = new Workbook();
    workbook.creator = 'PSMI System';
    workbook.created = new Date();

    const worksheet = workbook.addWorksheet('Available Stock', {
      views: [{ state: 'frozen', ySplit: 5 }],
    });

    // Title banner
    worksheet.mergeCells('A1:G1');
    worksheet.getCell('A1').value = 'PSMI INVENTORY MANAGEMENT SYSTEM';
    worksheet.getCell('A1').font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF1E293B' } };
    worksheet.getCell('A1').alignment = { vertical: 'middle' };

    worksheet.mergeCells('A2:G2');
    worksheet.getCell('A2').value = `Available Stock Report — ${locationName}`;
    worksheet.getCell('A2').font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF4338CA' } };
    worksheet.getCell('A2').alignment = { vertical: 'middle' };

    const exportDateStr = new Date().toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    worksheet.mergeCells('A3:G3');
    worksheet.getCell('A3').value = `Generated: ${exportDateStr}  |  Total Models/SKUs: ${tableRows.length}  |  *Quantities include all inbounded physical units & pending serials`;
    worksheet.getCell('A3').font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };
    worksheet.getCell('A3').alignment = { vertical: 'middle' };

    // Insert Table starting at row 5
    worksheet.addTable({
      name: 'AvailableStockTable',
      ref: 'A5',
      headerRow: true,
      totalsRow: hasRows,
      style: {
        theme: 'TableStyleMedium9',
        showRowStripes: true,
      },
      columns: [
        { name: 'S/N', filterButton: true, totalsRowLabel: 'Total' },
        { name: 'Model / Item Name', filterButton: true },
        { name: 'SKU', filterButton: true },
        { name: 'Category', filterButton: true },
        { name: 'Available Quantity', filterButton: true, totalsRowFunction: 'sum' },
        { name: 'Location', filterButton: true },
        { name: 'Stock Status', filterButton: true },
      ],
      rows: rowsToInsert,
    });

    // Formatting
    const totalRowIndex = 5 + rowsToInsert.length + (hasRows ? 1 : 0);
    for (let r = 6; r <= totalRowIndex; r++) {
      worksheet.getCell(`A${r}`).alignment = { horizontal: 'center' };
      worksheet.getCell(`D${r}`).alignment = { horizontal: 'center' };
      const qtyCell = worksheet.getCell(`E${r}`);
      qtyCell.numFmt = '#,##0';
      qtyCell.alignment = { horizontal: 'right' };
      worksheet.getCell(`F${r}`).alignment = { horizontal: 'left' };
      worksheet.getCell(`G${r}`).alignment = { horizontal: 'center' };
    }

    // Set Column Widths
    worksheet.columns = [
      { width: 8 },  // S/N
      { width: 34 }, // Model / Item Name
      { width: 28 }, // SKU
      { width: 18 }, // Category
      { width: 22 }, // Available Quantity
      { width: 34 }, // Location
      { width: 16 }, // Stock Status
    ];

    const buffer = await workbook.xlsx.writeBuffer();
    const base64 = Buffer.from(buffer).toString('base64');

    const cleanLocSlug = locationName.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase().substring(0, 20);
    const dateSlug = new Date().toISOString().split('T')[0];
    const filename = `psmi-available-stock-${cleanLocSlug}-${dateSlug}.xlsx`;

    return { base64, filename, error: null };
  } catch (err: any) {
    console.error('Inventory export error:', err);
    return { error: err?.message || 'Failed to generate inventory Excel export' };
  }
}

