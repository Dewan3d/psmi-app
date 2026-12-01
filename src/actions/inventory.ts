'use server';

// ============================================================
// PSMI System — Inventory Server Actions
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { InventoryUnit, StockSummary, UnitStatus, ProductCategory } from '@/lib/types/database';

export async function addUnit(data: {
  serial_number: string;
  sku: string;
  location_id: string;
}): Promise<{ data: InventoryUnit | null; error: string | null }> {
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

export async function getUnitsBySku(
  sku: string,
  filters?: {
    status?: UnitStatus;
    location_id?: string;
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
      .eq('sku', sku)
      .neq('status', 'SOLD')
      .order('upload_date', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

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
  const supabase = await createClient();

  // Get all products
  const { data: products, error: productsError } = await supabase
    .from('products')
    .select('sku, model_name, category_badge, image_url');

  if (productsError) {
    return { data: [], error: productsError.message };
  }

  // Get aggregated inventory counts grouped by SKU and status (excluding SOLD)
  const { data: summaryRows, error: summaryError } = await supabase
    .from('inventory_stock_summary')
    .select('sku, status, count')
    .neq('status', 'SOLD');

  if (summaryError) {
    return { data: [], error: summaryError.message };
  }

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
  const supabase = await createClient();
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

