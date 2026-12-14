'use client';

// ============================================================
// PSMI System — Dashboard Client Shell
// ============================================================
// Responsive sidebar (desktop) + hamburger menu (mobile).
// Top header with global search, notifications, and user avatar.
// Receives initialProfile from the Server Layout to avoid a
// client-side getSession() Server Action waterfall on mount.
// ============================================================

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard,
  PackageOpen,
  Truck,
  Boxes,
  Settings,
  Menu,
  X,
  LogOut,
  ChevronDown,
  Zap,
  ArrowLeftRight,
  TrendingUp,
  RotateCcw,
} from 'lucide-react';
import { signOut } from '@/actions/auth';
import { invalidateReadCache } from '@/lib/utils/client-read-cache';
import type { Profile } from '@/lib/types/database';
import GlobalSearchBar from './global-search-bar';
import { UserProvider, useUser } from './user-context';
import { OutboundProgressProvider } from './outbound-progress-context';
import { NotificationBellPopover } from './notification-popover';
import { UserProfileDropdown } from './user-profile-dropdown';

// ── Navigation Items ──────────────────────────────────────────
interface NavSubItem {
  label: string;
  href: string;
}

interface NavItem {
  label: string;
  href: string;
  icon: any;
  children?: NavSubItem[];
}

const navItems: NavItem[] = [
  { label: 'Dashboard', href: '/', icon: LayoutDashboard },
  { label: 'Inbound', href: '/inbound', icon: PackageOpen },
  { label: 'Outbound', href: '/outbound', icon: Truck },
  {
    label: 'SHS',
    href: '/shs',
    icon: Zap,
    children: [
      { label: 'Branch Stock Records', href: '/shs/records' },
      { label: 'Branch Outbounds & Records', href: '/shs/outbounds' },
      { label: 'Stock Audit', href: '/shs/audit' },
      { label: 'Analytics', href: '/shs/analytics' },
      { label: 'Ledgers', href: '/shs/ledgers' },
      { label: 'CRM Sync Records', href: '/shs/crm-records' },
      { label: 'Ground Zero Baseline', href: '/shs/ground-zero' },
      { label: 'Branch Scan', href: '/scan' },
      { label: 'Scan History', href: '/scan/history' },
      { label: 'Staff Wallets', href: '/shs/wallets' },
      { label: 'Repossessed Stock', href: '/shs/repossessed' },
    ],
  },
  { label: 'Sales', href: '/sales', icon: TrendingUp },
  { label: 'Aftersales', href: '/aftersales', icon: RotateCcw },
  { label: 'Inventory', href: '/inventory', icon: Boxes },
  { label: 'SKU Swap', href: '/sku-swap', icon: ArrowLeftRight },
  { label: 'Settings', href: '/settings', icon: Settings },
];

function AppLogo({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <Link href="/" prefetch={false} className="flex items-center gap-3 group">
      <div className="flex items-center justify-center w-9 h-9 bg-slate-900 rounded-xl shadow-md group-hover:shadow-lg transition-shadow">
        <Zap className="w-5 h-5 text-white" />
      </div>

      {!collapsed && (
        <div className="flex flex-col">
          <span className="text-base font-bold text-slate-900 leading-tight tracking-tight">
            PSMI
          </span>
          <span className="text-[10px] font-medium text-slate-400 leading-tight">
            Inventory System
          </span>
        </div>
      )}
    </Link>
  );
}

function DashboardShellInner({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [shsDropdownOpen, setShsDropdownOpen] = useState(
    () => pathname.startsWith('/shs') || pathname.startsWith('/scan')
  );
  const { profile, role, isAdmin, isViewer, isScr } = useUser();

  const profileName = profile?.full_name || '';
  const profileRole = role || '';

  useEffect(() => {
    setSidebarOpen(false);
    if (pathname.startsWith('/shs') || pathname.startsWith('/scan')) {
      setShsDropdownOpen(true);
    }
  }, [pathname]);

  function isActive(href: string) {
    if (href === '/') return pathname === '/';
    return pathname.startsWith(href);
  }

  function isShsSubActive(subHref: string) {
    if (subHref === '/scan') return pathname === '/scan';
    if (pathname === subHref || pathname.startsWith(`${subHref}/`)) return true;
    if (
      subHref === '/shs/records' &&
      pathname.startsWith('/shs/') &&
      !pathname.startsWith('/shs/outbounds') &&
      !pathname.startsWith('/shs/audit') &&
      !pathname.startsWith('/shs/analytics') &&
      !pathname.startsWith('/shs/ledgers') &&
      !pathname.startsWith('/shs/crm-records') &&
      !pathname.startsWith('/shs/ground-zero') &&
      !pathname.startsWith('/shs/repossessed') &&
      !pathname.startsWith('/shs/wallets')
    ) {
      return true;
    }
    return false;
  }

  const ADMIN_ONLY_SHS_HREFS = new Set([
    '/shs/ledgers',
    '/shs/crm-records',
    '/shs/ground-zero',
    '/scan',
    '/shs/repossessed',
  ]);

  const visibleNavItems = navItems
    .filter((item) => {
      if (isScr) {
        return item.href === '/shs';
      }
      if (isViewer) {
        return item.href !== '/settings' && item.href !== '/sku-swap';
      }
      return true;
    })
    .map((item) => {
      if (isScr && item.href === '/shs') {
        return {
          ...item,
          children: [
            { label: 'Branch Stock Records', href: '/shs/records' },
            { label: 'Verify Mode', href: '/shs/ground-zero' },
            { label: 'Branch Scan', href: '/scan' },
            { label: 'Scan History', href: '/scan/history' },
            { label: 'Staff Wallets', href: '/shs/wallets' },
          ],
        };
      }
      if (!isAdmin && item.href === '/shs' && item.children) {
        return {
          ...item,
          children: item.children.filter((sub) => !ADMIN_ONLY_SHS_HREFS.has(sub.href)),
        };
      }
      return item;
    });

  return (
    <div className="relative flex h-dvh w-full bg-slate-50 overflow-hidden">
      {/* ── Mobile Overlay ──────────────────────────────────── */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm lg:hidden animate-fade-in"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* ── Sidebar ─────────────────────────────────────────── */}
      <aside
        className={`
          fixed inset-y-0 left-0 z-50 w-[260px] h-full shrink-0 bg-white border-r border-slate-200/80
          flex flex-col transition-transform duration-300 ease-in-out
          lg:translate-x-0 lg:static lg:z-auto
          ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}
        `}
      >
        {/* Brand */}
        <div className="flex items-center justify-between h-16 px-5 border-b border-slate-100">
          <AppLogo />
          <button
            onClick={() => setSidebarOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 lg:hidden transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation */}
        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto scrollbar-thin">
          {visibleNavItems.map((item) => {
            const active = isActive(item.href);

            if (item.children && item.children.length > 0) {
              return (
                <div key={item.href} className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setShsDropdownOpen((prev) => !prev)}
                    aria-expanded={shsDropdownOpen}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-sm font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-50 transition-all duration-200 cursor-pointer"
                  >
                    <span className="flex items-center gap-3">
                      <item.icon
                        className="w-5 h-5 flex-shrink-0 text-slate-400"
                        strokeWidth={1.5}
                      />
                      {item.label}
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${
                        shsDropdownOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  <div
                    aria-hidden={!shsDropdownOpen}
                    className={`grid transition-all duration-300 ease-in-out ${
                      shsDropdownOpen
                        ? 'grid-rows-[1fr] opacity-100 mt-1'
                        : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'
                    }`}
                  >
                    <div className="overflow-hidden">
                      <div className="ml-5 pl-3.5 pr-1 py-1 space-y-1 border-l border-slate-200">
                        {item.children.map((sub) => {
                          const subActive = isShsSubActive(sub.href);
                          return (
                            <Link
                              key={sub.href}
                              href={sub.href}
                              prefetch={false}
                              tabIndex={shsDropdownOpen ? 0 : -1}
                              className={`
                                block px-3 py-2 rounded-xl text-xs font-medium transition-all duration-200
                                ${
                                  subActive
                                    ? 'bg-indigo-50 text-indigo-700 font-semibold shadow-sm shadow-indigo-100'
                                    : 'text-slate-600 opacity-50 hover:opacity-100 hover:text-slate-900 hover:bg-slate-50'
                                }
                              `}
                            >
                              {sub.label}
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={false}
                className={`
                  flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium
                  transition-all duration-200
                  ${
                    active
                      ? 'bg-indigo-50 text-indigo-700 shadow-sm shadow-indigo-100'
                      : 'text-slate-500 hover:text-slate-800 hover:bg-slate-50'
                  }
                `}
              >
                <item.icon
                  className={`w-5 h-5 flex-shrink-0 ${
                    active ? 'text-indigo-600' : 'text-slate-400'
                  }`}
                  strokeWidth={active ? 2 : 1.5}
                />
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* User footer */}
        <div className="p-3 border-t border-slate-100">
          <div className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-slate-50 transition-colors">
            <div className="flex items-center justify-center w-9 h-9 rounded-full bg-slate-900 text-white text-sm font-semibold flex-shrink-0">
              {profileName ? profileName.charAt(0).toUpperCase() : 'U'}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-slate-800 truncate">
                {profileName || 'Loading...'}
              </p>
              <p className="text-xs text-slate-400 truncate">
                {isViewer
                  ? 'Viewer'
                  : profileRole
                  ? profileRole.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())
                  : ''}
              </p>
            </div>
            <form action={signOut} onSubmit={() => invalidateReadCache()}>
              <button
                type="submit"
                className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors"
                title="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </form>
          </div>
        </div>
      </aside>

      {/* ── Main Content Area ───────────────────────────────── */}
      <div className="relative flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Top Header */}
        <header className="sticky top-0 z-30 h-16 shrink-0 bg-white/80 backdrop-blur-md border-b border-slate-200/80 flex items-center justify-between px-4 lg:px-6">
          {/* Left: Hamburger + Search */}
          <div className="flex items-center gap-3 flex-1 max-w-lg">
            <button
              onClick={() => setSidebarOpen(true)}
              className="p-2 rounded-xl text-slate-500 hover:text-slate-700 hover:bg-slate-100 lg:hidden transition-colors flex-shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>

            <div className="flex-1">
              <GlobalSearchBar />
            </div>
          </div>

          {/* Right: Notifications + User Dropdown */}
          <div className="flex items-center gap-3">
            <NotificationBellPopover />

            <div className="hidden sm:block pl-2 border-l border-slate-200">
              <UserProfileDropdown />
            </div>
          </div>
        </header>

        {/* Page Content */}
        <main className="relative flex-1 overflow-y-auto overflow-x-hidden p-4 lg:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}

export function DashboardClientShell({
  initialProfile,
  children,
}: {
  initialProfile: Profile | null;
  children: React.ReactNode;
}) {
  return (
    <UserProvider initialProfile={initialProfile}>
      <OutboundProgressProvider>
        <DashboardShellInner>{children}</DashboardShellInner>
      </OutboundProgressProvider>
    </UserProvider>
  );
}
