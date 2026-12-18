'use client';

// ============================================================
// PSMI System — Global Search Bar Component
// ============================================================
// Instant search across products, serial numbers, inbound/outbound
// receipts, and sales orders. Features debounced querying,
// categorized results, keyboard navigation (Ctrl+K), and inline
// quick jumps (e.g., View Sale beside SOLD serials).
// ============================================================

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search,
  Loader2,
  X,
  Boxes,
  Tag,
  Truck,
  ArrowUpRight,
} from 'lucide-react';
import type { GlobalSearchResponse, GlobalSearchResultItem } from '@/actions/search';

const SEARCH_CACHE_TTL_MS = 30_000;
const SEARCH_CACHE_MAX_ENTRIES = 50;
const searchResultCache = new Map<string, { data: GlobalSearchResponse; ts: number }>();

function getCachedSearch(key: string): GlobalSearchResponse | null {
  const hit = searchResultCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > SEARCH_CACHE_TTL_MS) {
    searchResultCache.delete(key);
    return null;
  }
  return hit.data;
}

function setCachedSearch(key: string, data: GlobalSearchResponse) {
  if (searchResultCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
    const oldestKey = searchResultCache.keys().next().value;
    if (oldestKey) searchResultCache.delete(oldestKey);
  }
  searchResultCache.set(key, { data, ts: Date.now() });
}

export default function GlobalSearchBar() {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GlobalSearchResponse | null>(null);
  const [resultQuery, setResultQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef<number>(0);

  // Flattened items list for keyboard navigation
  const allItems: GlobalSearchResultItem[] = results
    ? [...results.products, ...results.serials, ...results.orders]
    : [];

  // Global hotkey: Ctrl+K or Cmd+K focuses search
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setIsOpen(true);
      }
      if (e.key === 'Escape') {
        setIsOpen(false);
        inputRef.current?.blur();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Close when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Debounced, cancellable GET search (aborts stale requests immediately on new keystrokes)
  useEffect(() => {
    const trimmed = query.trim();

    // Always abort any previous in-flight request the instant the query changes
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    if (trimmed.length < 2) {
      requestIdRef.current += 1;
      setIsLoading(false);
      setResults(null);
      setResultQuery('');
      setSelectedIndex(-1);
      return;
    }

    const cacheKey = trimmed.toLowerCase();
    const cached = getCachedSearch(cacheKey);
    if (cached) {
      requestIdRef.current += 1;
      setResults(cached);
      setResultQuery(trimmed);
      setIsLoading(false);
      setIsOpen(true);
      setSelectedIndex(-1);
      return;
    }

    const reqId = ++requestIdRef.current;
    setIsLoading(true);

    const timer = setTimeout(async () => {
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await fetch(`/api/read/search?q=${encodeURIComponent(trimmed)}`, {
          method: 'GET',
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`Search failed (${res.status})`);
        const data = (await res.json()) as GlobalSearchResponse;

        if (reqId !== requestIdRef.current) return;
        setCachedSearch(cacheKey, data);
        setResults(data);
        setResultQuery(trimmed);
        setIsOpen(true);
        setSelectedIndex(-1);
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        console.error('Global search error:', err);
      } finally {
        if (reqId === requestIdRef.current) {
          setIsLoading(false);
          if (abortRef.current === controller) {
            abortRef.current = null;
          }
        }
      }
    }, 300);

    return () => {
      clearTimeout(timer);
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [query]);

  function navigateTo(href: string) {
    setIsOpen(false);
    setQuery('');
    router.push(href);
  }

  function handleSelect(item: GlobalSearchResultItem) {
    navigateTo(item.href);
  }

  function handleInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (allItems.length > 0) {
        setSelectedIndex((prev) => (prev < allItems.length - 1 ? prev + 1 : 0));
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (allItems.length > 0) {
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : allItems.length - 1));
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedIndex >= 0 && selectedIndex < allItems.length) {
        handleSelect(allItems[selectedIndex]);
      }
    }
  }

  let itemCounter = -1;

  return (
    <div ref={containerRef} className="relative w-full sm:w-80 md:w-96 lg:w-[28rem]">
      {/* Search Input Box */}
      <div className="relative flex items-center">
        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!isOpen && e.target.value.trim().length >= 2) {
              setIsOpen(true);
            }
          }}
          onFocus={() => {
            if (query.trim().length >= 2) {
              setIsOpen(true);
            }
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="Search inventory, orders..."
          className="w-full pl-10 pr-20 py-2 text-sm bg-slate-50 hover:bg-slate-100/80 focus:bg-white border border-slate-200 rounded-xl placeholder:text-slate-500 text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/25 focus:border-indigo-400 transition-all shadow-sm"
        />

        <div className="absolute right-2.5 flex items-center gap-1">
          {isLoading ? (
            <Loader2 className="w-4 h-4 text-indigo-600 animate-spin" />
          ) : query ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                if (abortRef.current) {
                  abortRef.current.abort();
                  abortRef.current = null;
                }
                requestIdRef.current += 1;
                setQuery('');
                setResults(null);
                setResultQuery('');
                setIsLoading(false);
                setIsOpen(false);
                inputRef.current?.focus();
              }}
              className="p-1 text-slate-500 hover:text-slate-700 rounded-lg hover:bg-slate-200/60 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono font-medium text-slate-500 bg-slate-200/60 border border-slate-300/60 rounded">
              Ctrl+K
            </kbd>
          )}
        </div>
      </div>

      {/* Floating Results Dropdown */}
      {isOpen && query.trim().length >= 2 && (
        <div className="absolute left-0 right-0 top-full mt-2 bg-white rounded-2xl shadow-2xl border border-slate-200/80 overflow-hidden z-50 animate-fade-in divide-y divide-slate-100 max-h-[80vh] flex flex-col">
          {/* Header */}
          <div className="px-4 py-2.5 bg-slate-50/80 flex items-center justify-between text-xs text-slate-600 font-medium">
            <span>
              {isLoading
                ? 'Searching…'
                : results
                  ? `${results.totalCount} result${results.totalCount === 1 ? '' : 's'} for "${resultQuery || query}"`
                  : 'Searching…'}
            </span>
            <span className="text-[11px] text-slate-500 hidden sm:inline">
              Use ↑↓ to navigate, Enter to select
            </span>
          </div>

          <div className="overflow-y-auto flex-1 p-2 space-y-3">
            {/* Empty State */}
            {!isLoading && results && results.totalCount === 0 && (
              <div className="py-8 text-center px-4">
                <Search className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-800">No results found</p>
                <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                  No SKUs, serial numbers, or orders matched{' '}
                  <span className="font-semibold text-slate-700 font-mono">&ldquo;{query}&rdquo;</span>.
                </p>
              </div>
            )}

            {/* Products / SKUs */}
            {results && results.products.length > 0 && (
              <div>
                <div className="px-2.5 py-1 text-[11px] font-bold tracking-wider text-slate-500 uppercase flex items-center gap-1.5">
                  <Boxes className="w-3 h-3 text-indigo-600" /> Products &amp; SKUs
                </div>
                <div className="space-y-1 mt-1">
                  {results.products.map((p) => {
                    itemCounter++;
                    const isSelected = selectedIndex === itemCounter;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelect(p)}
                        className={`w-full text-left px-3 py-2 rounded-xl flex items-center justify-between gap-2 transition-colors group cursor-pointer ${
                          isSelected ? 'bg-indigo-50 border border-indigo-200' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-xs font-semibold transition-colors truncate ${
                              isSelected
                                ? 'text-indigo-950'
                                : 'text-slate-900 group-hover:text-indigo-700'
                            }`}
                          >
                            {p.title}
                          </p>
                          <p
                            className={`text-[11px] font-mono mt-0.5 truncate ${
                              isSelected ? 'text-indigo-700' : 'text-slate-500'
                            }`}
                          >
                            {p.subtitle}
                          </p>
                        </div>
                        {p.badge && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${p.badgeColor}`}
                          >
                            {p.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Serial Numbers */}
            {results && results.serials.length > 0 && (
              <div>
                <div className="px-2.5 py-1 text-[11px] font-bold tracking-wider text-slate-500 uppercase flex items-center gap-1.5">
                  <Tag className="w-3 h-3 text-emerald-600" /> Serial Numbers
                </div>
                <div className="space-y-1 mt-1">
                  {results.serials.map((s) => {
                    itemCounter++;
                    const isSelected = selectedIndex === itemCounter;
                    return (
                      <div
                        key={s.id}
                        className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 transition-colors group ${
                          isSelected
                            ? 'bg-emerald-50 border border-emerald-200'
                            : 'hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelect(s)}
                          title="Open in SKU inventory"
                          className="min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-md"
                        >
                          <p
                            className={`text-xs font-mono font-bold transition-colors truncate ${
                              isSelected
                                ? 'text-emerald-950'
                                : 'text-slate-900 group-hover:text-emerald-800'
                            }`}
                          >
                            {s.title}
                          </p>
                          <p
                            className={`text-[11px] mt-0.5 truncate ${
                              isSelected ? 'text-emerald-800' : 'text-slate-500'
                            }`}
                          >
                            {s.subtitle}
                          </p>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {s.badge && (
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${s.badgeColor}`}
                            >
                              {s.badge}
                            </span>
                          )}
                          {s.secondaryAction && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                navigateTo(s.secondaryAction!.href);
                              }}
                              title={s.secondaryAction.title || s.secondaryAction.label}
                              className="inline-flex items-center gap-0.5 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 hover:border-indigo-600 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                            >
                              <span>{s.secondaryAction.label}</span>
                              <ArrowUpRight className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Orders & Shipments */}
            {results && results.orders.length > 0 && (
              <div>
                <div className="px-2.5 py-1 text-[11px] font-bold tracking-wider text-slate-500 uppercase flex items-center gap-1.5">
                  <Truck className="w-3 h-3 text-sky-600" /> Shipments &amp; Orders
                </div>
                <div className="space-y-1 mt-1">
                  {results.orders.map((o) => {
                    itemCounter++;
                    const isSelected = selectedIndex === itemCounter;
                    return (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => handleSelect(o)}
                        className={`w-full text-left px-3 py-2 rounded-xl flex items-center justify-between gap-2 transition-colors group cursor-pointer ${
                          isSelected ? 'bg-sky-50 border border-sky-200' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-xs font-mono font-bold transition-colors truncate ${
                              isSelected
                                ? 'text-sky-950'
                                : 'text-slate-900 group-hover:text-sky-800'
                            }`}
                          >
                            {o.title}
                          </p>
                          <p
                            className={`text-[11px] mt-0.5 truncate ${
                              isSelected ? 'text-sky-800' : 'text-slate-500'
                            }`}
                          >
                            {o.subtitle}
                          </p>
                        </div>
                        {o.badge && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${o.badgeColor}`}
                          >
                            {o.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Footer Quick Tips */}
          {results && results.totalCount > 0 && (
            <div className="px-4 py-2 bg-slate-50/60 text-[11px] text-slate-500 flex items-center justify-between">
              <span>Click a row for inventory or View Sale on sold units</span>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="text-indigo-700 font-medium hover:underline cursor-pointer"
              >
                Esc to close
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
