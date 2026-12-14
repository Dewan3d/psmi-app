'use client';

// ============================================================
// PSMI System — Lightweight Client In-Memory SWR Read Cache
// ============================================================
// Provides instant repeat-navigation paint + in-flight request
// deduplication for read-only GET /api/read/* endpoints.
// Cleared automatically on sign-out or explicit invalidation.
// ============================================================

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();
const inflightRequests = new Map<string, Promise<unknown>>();

const DEFAULT_STALE_MS = 3 * 60 * 1000; // 3 minutes stale-while-revalidate window

export function getCachedRead<T>(key: string, maxAgeMs = DEFAULT_STALE_MS): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > maxAgeMs) {
    memoryCache.delete(key);
    return null;
  }
  return entry.data as T;
}

export function invalidateReadCache(prefix?: string): void {
  if (!prefix) {
    memoryCache.clear();
    return;
  }
  for (const k of Array.from(memoryCache.keys())) {
    if (k.startsWith(prefix)) {
      memoryCache.delete(k);
    }
  }
}

export async function fetchReadJson<T>(
  url: string,
  opts?: { cacheKey?: string; bypassCache?: boolean }
): Promise<T> {
  const key = opts?.cacheKey || url;

  if (!opts?.bypassCache && inflightRequests.has(key)) {
    return inflightRequests.get(key) as Promise<T>;
  }

  const promise = (async () => {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      if (res.status === 401 || res.redirected) {
        throw new Error('Session expired — please refresh or sign in again.');
      }
      throw new Error(`Unexpected response (${res.status}) while loading data.`);
    }

    const body = await res.json();
    if (!res.ok) {
      throw new Error(body?.error || `Request failed (${res.status}).`);
    }

    memoryCache.set(key, { data: body, fetchedAt: Date.now() });
    return body as T;
  })();

  inflightRequests.set(key, promise);
  try {
    return await promise;
  } finally {
    inflightRequests.delete(key);
  }
}
