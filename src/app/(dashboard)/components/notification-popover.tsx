'use client';

// ============================================================
// PSMI System — Notification Popover Component
// ============================================================
// Notification drawer triggered by header bell icon.
// - All / Alerts / Inbound / Sales render strictly newest-first
//   with exact relative & clock timestamps.
// - Persistent Low Stock states live in a dedicated Low Stock
//   tab + compact bottom status bar so they never bury new events.
// ============================================================

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Link from 'next/link';
import {
  Bell,
  AlertTriangle,
  ArrowDownLeft,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Check,
  Clock,
  Loader2,
  X,
  RefreshCw,
  ChevronRight,
} from 'lucide-react';
import {
  type AppNotification,
  type LowStockNotificationItem,
} from '@/actions/notifications';
import { useUser } from './user-context';

type PopoverTab = 'ALL' | 'ALERT' | 'INBOUND' | 'SALE_VERIFIED' | 'LOW_STOCK';

const READ_STORAGE_KEY = 'psmi_read_notifications';
const MAX_STORED_READ_IDS = 250;

function formatNotificationTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';

  const now = new Date();
  const diffMs = now.getTime() - dt.getTime();
  const diffMin = Math.floor(diffMs / 60_000);

  if (diffMs >= 0 && diffMin < 1) return 'Just now';
  if (diffMs >= 0 && diffMin < 60) return `${diffMin}m ago`;

  const timeStr = dt.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const isSameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  if (isSameDay) return `Today, ${timeStr}`;

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    dt.getFullYear() === yesterday.getFullYear() &&
    dt.getMonth() === yesterday.getMonth() &&
    dt.getDate() === yesterday.getDate();
  if (isYesterday) return `Yesterday, ${timeStr}`;

  const dateStr = dt.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
  return `${dateStr}, ${timeStr}`;
}

function formatExactTooltip(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function persistReadIds(ids: Set<string>) {
  try {
    const trimmed = Array.from(ids).slice(-MAX_STORED_READ_IDS);
    localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {}
}

export function NotificationBellPopover() {
  const { isScr } = useUser();
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [lowStock, setLowStock] = useState<LowStockNotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<PopoverTab>('ALL');
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const popoverRef = useRef<HTMLDivElement>(null);
  const lastFetchedAtRef = useRef<number>(0);

  // Load read notifications from localStorage
  useEffect(() => {
    try {
      const stored = localStorage.getItem(READ_STORAGE_KEY);
      if (stored) {
        setReadIds(new Set(JSON.parse(stored)));
      }
    } catch {}
  }, []);

  const fetchNotifs = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch('/api/notifications', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!resp.ok) return;
      const res = await resp.json();
      if (res?.data) {
        setNotifications(res.data);
      }
      if (res?.lowStock) {
        setLowStock(res.lowStock);
      }
      lastFetchedAtRef.current = Date.now();
    } catch {
      // Non-fatal background notification poll
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Defer initial 9-query notification fetch so it never competes with page content at t=0ms
    const initialTimer = setTimeout(() => {
      if (lastFetchedAtRef.current === 0) {
        fetchNotifs();
      }
    }, 1500);
    // Poll every 2 minutes when tab is active
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchNotifs();
    }, 120_000);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [fetchNotifs]);

  const handleToggleOpen = () => {
    setIsOpen((prev) => {
      const next = !prev;
      if (next && Date.now() - lastFetchedAtRef.current > 10_000) {
        fetchNotifs();
      }
      return next;
    });
  };

  // Close on outside click & escape
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setIsOpen(false);
    }

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const markAllAsRead = () => {
    setReadIds((prev) => {
      const next = new Set(prev);
      for (const n of notifications) next.add(n.id);
      persistReadIds(next);
      return next;
    });
  };

  const markSingleAsRead = (id: string) => {
    setReadIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      persistReadIds(next);
      return next;
    });
  };

  const unreadCount = useMemo(
    () => notifications.filter((n) => !readIds.has(n.id)).length,
    [notifications, readIds]
  );

  const unreadAlertsCount = useMemo(
    () => notifications.filter((n) => n.type === 'ALERT' && !readIds.has(n.id)).length,
    [notifications, readIds]
  );

  const outOfStockCount = useMemo(
    () => lowStock.filter((item) => item.count === 0).length,
    [lowStock]
  );

  const filteredNotifs = useMemo(() => {
    if (activeTab === 'LOW_STOCK') return [];
    if (activeTab === 'ALL') return notifications;
    return notifications.filter((n) => n.type === activeTab);
  }, [notifications, activeTab]);

  return (
    <div className="relative" ref={popoverRef}>
      <button
        type="button"
        onClick={handleToggleOpen}
        className="relative p-2 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
        aria-label="Notifications"
        title="Notifications"
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span className="absolute top-1 right-1 flex items-center justify-center min-w-[18px] h-[18px] px-1 bg-red-600 text-white text-[10px] font-bold rounded-full ring-2 ring-white animate-scale-in tabular-nums">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {/* Popover Card */}
      {isOpen && (
        <div className="absolute right-0 mt-2 w-80 sm:w-[400px] bg-white rounded-2xl shadow-2xl border border-slate-200/90 z-50 overflow-hidden animate-scale-in">
          {/* Header */}
          <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">Notifications</h3>
              {unreadCount > 0 && (
                <span className="px-2 py-0.5 text-[11px] font-semibold bg-indigo-50 text-indigo-700 rounded-full border border-indigo-200/60 tabular-nums">
                  {unreadCount} new
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllAsRead}
                  className="text-xs font-semibold text-indigo-700 hover:text-indigo-900 hover:underline cursor-pointer mr-1"
                >
                  Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={fetchNotifs}
                disabled={loading}
                aria-label="Refresh notifications"
                title="Refresh notifications"
                className="p-1 text-slate-500 hover:text-slate-800 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Close notifications"
                className="p-1 text-slate-500 hover:text-slate-800 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Filter Tabs */}
          <div className="flex items-center gap-1 px-3 py-2 border-b border-slate-100 bg-slate-50/40 text-[11px] font-medium overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('ALL')}
              className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'ALL'
                  ? 'bg-slate-900 text-white font-semibold'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('ALERT')}
              className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
                activeTab === 'ALERT'
                  ? 'bg-amber-600 text-white font-semibold'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span>Alerts</span>
              {unreadAlertsCount > 0 && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold tabular-nums ${
                    activeTab === 'ALERT'
                      ? 'bg-amber-800/60 text-white'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {unreadAlertsCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('INBOUND')}
              className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'INBOUND'
                  ? 'bg-blue-600 text-white font-semibold'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {isScr ? 'Incoming' : 'Inbound'}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('SALE_VERIFIED')}
              className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'SALE_VERIFIED'
                  ? 'bg-emerald-600 text-white font-semibold'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {isScr ? 'Approved' : 'Sales'}
            </button>
            {!isScr && (
              <button
                type="button"
                onClick={() => setActiveTab('LOW_STOCK')}
                className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
                  activeTab === 'LOW_STOCK'
                    ? 'bg-red-600 text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <span>Low Stock</span>
                {lowStock.length > 0 && (
                  <span
                    className={`px-1.5 rounded-full text-[10px] font-bold tabular-nums ${
                      activeTab === 'LOW_STOCK'
                        ? 'bg-red-800/60 text-white'
                        : 'bg-red-100 text-red-700'
                    }`}
                  >
                    {lowStock.length}
                  </span>
                )}
              </button>
            )}
          </div>

          {/* Body List */}
          <div className="max-h-[380px] overflow-y-auto divide-y divide-slate-100">
            {loading && notifications.length === 0 && lowStock.length === 0 ? (
              <div className="p-8 text-center text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-600" />
                <p className="text-xs">Loading updates...</p>
              </div>
            ) : activeTab === 'LOW_STOCK' ? (
              lowStock.length === 0 ? (
                <div className="p-8 text-center text-slate-500">
                  <Check className="w-7 h-7 mx-auto mb-2 text-emerald-600" />
                  <p className="text-xs font-medium text-slate-600">
                    All monitored warehouse SKUs are above threshold
                  </p>
                </div>
              ) : (
                lowStock.map((item) => {
                  const isCritical = item.count === 0;
                  return (
                    <Link
                      key={item.sku}
                      href={item.linkUrl}
                      onClick={() => setIsOpen(false)}
                      className="block p-3.5 hover:bg-slate-50 transition-colors"
                    >
                      <div className="flex items-start gap-3">
                        <div
                          className={`p-2 rounded-xl border shrink-0 ${
                            isCritical
                              ? 'bg-red-50 text-red-700 border-red-200/70'
                              : 'bg-amber-50 text-amber-700 border-amber-200/70'
                          }`}
                        >
                          <AlertTriangle className="w-4 h-4" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2 mb-0.5">
                            <p className="text-xs font-bold text-slate-900 truncate">
                              {item.modelName}
                            </p>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 tabular-nums ${
                                isCritical
                                  ? 'bg-red-100 text-red-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {isCritical ? 'Out of Stock' : `${item.count} / ${item.threshold}`}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 tabular-nums">
                            {item.sku} · {item.count} warehouse unit{item.count === 1 ? '' : 's'}{' '}
                            (Threshold: {item.threshold})
                          </p>
                        </div>
                      </div>
                    </Link>
                  );
                })
              )
            ) : filteredNotifs.length === 0 ? (
              <div className="p-8 text-center text-slate-500">
                <Check className="w-7 h-7 mx-auto mb-2 text-slate-400" />
                <p className="text-xs font-medium text-slate-600">
                  No notifications in this category
                </p>
              </div>
            ) : (
              filteredNotifs.map((notif) => {
                const isRead = readIds.has(notif.id);

                let icon = <AlertCircle className="w-4 h-4 text-amber-700" />;
                let iconBg = 'bg-amber-50 text-amber-700 border-amber-200/70';

                if (notif.type === 'INBOUND') {
                  icon = <ArrowDownLeft className="w-4 h-4 text-blue-700" />;
                  iconBg = 'bg-blue-50 text-blue-700 border-blue-200/70';
                } else if (notif.type === 'SALE_VERIFIED') {
                  icon = <CheckCircle2 className="w-4 h-4 text-emerald-700" />;
                  iconBg = 'bg-emerald-50 text-emerald-700 border-emerald-200/70';
                } else if (notif.severity === 'critical') {
                  icon = <AlertTriangle className="w-4 h-4 text-red-700" />;
                  iconBg = 'bg-red-50 text-red-700 border-red-200/70';
                }

                return (
                  <Link
                    key={notif.id}
                    href={notif.linkUrl}
                    onClick={() => {
                      markSingleAsRead(notif.id);
                      setIsOpen(false);
                    }}
                    className={`block p-3.5 hover:bg-slate-50 transition-colors relative group ${
                      isRead ? 'bg-white' : 'bg-indigo-50/30'
                    }`}
                  >
                    {!isRead && (
                      <span
                        aria-label="Unread"
                        className="absolute left-1.5 top-1/2 -translate-y-1/2 w-1.5 h-1.5 bg-indigo-600 rounded-full"
                      />
                    )}

                    <div className="flex items-start gap-3 pl-1">
                      <div className={`p-2 rounded-xl border shrink-0 ${iconBg}`}>
                        {icon}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2 mb-0.5">
                          <p
                            className={`text-xs truncate ${
                              isRead
                                ? 'font-semibold text-slate-700'
                                : 'font-bold text-slate-900'
                            }`}
                          >
                            {notif.title}
                          </p>
                          <span
                            title={formatExactTooltip(notif.timestamp)}
                            className="text-[11px] text-slate-500 shrink-0 inline-flex items-center gap-1 tabular-nums"
                          >
                            <Clock className="w-3 h-3" />
                            {formatNotificationTime(notif.timestamp)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                          {notif.description}
                        </p>
                      </div>
                    </div>
                  </Link>
                );
              })
            )}
          </div>

          {/* Compact Persistent Low Stock Strip (never crowds the top of the real-time feed) */}
          {!isScr && activeTab !== 'LOW_STOCK' && lowStock.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('LOW_STOCK')}
              className="w-full px-4 py-2.5 border-t border-amber-200/70 bg-amber-50 hover:bg-amber-100/70 transition-colors flex items-center justify-between gap-2 text-left cursor-pointer"
            >
              <span className="inline-flex items-center gap-2 text-xs font-semibold text-amber-900 min-w-0">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span className="truncate tabular-nums">
                  {outOfStockCount > 0
                    ? `${outOfStockCount} out of stock · ${lowStock.length} SKUs below threshold`
                    : `${lowStock.length} SKU${lowStock.length === 1 ? '' : 's'} below low-stock threshold`}
                </span>
              </span>
              <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-amber-900 shrink-0">
                View
                <ChevronRight className="w-3.5 h-3.5" />
              </span>
            </button>
          )}

          {/* Footer */}
          <div className="p-2.5 border-t border-slate-100 bg-slate-50/70 text-center">
            <Link
              href={isScr ? '/scan?mode=receive' : '/dashboard/low-stock'}
              onClick={() => setIsOpen(false)}
              className="text-[11px] font-semibold text-slate-600 hover:text-indigo-700 inline-flex items-center gap-1"
            >
              {isScr ? 'Open Branch Receive & Claims' : 'View Full Alerts & Thresholds'}{' '}
              <ExternalLink className="w-3 h-3" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
