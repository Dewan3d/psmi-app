'use server';

// ============================================================
// PSMI System — Aftersales Replacement Server Actions
// ============================================================
// Manages unit replacements for customers who previously bought
// power stations. Supports both linking to an existing outbound
// sale or manual entry for pre-system sales.
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { requireAccess } from '@/lib/auth/require-access';
import {
  AftersalesReplacement,
  AftersalesReplacementItem,
  AftersalesReplacementWithDetails,
} from '@/lib/types/database';

function sanitizePostgrestTerm(raw: string): string {
  return raw.trim().replace(/[,%()\\]/g, '');
}

export interface CreateReplacementInput {
  linked_transaction_id?: string | null;
  customer_name: string;
  reason: string;
  notes?: string | null;
  replaced_at?: string | null;
  user_id?: string;
  items: {
    original_serial: string;
    replacement_serial?: string | null;
    sku: string;
  }[];
}

// ── 1. Create Aftersales Replacement ─────────────────────────
export async function createAftersalesReplacement(
  input: CreateReplacementInput
): Promise<{ data: AftersalesReplacement | null; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'createAftersalesReplacement',
    resourceTable: 'aftersales_replacements',
    logSuccess: true,
  });
  if (!auth.ok) return { data: null, error: auth.error };

  const supabase = await createClient();

  if (!input.customer_name?.trim()) {
    return { data: null, error: 'Customer name is required' };
  }
  if (!input.reason?.trim()) {
    return { data: null, error: 'Reason for replacement is required' };
  }
  if (!input.items || input.items.length === 0) {
    return { data: null, error: 'At least one item must be added for replacement' };
  }

  // 1. Fetch product information for all SKUs in input to know serialized vs non-serialized
  const skus = [...new Set(input.items.map((i) => i.sku))];
  const { data: productsData, error: prodError } = await supabase
    .from('products')
    .select('sku, is_serialized, model_name')
    .in('sku', skus);

  if (prodError) {
    return { data: null, error: `Failed to fetch product details: ${prodError.message}` };
  }

  const prodMap = new Map((productsData || []).map((p) => [p.sku, p]));

  // 2. Prepare items with serials and auto-allocate FIFO for non-serialized items
  const processedItems: {
    original_serial: string;
    replacement_serial: string | null;
    sku: string;
    is_serialized: boolean;
  }[] = [];

  const usedSerials = new Set<string>();

  for (const item of input.items) {
    const prod = prodMap.get(item.sku);
    const isSerialized = prod ? prod.is_serialized !== false : (item.original_serial !== 'N/A' && !item.original_serial.startsWith('NS-'));

    let origSerial = item.original_serial?.trim() || '';
    let repSerial = item.replacement_serial?.trim() || null;

    if (!isSerialized) {
      if (!origSerial || origSerial === 'N/A') {
        origSerial = 'N/A';
      }

      // If replacement serial is empty, AUTO, or NON-SERIALIZED, auto-allocate from stock FIFO
      if (!repSerial || repSerial === 'AUTO' || repSerial === 'NON-SERIALIZED') {
        const { data: availUnits, error: availErr } = await supabase
          .from('inventory_units')
          .select('serial_number')
          .eq('sku', item.sku)
          .in('status', ['IN_WAREHOUSE', 'IN_BRANCH'])
          .order('upload_date', { ascending: true });

        if (availErr) {
          return { data: null, error: `Error checking stock for ${prod?.model_name || item.sku}: ${availErr.message}` };
        }

        const foundUnit = (availUnits || []).find((u) => !usedSerials.has(u.serial_number));
        if (!foundUnit) {
          return {
            data: null,
            error: `Insufficient stock for replacement "${prod?.model_name || item.sku}". No available units in warehouse or branch.`,
          };
        }

        repSerial = foundUnit.serial_number;
      }
    } else {
      // Serialized product validation
      if (!origSerial) {
        return { data: null, error: `Original serial number is required for serialized unit (${prod?.model_name || item.sku})` };
      }
      if (!repSerial) {
        return { data: null, error: `Replacement serial number is required for serialized unit (${prod?.model_name || item.sku})` };
      }
    }

    if (repSerial) {
      usedSerials.add(repSerial);
    }

    processedItems.push({
      original_serial: origSerial,
      replacement_serial: repSerial,
      sku: item.sku,
      is_serialized: isSerialized,
    });
  }

  // 3. Validate that all serialized replacementSerials exist and are in stock
  const allReplacementSerials = processedItems
    .map((i) => i.replacement_serial)
    .filter((s): s is string => !!s);

  if (allReplacementSerials.length > 0) {
    const { data: availableUnits, error: unitCheckError } = await supabase
      .from('inventory_units')
      .select('serial_number, status')
      .in('serial_number', allReplacementSerials);

    if (unitCheckError) {
      return { data: null, error: `Failed to check replacement units: ${unitCheckError.message}` };
    }

    const availableMap = new Map((availableUnits || []).map((u) => [u.serial_number, u.status]));

    for (const sn of allReplacementSerials) {
      const status = availableMap.get(sn);
      if (!status) {
        return { data: null, error: `Replacement unit ${sn} was not found in inventory.` };
      }
      if (status !== 'IN_WAREHOUSE' && status !== 'IN_BRANCH') {
        return {
          data: null,
          error: `Replacement unit ${sn} cannot be issued. Current status is ${status}. Must be IN_WAREHOUSE or IN_BRANCH.`,
        };
      }
    }
  }

  // 4. Insert replacement record (with graceful fallback if replaced_at column not yet migrated)
  const insertPayload: Record<string, any> = {
    linked_transaction_id: input.linked_transaction_id || null,
    customer_name: input.customer_name.trim(),
    reason: input.reason.trim(),
    notes: input.notes?.trim() || null,
    handled_by: auth.user.userId,
  };

  if (input.replaced_at && input.replaced_at.trim()) {
    const rawDate = input.replaced_at.trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? new Date(`${rawDate}T12:00:00.000Z`)
      : new Date(rawDate);
    if (!Number.isNaN(parsed.getTime())) {
      insertPayload.replaced_at = parsed.toISOString();
    }
  } else {
    insertPayload.replaced_at = new Date().toISOString();
  }

  let { data: replacement, error: repError } = await supabase
    .from('aftersales_replacements')
    .insert(insertPayload)
    .select()
    .single();

  if (repError && repError.message?.includes('replaced_at')) {
    delete insertPayload.replaced_at;
    const retry = await supabase
      .from('aftersales_replacements')
      .insert(insertPayload)
      .select()
      .single();
    replacement = retry.data;
    repError = retry.error;
  }

  if (repError || !replacement) {
    return { data: null, error: repError?.message || 'Failed to record aftersales replacement' };
  }

  // 5. Insert replacement items
  const itemRows = processedItems.map((i) => ({
    replacement_id: replacement.id,
    original_serial: i.original_serial,
    replacement_serial: i.replacement_serial,
    sku: i.sku.trim(),
  }));

  const { error: itemsError } = await supabase
    .from('aftersales_replacement_items')
    .insert(itemRows);

  if (itemsError) {
    console.error('Failed to create aftersales replacement items:', itemsError.message);
  }

  // 6. Mark replacement units as SOLD (taken out of stock)
  if (allReplacementSerials.length > 0) {
    const { error: updateRepError } = await supabase
      .from('inventory_units')
      .update({ status: 'SOLD' })
      .in('serial_number', allReplacementSerials);

    if (updateRepError) {
      console.error('Failed to update replacement unit status:', updateRepError.message);
    }
  }

  // 7. If original serials exist in our system (and are not 'N/A'), mark them as DAMAGED_REPAIR
  const originalSerialsToUpdate = processedItems
    .filter((i) => i.is_serialized && i.original_serial && i.original_serial !== 'N/A')
    .map((i) => i.original_serial);

  if (originalSerialsToUpdate.length > 0) {
    await supabase
      .from('inventory_units')
      .update({ status: 'DAMAGED_REPAIR' })
      .in('serial_number', originalSerialsToUpdate);
  }

  revalidatePath('/aftersales');
  revalidatePath('/stock');
  revalidatePath('/outbound');
  revalidatePath('/sales');
  revalidatePath('/inventory');

  return { data: replacement, error: null };
}

// ── 2. Get Aftersales Replacements List ───────────────────────
export async function getAftersalesReplacements(filters?: {
  search?: string;
  from_date?: string;
  to_date?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  data: AftersalesReplacementWithDetails[];
  total: number;
  error: string | null;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getAftersalesReplacements',
    resourceTable: 'aftersales_replacements',
  });
  if (!auth.ok) return { data: [], total: 0, error: auth.error };

  const supabase = await createClient();

  const limit = filters?.limit || 50;
  const offset = filters?.offset || 0;
  const safeSearch = filters?.search ? sanitizePostgrestTerm(filters.search) : '';

  const buildQuery = (useReplacedAt: boolean) => {
    let q = supabase
      .from('aftersales_replacements')
      .select('*', { count: 'exact' });

    if (useReplacedAt) {
      q = q
        .order('replaced_at', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false });
      if (filters?.from_date && filters?.to_date) {
        q = q.or(
          `and(replaced_at.gte.${filters.from_date},replaced_at.lte.${filters.to_date}),and(replaced_at.is.null,created_at.gte.${filters.from_date},created_at.lte.${filters.to_date})`
        );
      } else if (filters?.from_date) {
        q = q.or(`replaced_at.gte.${filters.from_date},and(replaced_at.is.null,created_at.gte.${filters.from_date})`);
      } else if (filters?.to_date) {
        q = q.or(`replaced_at.lte.${filters.to_date},and(replaced_at.is.null,created_at.lte.${filters.to_date})`);
      }
    } else {
      q = q.order('created_at', { ascending: false });
      if (filters?.from_date) q = q.gte('created_at', filters.from_date);
      if (filters?.to_date) q = q.lte('created_at', filters.to_date);
    }

    if (safeSearch) {
      q = q.or(`customer_name.ilike.%${safeSearch}%,reason.ilike.%${safeSearch}%`);
    }

    return q.range(offset, offset + limit - 1);
  };

  let { data: replacements, count, error } = await buildQuery(true);
  if (error && error.message?.includes('replaced_at')) {
    const fallback = await buildQuery(false);
    replacements = fallback.data;
    count = fallback.count;
    error = fallback.error;
  }

  if (error) {
    return { data: [], total: 0, error: error.message };
  }

  if (!replacements || replacements.length === 0) {
    return { data: [], total: count || 0, error: null };
  }

  const repIds = replacements.map((r) => r.id);
  const handlerIds = [...new Set(replacements.map((r) => r.handled_by))];
  const linkedTxnIds = [
    ...new Set(
      replacements
        .map((r) => r.linked_transaction_id)
        .filter((id): id is string => !!id)
    ),
  ];

  // Fetch handlers, linked transactions, items and products concurrently
  const [
    { data: profiles },
    { data: linkedTxns },
    { data: items },
  ] = await Promise.all([
    supabase.from('profiles').select('*').in('id', handlerIds),
    linkedTxnIds.length > 0
      ? supabase.from('transactions').select('*').in('id', linkedTxnIds)
      : Promise.resolve({ data: [] }),
    supabase.from('aftersales_replacement_items').select('*').in('replacement_id', repIds),
  ]);

  const profileMap = new Map((profiles || []).map((p) => [p.id, p]));
  const txnMap = new Map((linkedTxns || []).map((t) => [t.id, t]));

  // Get unique SKUs from items to fetch products
  const skus = [...new Set((items || []).map((i) => i.sku))];
  let productMap = new Map<string, any>();
  if (skus.length > 0) {
    const { data: products } = await supabase
      .from('products')
      .select('*')
      .in('sku', skus);
    productMap = new Map((products || []).map((p) => [p.sku, p]));
  }

  // Group items by replacement_id
  const itemsByRep = new Map<string, any[]>();
  for (const item of items || []) {
    const arr = itemsByRep.get(item.replacement_id) || [];
    arr.push({
      ...item,
      product: productMap.get(item.sku) || null,
    });
    itemsByRep.set(item.replacement_id, arr);
  }

  const result: AftersalesReplacementWithDetails[] = replacements.map((r) => ({
    ...r,
    profiles: profileMap.get(r.handled_by),
    linked_transaction: r.linked_transaction_id ? txnMap.get(r.linked_transaction_id) || null : null,
    items: itemsByRep.get(r.id) || [],
  }));

  return { data: result, total: count || 0, error: null };
}

// ── 3. Search Outbound Orders (for linking) ───────────────────
export async function searchOutboundOrdersForReplacement(query: string): Promise<{
  data: {
    transaction_id: string;
    tracking_number: string | null;
    customer_name: string | null;
    sales_manager: string | null;
    route: string | null;
    created_at: string;
    items: {
      serial_number: string;
      sku: string;
      model_name: string;
    }[];
  }[];
  error: string | null;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'searchOutboundOrdersForReplacement',
    resourceTable: 'transactions',
  });
  if (!auth.ok) return { data: [], error: auth.error };

  const supabase = await createClient();
  const trimmed = sanitizePostgrestTerm(query);

  if (!trimmed) {
    return { data: [], error: null };
  }

  // 1. Search by customer_name or tracking_number on transactions
  const { data: txnsByText } = await supabase
    .from('transactions')
    .select('id, tracking_number, customer_name, sales_manager, route, created_at')
    .eq('type', 'OUTBOUND')
    .or(`customer_name.ilike.%${trimmed}%,tracking_number.ilike.%${trimmed}%,sales_manager.ilike.%${trimmed}%`)
    .limit(10);

  // 2. Search by serial_number in transaction_items
  const { data: itemsBySerial } = await supabase
    .from('transaction_items')
    .select('transaction_id')
    .ilike('serial_number', `%${trimmed}%`)
    .limit(10);

  const matchedTxnIds = new Set<string>();
  (txnsByText || []).forEach((t) => matchedTxnIds.add(t.id));
  (itemsBySerial || []).forEach((i) => matchedTxnIds.add(i.transaction_id));

  if (matchedTxnIds.size === 0) {
    return { data: [], error: null };
  }

  const idList = Array.from(matchedTxnIds);

  // Fetch full transaction records
  const { data: transactions, error: txnError } = await supabase
    .from('transactions')
    .select('id, tracking_number, customer_name, sales_manager, route, created_at')
    .in('id', idList)
    .order('created_at', { ascending: false });

  if (txnError || !transactions) {
    return { data: [], error: txnError?.message || 'Failed to search transactions' };
  }

  // Fetch items for these transactions
  const { data: items } = await supabase
    .from('transaction_items')
    .select('transaction_id, serial_number')
    .in('transaction_id', idList);

  const serials = (items || []).map((i) => i.serial_number);
  const { data: units } = await supabase
    .from('inventory_units')
    .select('serial_number, sku')
    .in('serial_number', serials);

  const unitMap = new Map((units || []).map((u) => [u.serial_number, u.sku]));
  const skus = [...new Set(Array.from(unitMap.values()))];

  const { data: products } = await supabase
    .from('products')
    .select('sku, model_name')
    .in('sku', skus);

  const productMap = new Map((products || []).map((p) => [p.sku, p.model_name]));

  const itemsByTxn = new Map<string, any[]>();
  for (const item of items || []) {
    const sku = unitMap.get(item.serial_number) || 'UNKNOWN';
    const modelName = productMap.get(sku) || sku;
    const arr = itemsByTxn.get(item.transaction_id) || [];
    arr.push({
      serial_number: item.serial_number,
      sku,
      model_name: modelName,
    });
    itemsByTxn.set(item.transaction_id, arr);
  }

  const results = transactions.map((t) => ({
    transaction_id: t.id,
    tracking_number: t.tracking_number,
    customer_name: t.customer_name,
    sales_manager: t.sales_manager,
    route: t.route,
    created_at: t.created_at,
    items: itemsByTxn.get(t.id) || [],
  }));

  return { data: results, error: null };
}

// ── 4. Summary Statistics for Aftersales ──────────────────────
export async function getAftersalesStats(): Promise<{
  data: {
    totalReplacements: number;
    replacementsThisMonth: number;
    unitsReplaced: number;
  };
  error: string | null;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getAftersalesStats',
    resourceTable: 'aftersales_replacements',
  });
  if (!auth.ok) {
    return {
      data: { totalReplacements: 0, replacementsThisMonth: 0, unitsReplaced: 0 },
      error: auth.error,
    };
  }

  const supabase = await createClient();

  // Total replacements
  const { count: totalReplacements, error: totalErr } = await supabase
    .from('aftersales_replacements')
    .select('*', { count: 'exact', head: true });

  if (totalErr) {
    return {
      data: { totalReplacements: 0, replacementsThisMonth: 0, unitsReplaced: 0 },
      error: totalErr.message,
    };
  }

  // Replacements this month
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);

  const { count: thisMonth, error: monthErr } = await supabase
    .from('aftersales_replacements')
    .select('*', { count: 'exact', head: true })
    .gte('created_at', startOfMonth.toISOString());

  // Total replacement items
  const { count: totalItems, error: itemsErr } = await supabase
    .from('aftersales_replacement_items')
    .select('*', { count: 'exact', head: true });

  return {
    data: {
      totalReplacements: totalReplacements || 0,
      replacementsThisMonth: thisMonth || 0,
      unitsReplaced: totalItems || 0,
    },
    error: monthErr?.message || itemsErr?.message || null,
  };
}
