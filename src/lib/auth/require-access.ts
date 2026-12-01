// ============================================================
// PSMI System — Phase 2: Central Server-Side Permission Guard
// ============================================================
// Because SHS and operational server actions use the Supabase
// service-role admin client (which bypasses RLS), EVERY protected
// server action MUST call requireAccess() before reading or
// mutating data. All denied attempts (and optional allowed stock
// mutations) are recorded to public.audit_log.
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import type { UserRole } from '@/lib/types/database';

export interface AccessContext {
  userId: string;
  email: string;
  fullName: string;
  role: UserRole;
  locationId: string | null;
}

export type RequireAccessResult =
  | { ok: true; user: AccessContext }
  | { ok: false; error: string };

export async function logAuditEvent(params: {
  tableName: string;
  recordId: string;
  action: 'INSERT' | 'UPDATE' | 'DELETE' | 'ACCESS_GRANTED' | 'ACCESS_DENIED';
  userId: string | null;
  oldData?: Record<string, unknown> | null;
  newData?: Record<string, unknown> | null;
}): Promise<void> {
  try {
    const admin = createAdminClient();
    await admin.from('audit_log').insert({
      table_name: params.tableName,
      record_id: params.recordId,
      action: params.action,
      old_data: params.oldData ?? null,
      new_data: params.newData ?? null,
      user_id: params.userId,
    });
  } catch (err) {
    // Never break the caller if audit_log insert encounters a transient issue
    console.warn('audit_log write failed:', err);
  }
}

/**
 * Enforces role-based and branch-scoped access control server-side.
 *
 * - Always verifies an active Supabase Auth session.
 * - Verifies the user's profile exists, is approved, and matches one of `roles`.
 * - For `SCR` (and `BRANCH_STAFF`) users, if `locationId` is provided, strictly
 *   enforces that `profile.location_id === locationId`.
 * - Logs all rejected attempts (and optionally allowed mutations) to `audit_log`.
 */
export async function requireAccess(opts: {
  roles: UserRole[];
  locationId?: string | null;
  actionName?: string;
  resourceTable?: string;
  resourceId?: string;
  logSuccess?: boolean;
}): Promise<RequireAccessResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const tableName = opts.resourceTable || 'access_guard';
  const recordId = opts.resourceId || opts.actionName || 'unknown_action';

  if (!user) {
    await logAuditEvent({
      tableName,
      recordId,
      action: 'ACCESS_DENIED',
      userId: null,
      newData: {
        reason: 'UNAUTHENTICATED',
        actionName: opts.actionName,
        requiredRoles: opts.roles,
      },
    });
    return { ok: false, error: 'Unauthorized: please sign in.' };
  }

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('id, full_name, role, location_id, is_approved')
    .eq('id', user.id)
    .maybeSingle();

  if (!profile) {
    await logAuditEvent({
      tableName,
      recordId,
      action: 'ACCESS_DENIED',
      userId: user.id,
      newData: { reason: 'NO_PROFILE', actionName: opts.actionName },
    });
    return { ok: false, error: 'Forbidden: user profile not found.' };
  }

  if (profile.is_approved === false) {
    await logAuditEvent({
      tableName,
      recordId,
      action: 'ACCESS_DENIED',
      userId: user.id,
      newData: { reason: 'NOT_APPROVED', role: profile.role, actionName: opts.actionName },
    });
    return { ok: false, error: 'Forbidden: your account is pending Admin approval.' };
  }

  const userRole = profile.role as UserRole;
  if (!opts.roles.includes(userRole)) {
    await logAuditEvent({
      tableName,
      recordId,
      action: 'ACCESS_DENIED',
      userId: user.id,
      newData: {
        reason: 'ROLE_NOT_ALLOWED',
        userRole,
        requiredRoles: opts.roles,
        actionName: opts.actionName,
      },
    });
    return {
      ok: false,
      error: `Forbidden: requires ${opts.roles.join(' or ')} role (your role is ${userRole}).`,
    };
  }

  // Branch-level scoping for SCR & BRANCH_STAFF users
  if (
    (userRole === 'SCR' || userRole === 'BRANCH_STAFF') &&
    opts.locationId !== undefined &&
    opts.locationId !== null
  ) {
    if (!profile.location_id) {
      await logAuditEvent({
        tableName,
        recordId,
        action: 'ACCESS_DENIED',
        userId: user.id,
        newData: {
          reason: 'NO_ASSIGNED_BRANCH',
          userRole,
          requestedLocationId: opts.locationId,
          actionName: opts.actionName,
        },
      });
      return {
        ok: false,
        error: 'Forbidden: your account is not assigned to a branch. Contact an Admin.',
      };
    }

    if (profile.location_id !== opts.locationId) {
      await logAuditEvent({
        tableName,
        recordId,
        action: 'ACCESS_DENIED',
        userId: user.id,
        newData: {
          reason: 'CROSS_BRANCH_DENIED',
          userRole,
          assignedLocationId: profile.location_id,
          requestedLocationId: opts.locationId,
          actionName: opts.actionName,
        },
      });
      return {
        ok: false,
        error: 'Forbidden: you can only access or modify stock for your assigned branch.',
      };
    }
  }

  const ctx: AccessContext = {
    userId: user.id,
    email: user.email || user.id,
    fullName: profile.full_name || user.email || 'User',
    role: userRole,
    locationId: profile.location_id || null,
  };

  if (opts.logSuccess) {
    await logAuditEvent({
      tableName,
      recordId,
      action: 'ACCESS_GRANTED',
      userId: user.id,
      newData: {
        userRole,
        locationId: opts.locationId ?? profile.location_id ?? null,
        actionName: opts.actionName,
      },
    });
  }

  return { ok: true, user: ctx };
}

/**
 * If the currently signed-in user has role === 'SCR', returns their assigned
 * locationId and locationName (from `locations`). Returns null for non-SCR users.
 */
export async function getScrAssignedBranch(): Promise<{
  userId: string;
  locationId: string | null;
  locationName: string | null;
} | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const admin = createAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('role, location_id')
    .eq('id', user.id)
    .maybeSingle();

  if (!profile || profile.role !== 'SCR') return null;

  let locationName: string | null = null;
  if (profile.location_id) {
    const { data: loc } = await admin
      .from('locations')
      .select('name')
      .eq('id', profile.location_id)
      .maybeSingle();
    locationName = loc?.name || null;
  }

  return {
    userId: user.id,
    locationId: profile.location_id || null,
    locationName,
  };
}
