'use server';

// ============================================================
// PSMI System — Outbound Transaction Server Actions
// ============================================================
// Handles outbound dispatch with concurrency locking to prevent
// double-booking of serial numbers.
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { signVerificationDocUrl } from '@/lib/storage/verification-docs';
import type { OutboundRoute, Transaction } from '@/lib/types/database';
import { sendWeChatOutboundNotification } from '@/lib/wechat';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';

export async function reserveUnits(data: {
  serial_numbers: string[];
  user_id?: string;
}): Promise<{
  reserved: string[];
  errors: { serial_number: string; error: string }[];
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF'],
    actionName: 'reserveUnits',
    resourceTable: 'inventory_units',
  });
  if (!auth.ok) {
    return { reserved: [], errors: [{ serial_number: 'AUTH', error: auth.error }] };
  }

  const supabase = await createClient();

  const reserved: string[] = [];
  const errors: { serial_number: string; error: string }[] = [];
  const cleanSerials = data.serial_numbers.map((s) => s.trim()).filter(Boolean);

  // Fast chunked batching (200 units per batch) to eliminate Vercel timeouts and network overhead
  const CHUNK_SIZE = 200;
  for (let i = 0; i < cleanSerials.length; i += CHUNK_SIZE) {
    const chunk = cleanSerials.slice(i, i + CHUNK_SIZE);

    // 1. Fetch valid units in this chunk
    const { data: units, error: fetchError } = await supabase
      .from('inventory_units')
      .select('serial_number, status')
      .in('serial_number', chunk);

    if (fetchError) {
      chunk.forEach((sn) => errors.push({ serial_number: sn, error: fetchError.message }));
      continue;
    }

    const unitMap = new Map((units || []).map((u) => [u.serial_number, u.status]));
    const validSerials: string[] = [];

    for (const sn of chunk) {
      const status = unitMap.get(sn);
      if (!status) {
        errors.push({ serial_number: sn, error: 'Serial number not found' });
      } else if (status !== 'IN_WAREHOUSE' && status !== 'IN_BRANCH') {
        errors.push({ serial_number: sn, error: `Cannot reserve: current status is ${status}` });
      } else {
        validSerials.push(sn);
      }
    }

    if (validSerials.length > 0) {
      const { error: updateError } = await supabase
        .from('inventory_units')
        .update({ status: 'RESERVED' })
        .in('serial_number', validSerials)
        .in('status', ['IN_WAREHOUSE', 'IN_BRANCH']);

      if (updateError) {
        validSerials.forEach((sn) => errors.push({ serial_number: sn, error: updateError.message }));
      } else {
        reserved.push(...validSerials);
      }
    }
  }

  return { reserved, errors };
}

export async function createOutboundTransaction(data: {
  route: OutboundRoute;
  from_location_id: string;
  to_location_id?: string;
  serial_numbers: string[];
  user_id?: string;
  notes?: string;
  customer_name?: string;
  sales_manager?: string;
  sold_at?: string;
  is_donation?: boolean;
  donation_program?: string;
  item_prices?: { serial_number: string; sale_price: number }[];
}): Promise<{ data: Transaction | null; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF'],
    locationId: data.from_location_id,
    actionName: 'createOutboundTransaction',
    resourceTable: 'transactions',
    logSuccess: true,
  });
  if (!auth.ok) return { data: null, error: auth.error };

  const supabase = await createClient();

  if (data.serial_numbers.length === 0) {
    return { data: null, error: 'No serial numbers provided' };
  }

  // Verify all serials are currently RESERVED
  const { data: units } = await supabase
    .from('inventory_units')
    .select('serial_number, status')
    .in('serial_number', data.serial_numbers);

  const nonReserved = (units || []).filter((u) => u.status !== 'RESERVED');
  if (nonReserved.length > 0) {
    const sns = nonReserved.map((u) => u.serial_number).join(', ');
    return {
      data: null,
      error: `Units not reserved (reserve them first): ${sns}`,
    };
  }

  // 1. Create transaction
  const insertPayload: any = {
    type: 'OUTBOUND',
    route: data.route,
    from_location_id: data.from_location_id,
    to_location_id: data.to_location_id || null,
    user_id: auth.user.userId,
    notes: data.notes || null,
    customer_name: data.customer_name || null,
    sales_manager: data.sales_manager || null,
  };

  if (data.is_donation !== undefined) {
    insertPayload.is_donation = Boolean(data.is_donation);
  }
  if (data.donation_program) {
    insertPayload.donation_program = data.donation_program;
  }

  if (data.sold_at) {
    insertPayload.sold_at = new Date(data.sold_at).toISOString();
  }

  let { data: transaction, error: txnError } = await supabase
    .from('transactions')
    .insert(insertPayload)
    .select()
    .single();

  if (txnError && (txnError.message?.includes('is_donation') || txnError.message?.includes('donation_program') || txnError.message?.includes('sold_at'))) {
    if (txnError.message?.includes('is_donation')) delete insertPayload.is_donation;
    if (txnError.message?.includes('donation_program')) delete insertPayload.donation_program;
    if (txnError.message?.includes('sold_at')) delete insertPayload.sold_at;
    const retry = await supabase
      .from('transactions')
      .insert(insertPayload)
      .select()
      .single();
    transaction = retry.data;
    txnError = retry.error;
  }

  if (txnError) {
    return {
      data: null,
      error: `Failed to create transaction: ${txnError.message}`,
    };
  }

  // 2. Create transaction items
  // Build a price lookup map for quick access
  const priceMap = new Map<string, number>();
  if (data.item_prices) {
    for (const ip of data.item_prices) {
      priceMap.set(ip.serial_number.trim(), ip.sale_price);
    }
  }

  const itemRows = data.serial_numbers.map((sn) => ({
    transaction_id: transaction.id,
    serial_number: sn.trim(),
    sale_price: priceMap.get(sn.trim()) ?? null,
  }));

  const { error: itemsError } = await supabase
    .from('transaction_items')
    .insert(itemRows);

  if (itemsError) {
    console.error('Failed to create transaction items:', itemsError.message);
  }

  // 3. Update all units to IN_TRANSIT
  const { error: updateError } = await supabase
    .from('inventory_units')
    .update({ status: 'IN_TRANSIT' })
    .in('serial_number', data.serial_numbers);

  if (updateError) {
    console.error('Failed to update unit statuses:', updateError.message);
  }

  // 4. Trigger automated WeChat notification (async non-blocking)
  // Dispatch WeChat alert asynchronously after response completes (never blocks outbound UI)
  after(async () => {
    try {
      const admin = createAdminClient();
      const [{ data: fromLoc }, { data: toLoc }, { data: profile }] = await Promise.all([
        admin.from('locations').select('name').eq('id', data.from_location_id).single(),
        data.to_location_id ? admin.from('locations').select('name').eq('id', data.to_location_id).single() : Promise.resolve({ data: null }),
        admin.from('profiles').select('full_name').eq('id', auth.user.userId).single(),
      ]);

      await sendWeChatOutboundNotification({
        trackingNumber: transaction.tracking_number || 'N/A',
        route: data.route,
        fromLocation: fromLoc?.name || 'Main Warehouse',
        toLocation: toLoc?.name || (data.route === 'B2B' ? 'Business Partner' : data.route === 'B2C' ? 'Customer Direct' : 'Branch Destination'),
        itemsCount: data.serial_numbers.length,
        dispatchedBy: profile?.full_name || undefined,
        notes: data.notes || undefined,
      });
    } catch (err) {
      console.warn('Background WeChat alert skipped:', err);
    }
  });

  return { data: transaction, error: null };
}

// ── Fast Chunked Background Outbound Actions ─────────────────
// Allows large dispatches (1,000+ units) to start immediately and process
// in lightweight 200-unit background chunks without Vercel timeout errors.

export async function initiateOutboundTransaction(data: {
  route: OutboundRoute;
  from_location_id: string;
  to_location_id?: string;
  total_units: number;
  user_id?: string;
  notes?: string;
  customer_name?: string;
  sales_manager?: string;
  sold_at?: string;
  is_donation?: boolean;
  donation_program?: string;
}): Promise<{ data: Transaction | null; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF'],
    locationId: data.from_location_id,
    actionName: 'initiateOutboundTransaction',
    resourceTable: 'transactions',
    logSuccess: true,
  });
  if (!auth.ok) return { data: null, error: auth.error };

  const supabase = await createClient();

  const insertPayload: any = {
    type: 'OUTBOUND',
    route: data.route,
    from_location_id: data.from_location_id,
    to_location_id: data.to_location_id || null,
    user_id: auth.user.userId,
    notes: data.notes || null,
    customer_name: data.customer_name || null,
    sales_manager: data.sales_manager || null,
    total_units_ordered: data.total_units,
    verified: false,
  };

  if (data.is_donation !== undefined) {
    insertPayload.is_donation = Boolean(data.is_donation);
  }
  if (data.donation_program) {
    insertPayload.donation_program = data.donation_program;
  }
  if (data.sold_at) {
    insertPayload.sold_at = new Date(data.sold_at).toISOString();
  }

  let { data: transaction, error: txnError } = await supabase
    .from('transactions')
    .insert(insertPayload)
    .select()
    .single();

  if (txnError && (txnError.message?.includes('is_donation') || txnError.message?.includes('donation_program') || txnError.message?.includes('sold_at'))) {
    if (txnError.message?.includes('is_donation')) delete insertPayload.is_donation;
    if (txnError.message?.includes('donation_program')) delete insertPayload.donation_program;
    if (txnError.message?.includes('sold_at')) delete insertPayload.sold_at;
    const retry = await supabase
      .from('transactions')
      .insert(insertPayload)
      .select()
      .single();
    transaction = retry.data;
    txnError = retry.error;
  }

  if (txnError) {
    return { data: null, error: `Failed to initiate outbound: ${txnError.message}` };
  }

  return { data: transaction, error: null };
}

export async function processOutboundBatchChunk(data: {
  transaction_id: string;
  serial_numbers: string[];
  item_prices?: { serial_number: string; sale_price: number }[];
}): Promise<{ processed: number; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF'],
    actionName: 'processOutboundBatchChunk',
    resourceTable: 'transaction_items',
    resourceId: data.transaction_id,
  });
  if (!auth.ok) return { processed: 0, error: auth.error };

  const supabase = await createClient();
  const cleanSerials = data.serial_numbers.map((s) => s.trim()).filter(Boolean);

  if (cleanSerials.length === 0) {
    return { processed: 0, error: null };
  }

  const priceMap = new Map<string, number>();
  if (data.item_prices) {
    for (const ip of data.item_prices) {
      priceMap.set(ip.serial_number.trim(), ip.sale_price);
    }
  }

  // 1. Insert transaction items for this chunk
  const itemRows = cleanSerials.map((sn) => ({
    transaction_id: data.transaction_id,
    serial_number: sn,
    sale_price: priceMap.get(sn) ?? null,
  }));

  const { error: itemsError } = await supabase
    .from('transaction_items')
    .insert(itemRows);

  if (itemsError) {
    return { processed: 0, error: `Failed to insert transaction items: ${itemsError.message}` };
  }

  // 2. Update units status to IN_TRANSIT
  const { error: updateError } = await supabase
    .from('inventory_units')
    .update({ status: 'IN_TRANSIT' })
    .in('serial_number', cleanSerials);

  if (updateError) {
    return { processed: cleanSerials.length, error: `Failed to update status to IN_TRANSIT: ${updateError.message}` };
  }

  return { processed: cleanSerials.length, error: null };
}

export async function finalizeOutboundTransaction(data: {
  transaction_id: string;
  route: OutboundRoute;
  from_location_id: string;
  to_location_id?: string;
  user_id?: string;
  items_count: number;
  notes?: string;
}): Promise<{ success: boolean; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF'],
    locationId: data.from_location_id,
    actionName: 'finalizeOutboundTransaction',
    resourceTable: 'transactions',
    resourceId: data.transaction_id,
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, error: auth.error };

  const supabase = await createClient();

  // 1. Calculate total order amount from all inserted items
  const { data: items } = await supabase
    .from('transaction_items')
    .select('sale_price')
    .eq('transaction_id', data.transaction_id);

  let totalAmount = 0;
  if (items) {
    for (const item of items) {
      if (item.sale_price) totalAmount += Number(item.sale_price);
    }
  }

  await supabase
    .from('transactions')
    .update({
      total_order_amount: totalAmount > 0 ? totalAmount : null,
      total_units_ordered: data.items_count,
    })
    .eq('id', data.transaction_id);

  // 2. Send WeChat notification (async non-blocking)
  // Dispatch WeChat alert asynchronously after response completes
  after(async () => {
    try {
      const admin = createAdminClient();
      const [{ data: fromLoc }, { data: toLoc }, { data: profile }, { data: txn }] = await Promise.all([
        admin.from('locations').select('name').eq('id', data.from_location_id).single(),
        data.to_location_id ? admin.from('locations').select('name').eq('id', data.to_location_id).single() : Promise.resolve({ data: null }),
        admin.from('profiles').select('full_name').eq('id', auth.user.userId).single(),
        admin.from('transactions').select('tracking_number').eq('id', data.transaction_id).single(),
      ]);

      await sendWeChatOutboundNotification({
        trackingNumber: txn?.tracking_number || 'N/A',
        route: data.route,
        fromLocation: fromLoc?.name || 'Main Warehouse',
        toLocation: toLoc?.name || (data.route === 'B2B' ? 'Business Partner' : data.route === 'B2C' ? 'Customer Direct' : 'Branch Destination'),
        itemsCount: data.items_count,
        dispatchedBy: profile?.full_name || undefined,
        notes: data.notes || undefined,
      });
    } catch (err) {
      console.warn('Background WeChat dispatch alert skipped:', err);
    }
  });

  try {
    revalidatePath('/outbound');
    revalidatePath('/inventory');
    revalidatePath('/');
  } catch {}

  return { success: true, error: null };
}

export async function cancelOutbound(
  transactionId: string
): Promise<{ error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF'],
    actionName: 'cancelOutbound',
    resourceTable: 'transactions',
    resourceId: transactionId,
    logSuccess: true,
  });
  if (!auth.ok) return { error: auth.error };

  const supabase = await createClient();

  // Get all serial numbers from this transaction
  const { data: items } = await supabase
    .from('transaction_items')
    .select('serial_number')
    .eq('transaction_id', transactionId);

  if (!items || items.length === 0) {
    return { error: 'No items found for this transaction' };
  }

  const serialNumbers = items.map((i) => i.serial_number);

  // Revert status from RESERVED or IN_TRANSIT back to IN_WAREHOUSE
  const { error } = await supabase
    .from('inventory_units')
    .update({ status: 'IN_WAREHOUSE' })
    .in('serial_number', serialNumbers)
    .in('status', ['RESERVED', 'IN_TRANSIT']);

  if (error) {
    return { error: error.message };
  }

  return { error: null };
}

export async function getOutboundTransactions(filters?: {
  route?: OutboundRoute;
  verified?: boolean;
  limit?: number;
}): Promise<{ data: Transaction[]; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getOutboundTransactions',
    resourceTable: 'transactions',
  });
  if (!auth.ok) return { data: [], error: auth.error };

  const supabase = await createClient();

  let query = supabase
    .from('transactions')
    .select('*')
    .eq('type', 'OUTBOUND')
    .order('created_at', { ascending: false });

  if (filters?.route) {
    query = query.eq('route', filters.route);
  }
  if (filters?.verified !== undefined) {
    query = query.eq('verified', filters.verified);
  }
  if (filters?.limit) {
    query = query.limit(filters.limit);
  }

  const { data, error } = await query;

  if (error) {
    return { data: [], error: error.message };
  }

  return { data: data || [], error: null };
}

// ── Resolve non-serialized quantities to virtual serials (FIFO) ───
export async function getFifoSerialsForQuantity(data: {
  sku: string;
  location_id: string;
  quantity: number;
  exclude_serials?: string[];
}): Promise<{ serial_numbers: string[]; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    locationId: data.location_id,
    actionName: 'getFifoSerialsForQuantity',
    resourceTable: 'inventory_units',
    resourceId: data.sku,
  });
  if (!auth.ok) return { serial_numbers: [], error: auth.error };

  const supabase = await createClient();

  const excludeSet = new Set((data.exclude_serials || []).filter(Boolean));
  // If excluding a small number of serials (<= 30), PostgREST URL filter is compact and fast.
  // When excluding more, PostgREST query URLs exceed the 16KB header limit causing 400 Bad Request.
  // So we page through available units in memory to safely collect required FIFO units.
  const collectedSerials: string[] = [];
  const pageSize = Math.max(100, Math.min(1000, data.quantity + excludeSet.size));
  let from = 0;
  let hasMore = true;

  while (hasMore && collectedSerials.length < data.quantity) {
    let query = supabase
      .from('inventory_units')
      .select('serial_number')
      .eq('sku', data.sku)
      .eq('location_id', data.location_id)
      .in('status', ['IN_WAREHOUSE', 'IN_BRANCH'])
      .order('upload_date', { ascending: true })
      .range(from, from + pageSize - 1);

    if (excludeSet.size > 0 && excludeSet.size <= 30) {
      const cleanExcludes = Array.from(excludeSet)
        .map((s) => s.replace(/["\\,()]/g, ''))
        .filter(Boolean);
      if (cleanExcludes.length > 0) {
        query = query.not('serial_number', 'in', `(${cleanExcludes.map((s) => `"${s}"`).join(',')})`);
      }
    }

    const { data: units, error } = await query;

    if (error) {
      return { serial_numbers: [], error: error.message };
    }

    if (!units || units.length === 0) {
      hasMore = false;
      break;
    }

    for (const u of units) {
      if (!excludeSet.has(u.serial_number)) {
        collectedSerials.push(u.serial_number);
        if (collectedSerials.length >= data.quantity) {
          break;
        }
      }
    }

    if (units.length < pageSize) {
      hasMore = false;
    } else {
      from += pageSize;
    }
  }

  if (collectedSerials.length < data.quantity) {
    return {
      serial_numbers: [],
      error: `Insufficient stock for SKU "${data.sku}". Requested: ${data.quantity}, Available: ${collectedSerials.length}.`,
    };
  }

  return {
    serial_numbers: collectedSerials,
    error: null,
  };
}

// ── Delete outbound dispatch (revert units status and remove transaction) ────
export async function deleteOutboundTransaction(transactionId: string): Promise<{ error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'deleteOutboundTransaction',
    resourceTable: 'transactions',
    resourceId: transactionId,
    logSuccess: true,
  });
  if (!auth.ok) {
    return { error: auth.error };
  }

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = await createClient();
  }

  // 1. Fetch transaction details
  const { data: txn, error: txnFetchError } = await supabase
    .from('transactions')
    .select('from_location_id, verified')
    .eq('id', transactionId)
    .single();

  if (txnFetchError || !txn) {
    return { error: txnFetchError?.message || 'Outbound transaction not found.' };
  }

  if (txn.verified) {
    return { error: 'Cannot delete a verified outbound transaction.' };
  }

  // 2. Fetch transaction items
  const { data: items, error: itemsFetchError } = await supabase
    .from('transaction_items')
    .select('serial_number')
    .eq('transaction_id', transactionId);

  if (itemsFetchError) {
    return { error: itemsFetchError.message };
  }

  const serials = (items as Array<{ serial_number: string }> || []).map((i) => i.serial_number);

  // 3. Determine the original status based on source location type
  const { data: loc } = await supabase
    .from('locations')
    .select('type')
    .eq('id', txn.from_location_id)
    .single();

  const originalStatus = loc?.type === 'BRANCH' ? 'IN_BRANCH' : 'IN_WAREHOUSE';

  // 4. Revert inventory unit statuses (in chunks of 200 to handle 1,000+ units cleanly)
  if (serials.length > 0) {
    const CHUNK_SIZE = 200;
    for (let i = 0; i < serials.length; i += CHUNK_SIZE) {
      const chunk = serials.slice(i, i + CHUNK_SIZE);
      const { error: updateError } = await supabase
        .from('inventory_units')
        .update({ status: originalStatus })
        .in('serial_number', chunk);

      if (updateError) {
        return { error: `Failed to revert unit statuses: ${updateError.message}` };
      }
    }
  }

  // 5. Delete the transaction (cascades to delete transaction_items)
  const { error: deleteTxnError } = await supabase
    .from('transactions')
    .delete()
    .eq('id', transactionId);

  if (deleteTxnError) {
    return { error: `Failed to delete transaction: ${deleteTxnError.message}` };
  }

  return { error: null };
}

// ── Mark branch transfer as Stock Delivered (TB: IN_TRANSIT → IN_BRANCH) ────
export async function markTransferDelivered(transactionId: string): Promise<{ error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'SCR'],
    actionName: 'markTransferDelivered',
    resourceTable: 'transactions',
    resourceId: transactionId,
    logSuccess: true,
  });
  if (!auth.ok) {
    return { error: auth.error };
  }

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = await createClient();
  }

  // 1. Fetch transaction details
  const { data: txn, error: txnError } = await supabase
    .from('transactions')
    .select('id, type, route, to_location_id, verified')
    .eq('id', transactionId)
    .single();

  if (txnError || !txn) {
    return { error: txnError?.message || 'Outbound transaction not found.' };
  }

  if (
    (auth.user.role === 'SCR' || auth.user.role === 'BRANCH_STAFF') &&
    (!auth.user.locationId || txn.to_location_id !== auth.user.locationId)
  ) {
    return { error: 'Forbidden: you can only mark transfers destined for your assigned branch as delivered.' };
  }

  if (txn.verified) {
    return { error: 'This transfer has already been marked as Stock Delivered.' };
  }

  if (txn.route !== 'TB') {
    return { error: 'Only branch transfers (Transfer to Branch) can be marked as Stock Delivered.' };
  }

  // 2. Fetch transaction items
  const { data: items, error: itemsError } = await supabase
    .from('transaction_items')
    .select('serial_number')
    .eq('transaction_id', transactionId);

  if (itemsError) {
    return { error: itemsError.message };
  }

  const serials = (items || []).map((i: any) => i.serial_number);

  // 3. Update only in-transit / warehouse / reserved units to IN_BRANCH at destination branch
  //    (never overwrite units that are already SOLD, REPOSSESSED, or DAMAGED_REPAIR)
  if (serials.length > 0) {
    const updatePayload: { status: 'IN_BRANCH'; location_id?: string } = {
      status: 'IN_BRANCH',
    };
    if (txn.to_location_id) {
      updatePayload.location_id = txn.to_location_id;
    }

    const CHUNK_SIZE = 200;
    for (let i = 0; i < serials.length; i += CHUNK_SIZE) {
      const chunk = serials.slice(i, i + CHUNK_SIZE);
      const { error: unitsError } = await supabase
        .from('inventory_units')
        .update(updatePayload)
        .in('serial_number', chunk)
        .in('status', ['IN_TRANSIT', 'RESERVED', 'IN_WAREHOUSE']);

      if (unitsError) {
        return { error: `Failed to update inventory unit status: ${unitsError.message}` };
      }
    }
  }

  // 4. Mark transaction as verified (completed)
  const { error: updateTxnError } = await supabase
    .from('transactions')
    .update({ verified: true })
    .eq('id', transactionId);

  if (updateTxnError) {
    return { error: `Failed to update transaction status: ${updateTxnError.message}` };
  }

  try {
    revalidatePath('/outbound');
    revalidatePath('/inventory');
    revalidatePath('/');
  } catch {}

  return { error: null };
}

// ── Bulk mark all unverified Branch Transfers (TB) as Stock Delivered ────────
export async function markAllTransfersDelivered(): Promise<{
  deliveredCount: number;
  unitsUpdated: number;
  error: string | null;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'markAllTransfersDelivered',
    resourceTable: 'transactions',
    logSuccess: true,
  });
  if (!auth.ok) {
    return { deliveredCount: 0, unitsUpdated: 0, error: auth.error };
  }

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = await createClient();
  }

  const { data: pendingTxns, error: fetchErr } = await supabase
    .from('transactions')
    .select('id, to_location_id')
    .eq('type', 'OUTBOUND')
    .eq('route', 'TB')
    .eq('verified', false)
    .limit(1000);

  if (fetchErr) {
    return { deliveredCount: 0, unitsUpdated: 0, error: fetchErr.message };
  }

  const txns = pendingTxns || [];
  if (txns.length === 0) {
    return { deliveredCount: 0, unitsUpdated: 0, error: null };
  }

  let deliveredCount = 0;
  let unitsUpdated = 0;

  for (const txn of txns) {
    const serials: string[] = [];
    let from = 0;
    const pageSize = 1000;
    while (true) {
      const { data: items, error: itemsErr } = await supabase
        .from('transaction_items')
        .select('serial_number')
        .eq('transaction_id', txn.id)
        .range(from, from + pageSize - 1);

      if (itemsErr) {
        return { deliveredCount, unitsUpdated, error: itemsErr.message };
      }
      if (!items || items.length === 0) break;
      for (const it of items) {
        if (it.serial_number) serials.push(it.serial_number);
      }
      if (items.length < pageSize) break;
      from += pageSize;
    }

    if (serials.length > 0) {
      const updatePayload: { status: 'IN_BRANCH'; location_id?: string } = {
        status: 'IN_BRANCH',
      };
      if (txn.to_location_id) {
        updatePayload.location_id = txn.to_location_id;
      }

      for (let i = 0; i < serials.length; i += 200) {
        const chunk = serials.slice(i, i + 200);
        const { data: updatedRows, error: updErr } = await supabase
          .from('inventory_units')
          .update(updatePayload)
          .in('serial_number', chunk)
          .in('status', ['IN_TRANSIT', 'RESERVED', 'IN_WAREHOUSE'])
          .select('serial_number');

        if (updErr) {
          return { deliveredCount, unitsUpdated, error: updErr.message };
        }
        unitsUpdated += updatedRows?.length || 0;
      }
    }

    const { error: txnUpdErr } = await supabase
      .from('transactions')
      .update({ verified: true })
      .eq('id', txn.id);

    if (txnUpdErr) {
      return { deliveredCount, unitsUpdated, error: txnUpdErr.message };
    }
    deliveredCount += 1;
  }

  try {
    revalidatePath('/outbound');
    revalidatePath('/inventory');
    revalidatePath('/');
  } catch {}

  return { deliveredCount, unitsUpdated, error: null };
}

export interface OutboundDetailItem {
  serial_number: string;
  sku: string;
  model_name: string;
  category_badge: string;
  status: string;
  sale_price?: number | null;
}

export interface OutboundDetailData {
  id: string;
  tracking_number: string | null;
  type: string;
  route: OutboundRoute | string;
  verified: boolean;
  notes: string | null;
  customer_name: string | null;
  customer_phone?: string | null;
  sales_manager: string | null;
  sold_at: string | null;
  is_donation?: boolean | null;
  donation_program?: string | null;
  created_at: string;
  created_by_name: string | null;
  created_by_email: string | null;
  created_by_role: string | null;
  from_location: {
    id: string;
    name: string;
    type: string | null;
  } | null;
  to_location: {
    id: string;
    name: string;
    type: string | null;
  } | null;
  items: OutboundDetailItem[];
  verification_documents: {
    id: string;
    document_type: string;
    storage_url: string;
    uploaded_at: string;
  }[];
}

export async function getOutboundDetail(
  transactionId: string
): Promise<{ data: OutboundDetailData | null; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'getOutboundDetail',
    resourceTable: 'transactions',
    resourceId: transactionId,
  });
  if (!auth.ok) return { data: null, error: auth.error };

  try {
    let supabase: any;
    try {
      supabase = createAdminClient();
    } catch {
      supabase = await createClient();
    }

    const { data: txn, error: txnError } = await supabase
      .from('transactions')
      .select(`
        id,
        tracking_number,
        type,
        route,
        verified,
        notes,
        customer_name,
        sales_manager,
        sold_at,
        is_donation,
        donation_program,
        created_at,
        from_location_id,
        to_location_id,
        from_loc:locations!from_location_id(id, name, type),
        to_loc:locations!to_location_id(id, name, type),
        profiles(id, full_name, role),
        transaction_items(
          serial_number,
          sale_price,
          inventory_units(
            sku,
            status,
            products(sku, model_name, category_badge)
          )
        ),
        verification_documents(
          id,
          document_type,
          storage_url,
          uploaded_at
        )
      `)
      .eq('id', transactionId)
      .single();

    if (txnError || !txn) {
      return { data: null, error: txnError?.message || 'Transaction not found' };
    }

    if (
      auth.user.role === 'SCR' &&
      (!auth.user.locationId ||
        (txn.to_location_id !== auth.user.locationId && txn.from_location_id !== auth.user.locationId))
    ) {
      return { data: null, error: 'Forbidden: you can only inspect transactions for your assigned branch.' };
    }

    const items: OutboundDetailItem[] = (txn.transaction_items || []).map((ti: any) => {
      const invUnit = ti.inventory_units;
      const prod = invUnit?.products;
      return {
        serial_number: ti.serial_number,
        sku: invUnit?.sku || prod?.sku || 'Unknown SKU',
        model_name: prod?.model_name || 'Unknown Model',
        category_badge: prod?.category_badge || 'OTHER',
        status: invUnit?.status || 'UNKNOWN',
        sale_price: ti.sale_price ?? null,
      };
    });

    const verificationDocs = await Promise.all(
      (txn.verification_documents || []).map(async (vd: any) => ({
        id: vd.id,
        document_type: vd.document_type,
        storage_url: await signVerificationDocUrl(vd.storage_url),
        uploaded_at: vd.uploaded_at,
      }))
    );

    const detailData: OutboundDetailData = {
      id: txn.id,
      tracking_number: txn.tracking_number,
      type: txn.type,
      route: txn.route,
      verified: Boolean(txn.verified),
      notes: txn.notes,
      customer_name: txn.customer_name,
      sales_manager: txn.sales_manager,
      sold_at: txn.sold_at,
      is_donation: Boolean(txn.is_donation),
      donation_program: txn.donation_program || null,
      created_at: txn.created_at,
      created_by_name: txn.profiles?.full_name || null,
      created_by_email: null,
      created_by_role: txn.profiles?.role || null,
      from_location: txn.from_loc || null,
      to_location: txn.to_loc || null,
      items,
      verification_documents: verificationDocs,
    };

    return { data: detailData, error: null };
  } catch (err: any) {
    return { data: null, error: err.message || 'Failed to fetch outbound transaction detail' };
  }
}
