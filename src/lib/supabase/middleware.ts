// ============================================================
// PSMI System — Supabase Middleware Helper
// ============================================================
// Refreshes the auth session on every request.
// Called from the Next.js root middleware.
// ============================================================

import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // IMPORTANT: Avoid writing any logic between createServerClient and
  // supabase.auth.getUser(). A simple mistake could make it very hard
  // to debug issues with users being randomly logged out.

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isAuthenticated = !!user;

  // Allow cron/bearer-authenticated SHS API endpoints to handle their own CRON_SECRET auth
  const isCronApiRoute =
    request.nextUrl.pathname.startsWith('/api/shs/auto-sync') ||
    request.nextUrl.pathname.startsWith('/api/shs/token');

  if (isCronApiRoute) {
    return supabaseResponse;
  }

  // If no user and not on an auth page, redirect to login
  const isAuthPage =
    request.nextUrl.pathname.startsWith('/login') ||
    request.nextUrl.pathname.startsWith('/register') ||
    request.nextUrl.pathname.startsWith('/reset-password') ||
    request.nextUrl.pathname.startsWith('/set-password');

  if (!isAuthenticated && !isAuthPage) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  // If user is on an auth page but already authenticated, redirect appropriately
  if (
    isAuthenticated &&
    (request.nextUrl.pathname.startsWith('/login') ||
      request.nextUrl.pathname.startsWith('/register'))
  ) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();

    const url = request.nextUrl.clone();
    url.pathname = profile?.role === 'SCR' ? '/shs/records' : '/';
    return NextResponse.redirect(url);
  }

  // Enforce route-level RBAC for SCR, Viewer, and other non-Admin roles
  // Optimization: Skip redundant `profiles` DB query on:
  //   1. Non-GET requests (Server Action POSTs enforce requireAccess() / getScrAssignedBranch() themselves)
  //   2. Routes universally allowed for all authenticated roles (ADMIN, SCR, VIEWER, etc.)
  if (isAuthenticated && !isAuthPage && request.method === 'GET') {
    const pathname = request.nextUrl.pathname;
    const isUniversallyAllowedRoute =
      pathname === '/shs/records' ||
      pathname.startsWith('/shs/wallets') ||
      pathname.startsWith('/scan/history');

    if (!isUniversallyAllowedRoute) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('role, location_id, locations(name)')
        .eq('id', user.id)
        .maybeSingle();

      const userRole = String(profile?.role || '').toUpperCase();

      if (userRole === 'SCR') {
        const assignedLocName = String(
          (profile?.locations as unknown as { name?: string } | null)?.name || ''
        )
          .trim()
          .toLowerCase();

        let isOwnBranchRoute = false;
        if (pathname.startsWith('/shs/') && assignedLocName) {
          const seg = decodeURIComponent(pathname.slice('/shs/'.length).split('/')[0] || '')
            .trim()
            .toLowerCase();
          if (seg && seg === assignedLocName) {
            isOwnBranchRoute = true;
          }
        }

        const isAllowedForScr =
          pathname.startsWith('/shs/ground-zero') ||
          pathname === '/scan' ||
          isOwnBranchRoute;

        if (!isAllowedForScr) {
          const url = request.nextUrl.clone();
          url.pathname = '/shs/records';
          return NextResponse.redirect(url);
        }
      } else if (userRole !== 'ADMIN') {
        // Admin-only SHS tools + Branch Scan (/scan) are blocked for Viewer and other non-Admin roles
        const isAdminOnlyShsRoute =
          pathname.startsWith('/shs/ledgers') ||
          pathname.startsWith('/shs/crm-records') ||
          pathname.startsWith('/shs/ground-zero') ||
          pathname.startsWith('/shs/repossessed') ||
          pathname === '/scan';

        const isViewerBlockedRoute =
          userRole === 'VIEWER' &&
          (pathname.startsWith('/settings') || pathname.startsWith('/sku-swap'));

        if (isAdminOnlyShsRoute || isViewerBlockedRoute) {
          const url = request.nextUrl.clone();
          url.pathname = '/shs/records';
          return NextResponse.redirect(url);
        }
      }
    }
  }

  return supabaseResponse;
}
