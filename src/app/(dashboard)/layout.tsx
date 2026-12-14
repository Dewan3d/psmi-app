// ============================================================
// PSMI System — Dashboard Server Layout
// ============================================================
// Hydrates the authenticated user's profile once on the server
// (reusing request-scoped auth cache) so client pages never
// need to queue a getSession() Server Action on mount.
// ============================================================

import { getInitialServerProfile } from '@/lib/auth/require-access';
import { DashboardClientShell } from './components/dashboard-shell';

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const initialProfile = await getInitialServerProfile();

  return (
    <DashboardClientShell initialProfile={initialProfile}>
      {children}
    </DashboardClientShell>
  );
}
