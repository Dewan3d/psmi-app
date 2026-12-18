'use server';

// ============================================================
// PSMI System — Global Search Server Action
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';

export type GlobalSearchResultItem = {
  id: string;
  category: 'product' | 'serial' | 'order' | 'sale';
  title: string;
  subtitle: string;
  href: string;
  badge?: string;
  badgeColor?: string;
  secondaryAction?: {
    label: string;
    href: string;
    title?: string;
  };
};

export type GlobalSearchResponse = {
  products: GlobalSearchResultItem[];
  serials: GlobalSearchResultItem[];
  orders: GlobalSearchResultItem[];
  totalCount: number;
};

type LinkedSaleInfo =
  | {
      kind: 'HQ';
      transactionId: string;
      customerName: string | null;
      trackingNumber: string | null;
      route: string | null;
      verified: boolean;
    }
  | {
      kind: 'SHS';
      orderNo: string;
      branch: string | null;
      customerName: string | null;
      orderDate: string | null;
    };

export async function performGlobalSearch(rawQuery: string): Promise<GlobalSearchResponse> {
  const query = rawQuery.trim();
  const emptyResponse: GlobalSearchResponse = {
    products: [],
    serials: [],
    orders: [],
    totalCount: 0,
  };

  if (!query || query.length < 2) {
    return emptyResponse;
  }

  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'performGlobalSearch',
    resourceTable: 'inventory_units',
  });
  if (!auth.ok) {
    return emptyResponse;
  }

  // Strip PostgREST filter syntax characters to prevent .or() predicate injection
  const safeQuery = query.replace(/[,%()\\]/g, '').trim();
  if (safeQuery.length < 2) {
    return emptyResponse;
  }

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = (await createClient()) as any;
  }

  const upperQuery = safeQuery.toUpperCase();

  try {
    // 1. Search Products / SKUs (~80 rows, instant)
    const productsPromise = supabase
      .from('products')
      .select('sku, model_name, category_badge, cost_price, retail_price')
      .or(`sku.ilike.%${safeQuery}%,model_name.ilike.%${safeQuery}%`)
      .limit(6);

    // 2. Search Serial Numbers — Primary Key B-tree range scan first (<2ms!), excluding
    //    internal PENDING-* and NS-* placeholders; fallback to substring only for 4+ char tail searches.
    const serialsPromise = (async () => {
      const { data: prefixRows, error: prefixErr } = await supabase
        .from('inventory_units')
        .select('serial_number, sku, status, locations(name), products(model_name)')
        .gte('serial_number', upperQuery)
        .lt('serial_number', `${upperQuery}\uffff`)
        .not('serial_number', 'like', 'PENDING-%')
        .not('serial_number', 'like', 'NS-%')
        .order('serial_number', { ascending: true })
        .limit(6);

      if (!prefixErr && prefixRows && prefixRows.length > 0) {
        return { data: prefixRows, error: null };
      }

      // Only run substring fallback if user typed 4+ chars (e.g. last 6 digits of a serial)
      if (safeQuery.length >= 4) {
        return supabase
          .from('inventory_units')
          .select('serial_number, sku, status, locations(name), products(model_name)')
          .ilike('serial_number', `%${safeQuery}%`)
          .not('serial_number', 'like', 'PENDING-%')
          .not('serial_number', 'like', 'NS-%')
          .limit(6);
      }

      return { data: [], error: null };
    })();

    // 3. Search Transactions (Inbound, Outbound, Sales)
    const txnsPromise = (async () => {
      try {
        const { data, error } = await supabase
          .from('transactions')
          .select(
            'id, tracking_number, type, route, verified, created_at, notes, customer_name, locations!to_location_id(name)'
          )
          .or(`tracking_number.ilike.%${safeQuery}%,notes.ilike.%${safeQuery}%,customer_name.ilike.%${safeQuery}%`)
          .order('created_at', { ascending: false })
          .limit(8);

        if (!error && data) return data;

        const { data: fallbackData } = await supabase
          .from('transactions')
          .select('id, tracking_number, type, route, created_at, notes, locations!to_location_id(name)')
          .or(`tracking_number.ilike.%${safeQuery}%,notes.ilike.%${safeQuery}%`)
          .order('created_at', { ascending: false })
          .limit(8);

        return fallbackData || [];
      } catch {
        return [];
      }
    })();

    const [prodsRes, serialsRes, txnsData] = await Promise.all([
      productsPromise,
      serialsPromise,
      txnsPromise,
    ]);

    // 4. For any matched SOLD serials (at most 6), batch-resolve their linked sale record
    const rawSerials: any[] = serialsRes.data || [];
    const soldSerials = rawSerials
      .filter((u) => u.status === 'SOLD' && u.serial_number)
      .map((u) => String(u.serial_number));

    const linkedSalesMap = new Map<string, LinkedSaleInfo>();

    if (soldSerials.length > 0) {
      const hqItemsRes = await supabase
        .from('transaction_items')
        .select(
          'serial_number, transaction_id, transactions(id, type, route, verified, tracking_number, customer_name, sold_at, created_at)'
        )
        .in('serial_number', soldSerials);

      // Group HQ outbound transactions per serial, preferring latest verified B2B/B2C sale
      const hqCandidates = new Map<string, any[]>();
      for (const row of hqItemsRes.data || []) {
        const txn = Array.isArray(row.transactions) ? row.transactions[0] : row.transactions;
        if (!txn || txn.type !== 'OUTBOUND') continue;
        const key = String(row.serial_number);
        const list = hqCandidates.get(key) || [];
        list.push(txn);
        hqCandidates.set(key, list);
      }

      for (const [sn, txns] of hqCandidates.entries()) {
        txns.sort((a, b) => {
          const scoreA = (a.verified && (a.route === 'B2B' || a.route === 'B2C') ? 2 : a.verified ? 1 : 0);
          const scoreB = (b.verified && (b.route === 'B2B' || b.route === 'B2C') ? 2 : b.verified ? 1 : 0);
          if (scoreB !== scoreA) return scoreB - scoreA;
          return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
        });
        const best = txns[0];
        if (best) {
          linkedSalesMap.set(sn, {
            kind: 'HQ',
            transactionId: best.id,
            customerName: best.customer_name || null,
            trackingNumber: best.tracking_number || null,
            route: best.route || null,
            verified: Boolean(best.verified),
          });
        }
      }
    }

    // Map Products
    const products: GlobalSearchResultItem[] = (prodsRes.data || []).map((p: any) => ({
      id: p.sku,
      category: 'product',
      title: p.model_name,
      subtitle: `SKU: ${p.sku}`,
      href: `/inventory/${encodeURIComponent(p.sku)}`,
      badge:
        p.category_badge === 'POWER_STATION'
          ? 'Power Station'
          : p.category_badge === 'SHS'
            ? 'SHS'
            : p.category_badge === 'ACCESSORIES'
              ? 'Accessory'
              : 'SKU',
      badgeColor: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    }));

    // Map Serials
    const serials: GlobalSearchResultItem[] = rawSerials.map((u: any) => {
      const model = u.products?.model_name || u.sku;
      const loc = u.locations?.name || 'Inventory';
      const sn = String(u.serial_number);
      const linked = u.status === 'SOLD' ? linkedSalesMap.get(sn) : undefined;

      let subtitle = `${model} · Location: ${loc}`;
      let secondaryAction: GlobalSearchResultItem['secondaryAction'];

      if (linked?.kind === 'HQ') {
        const isDirectSale = linked.verified && (linked.route === 'B2B' || linked.route === 'B2C');
        const customerLabel = linked.customerName || 'Customer';
        subtitle = `${model} · Sold to ${customerLabel}${linked.trackingNumber ? ` · ${linked.trackingNumber}` : ''}`;
        secondaryAction = isDirectSale
          ? {
              label: 'View Sale',
              href: `/sales?sn=${encodeURIComponent(sn)}&saleId=${encodeURIComponent(linked.transactionId)}`,
              title: `Open sale record for ${customerLabel}`,
            }
          : {
              label: 'View Outbound',
              href: '/outbound',
              title: `Open outbound record ${linked.trackingNumber || ''}`,
            };
      } else if (linked?.kind === 'SHS') {
        const customerLabel = linked.customerName || linked.orderNo;
        subtitle = `${model} · SHS Sale${linked.branch ? ` (${linked.branch})` : ''} · ${customerLabel}`;
        const params = new URLSearchParams({ view: 'sales' });
        if (linked.branch) params.set('branch', linked.branch);
        if (linked.orderDate) params.set('anchor', linked.orderDate);
        secondaryAction = {
          label: 'View Sale',
          href: `/shs/analytics?${params.toString()}`,
          title: `Open SHS sale ${linked.orderNo}`,
        };
      } else if (u.status === 'SOLD') {
        secondaryAction = {
          label: 'View Sale',
          href: `/sales?sn=${encodeURIComponent(sn)}`,
          title: `Search sales for ${sn}`,
        };
      }

      return {
        id: sn,
        category: 'serial',
        title: sn,
        subtitle,
        href: `/inventory/${encodeURIComponent(u.sku)}?sn=${encodeURIComponent(sn)}`,
        badge: u.status ? u.status.replace(/_/g, ' ') : 'UNIT',
        badgeColor:
          u.status === 'IN_WAREHOUSE'
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : u.status === 'SOLD'
              ? 'bg-teal-50 text-teal-800 border-teal-200'
              : u.status === 'RESERVED' || u.status === 'IN_TRANSIT'
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : 'bg-amber-50 text-amber-800 border-amber-200',
        secondaryAction,
      };
    });

    // Map Orders / Transactions
    const orders: GlobalSearchResultItem[] = (txnsData || []).map((t: any) => {
      const isOutbound = t.type === 'OUTBOUND';
      const tracking = t.tracking_number || t.id.slice(0, 8);
      const isSale = isOutbound && (t.route === 'B2B' || t.route === 'B2C') && t.verified !== false;

      let dest = '';
      if (t.customer_name) {
        dest = `Customer: ${t.customer_name}`;
      } else if (t.locations?.name) {
        dest = `Dest: ${t.locations.name}`;
      } else {
        dest = isSale ? 'Direct Customer' : 'Internal Transfer';
      }

      const saleHref = t.tracking_number
        ? `/sales?sn=${encodeURIComponent(t.tracking_number)}&saleId=${encodeURIComponent(t.id)}`
        : `/sales?saleId=${encodeURIComponent(t.id)}`;

      return {
        id: t.id,
        category: isSale ? 'sale' : 'order',
        title: tracking,
        subtitle: `${t.type} ${t.route ? `(${t.route})` : ''} · ${dest}`,
        href: t.type === 'INBOUND' ? `/inbound/${t.id}` : isSale ? saleHref : '/outbound',
        badge: t.type === 'INBOUND' ? 'INBOUND' : isSale ? 'SALE' : 'DISPATCH',
        badgeColor:
          t.type === 'INBOUND'
            ? 'bg-sky-50 text-sky-700 border-sky-200'
            : isSale
              ? 'bg-violet-50 text-violet-700 border-violet-200'
              : 'bg-indigo-50 text-indigo-700 border-indigo-200',
      };
    });

    const totalCount = products.length + serials.length + orders.length;

    return {
      products,
      serials,
      orders,
      totalCount,
    };
  } catch (err: any) {
    console.error('Global search error:', err);
    return emptyResponse;
  }
}
