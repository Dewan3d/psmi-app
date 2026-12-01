// ============================================================
// PSMI System — Next.js Root Proxy
// ============================================================
// Runs on every request to refresh Supabase auth sessions.
// ============================================================

import { type NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/middleware';

export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder assets
     */
    '/((?!_next/static|_next/image|favicon.ico|api/shs/auto-sync|api/shs/token|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
