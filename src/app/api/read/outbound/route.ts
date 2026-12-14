import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireAccess } from '@/lib/auth/require-access';

export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'listOutboundOverview',
    resourceTable: 'transactions',
  });
  if (!auth.ok) {
    return NextResponse.json(
      { data: [], error: auth.error },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  let supabase: any;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = await createClient();
  }

  // Fast path: lightweight SQL overview view (~35 KB)
  const { data: viewData, error: viewError } = await supabase
    .from('outbound_shipments_overview')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(1000);

  if (!viewError && Array.isArray(viewData)) {
    const mapped = viewData.map((t: any) => ({
      id: t.id,
      tracking_number: t.tracking_number,
      route: t.route || 'UNKNOWN',
      created_at: t.created_at,
      verified: Boolean(t.verified),
      notes: t.notes,
      customer_name: t.customer_name || null,
      sales_manager: t.sales_manager || null,
      from_name: t.from_name || 'Warehouse',
      to_name:
        t.to_name ||
        t.customer_name ||
        (t.is_donation ? 'Donation Recipient' : 'Customer / B2B'),
      user_name: t.user_name || 'System',
      item_count: Number(t.item_count) || 0,
      total_units_ordered: t.total_units_ordered ?? null,
      sku: t.sku || '',
      model_name: t.model_name || '',
      has_power_station: Boolean(t.has_power_station),
      has_shs: Boolean(t.has_shs),
      has_accessories: Boolean(t.has_accessories),
      categories_present: Array.isArray(t.categories_present)
        ? t.categories_present
        : [],
      is_donation: Boolean(t.is_donation),
      donation_program: t.donation_program || null,
    }));

    return NextResponse.json(
      { data: mapped, error: null },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // Graceful fallback if outbound_shipments_overview has not been migrated yet
  const { data, error } = await supabase
    .from('transactions')
    .select(`
      id,
      tracking_number,
      route,
      created_at,
      verified,
      notes,
      customer_name,
      sales_manager,
      is_donation,
      donation_program,
      total_units_ordered,
      from_loc:locations!from_location_id(name),
      to_loc:locations!to_location_id(name),
      profiles(full_name),
      transaction_items(
        serial_number,
        inventory_units(
          sku,
          products(model_name, category_badge)
        )
      )
    `)
    .eq('type', 'OUTBOUND')
    .order('created_at', { ascending: false })
    .limit(1000);

  if (error) {
    return NextResponse.json(
      { data: [], error: error.message },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const mapped = (data || []).map((t: any) => {
    const items = t.transaction_items || [];
    const firstItem = items[0];
    const categories: string[] = items.map(
      (ti: any) => ti.inventory_units?.products?.category_badge || 'OTHER'
    );
    return {
      id: t.id,
      tracking_number: t.tracking_number,
      route: t.route || 'UNKNOWN',
      created_at: t.created_at,
      verified: t.verified,
      notes: t.notes,
      customer_name: t.customer_name || null,
      sales_manager: t.sales_manager || null,
      from_name: t.from_loc?.name || 'Warehouse',
      to_name:
        t.to_loc?.name ||
        t.customer_name ||
        (t.is_donation ? 'Donation Recipient' : 'Customer / B2B'),
      user_name: t.profiles?.full_name || 'System',
      item_count: items.length,
      total_units_ordered: t.total_units_ordered ?? null,
      sku: firstItem?.inventory_units?.sku || '',
      model_name: firstItem?.inventory_units?.products?.model_name || '',
      has_power_station: categories.some((c) => c === 'POWER_STATION'),
      has_shs: categories.some((c) => c === 'SHS'),
      has_accessories: categories.some((c) => c === 'ACCESSORIES'),
      categories_present: Array.from(new Set(categories)),
      is_donation: Boolean(t.is_donation),
      donation_program: t.donation_program || null,
    };
  });

  return NextResponse.json(
    { data: mapped, error: null },
    { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
  );
}
