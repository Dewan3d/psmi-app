'use server';

// ============================================================
// PSMI System — Auth Server Actions
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { redirect } from 'next/navigation';

export async function signIn(formData: FormData): Promise<{ success?: boolean; error?: string }> {
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error || !data?.user) {
    return { error: 'Invalid email or password. Please try again.' };
  }

  // Authoritative gatekeeper check against public.profiles.is_approved (not client-editable user_metadata)
  const user = data.user;
  let profileIsApproved: boolean | null = null;
  try {
    const admin = createAdminClient();
    const { data: profile } = await admin
      .from('profiles')
      .select('is_approved')
      .eq('id', user.id)
      .maybeSingle();
    profileIsApproved = profile?.is_approved ?? null;
  } catch {
    const { data: profile } = await supabase
      .from('profiles')
      .select('is_approved')
      .eq('id', user.id)
      .maybeSingle();
    profileIsApproved = profile?.is_approved ?? null;
  }

  const isExplicitlyPending =
    profileIsApproved === false ||
    (profileIsApproved === null &&
      (user.app_metadata?.is_approved === false || user.user_metadata?.is_approved === false));

  if (isExplicitlyPending) {
    await supabase.auth.signOut();
    return {
      error:
        'Your account is pending administrator approval. Please wait for an admin to assign your role.',
    };
  }

  return { success: true };
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect('/login');
}

export async function getSession() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return null;
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();

  return { user, profile };
}

// ── Reset password: sends a reset email ───────────────────────
export async function resetPassword(email: string): Promise<{ error: string | null }> {
  const supabase = await createClient();

  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000'}/reset-password`,
  });

  if (error) {
    return { error: error.message };
  }

  return { error: null };
}

// ── Update password (called from reset-password page) ────────
export async function updatePassword(newPassword: string): Promise<{ error: string | null }> {
  const supabase = await createClient();

  const { error } = await supabase.auth.updateUser({ password: newPassword });

  if (error) {
    return { error: error.message };
  }

  redirect('/');
}
