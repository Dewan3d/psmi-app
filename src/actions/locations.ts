'use server';

// ============================================================
// PSMI System — Location Server Actions
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { Location } from '@/lib/types/database';

export async function createLocation(data: {
  name: string;
  type: 'WAREHOUSE' | 'BRANCH';
  address?: string;
}): Promise<{ data: Location | null; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'createLocation',
    resourceTable: 'locations',
    resourceId: data.name,
  });
  if (!auth.ok) return { data: null, error: auth.error };

  const supabase = await createClient();

  const { data: location, error } = await supabase
    .from('locations')
    .insert({
      name: data.name.trim(),
      type: data.type,
      address: data.address?.trim() || null,
    })
    .select()
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return { data: location, error: null };
}

export async function updateLocation(
  id: string,
  data: {
    name?: string;
    type?: 'WAREHOUSE' | 'BRANCH';
    address?: string;
  }
): Promise<{ data: Location | null; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'updateLocation',
    resourceTable: 'locations',
    resourceId: id,
    logSuccess: true,
  });
  if (!auth.ok) return { data: null, error: auth.error };

  const supabase = await createClient();

  const { data: location, error } = await supabase
    .from('locations')
    .update({
      name: data.name?.trim(),
      type: data.type,
      address: data.address?.trim(),
    })
    .eq('id', id)
    .select()
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return { data: location, error: null };
}

export async function listLocations(): Promise<{
  data: Location[];
  error: string | null;
}> {
  try {
    const auth = await requireAccess({
      roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
      actionName: 'listLocations',
      resourceTable: 'locations',
    });
    if (!auth.ok) return { data: [], error: auth.error };

    const supabase = await createClient();

    const { data, error } = await supabase
      .from('locations')
      .select('*')
      .order('type', { ascending: true })
      .order('name', { ascending: true });

    if (!error && data && data.length > 0) {
      return { data, error: null };
    }

    // Fallback to admin client if user session or RLS blocks reading
    const admin = createAdminClient();
    const { data: adminData, error: adminError } = await admin
      .from('locations')
      .select('*')
      .order('type', { ascending: true })
      .order('name', { ascending: true });

    if (adminError) {
      return { data: [], error: adminError.message };
    }

    return { data: adminData || [], error: null };
  } catch (err: any) {
    return { data: [], error: err.message };
  }
}

export async function getLocation(
  id: string
): Promise<{ data: Location | null; error: string | null }> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from('locations')
    .select('*')
    .eq('id', id)
    .single();

  if (error) {
    return { data: null, error: error.message };
  }

  return { data, error: null };
}
