import { NextRequest, NextResponse } from 'next/server';
import { fetchSalesPageData } from '@/actions/sales';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const routeParam = sp.get('route');
  const route = routeParam === 'B2B' || routeParam === 'B2C' ? routeParam : undefined;
  const filterModeRaw = sp.get('filter_mode') || 'week';
  const filter_mode = (
    ['week', 'month', 'today', 'date_range', 'preset'].includes(filterModeRaw)
      ? filterModeRaw
      : 'week'
  ) as 'week' | 'month' | 'today' | 'date_range' | 'preset';

  const limitNum = Number(sp.get('limit') || '20');
  const offsetNum = Number(sp.get('offset') || '0');

  const result = await fetchSalesPageData({
    from_date: sp.get('from_date') || undefined,
    to_date: sp.get('to_date') || undefined,
    route,
    search: sp.get('search') || undefined,
    limit: Number.isFinite(limitNum) && limitNum > 0 ? limitNum : 20,
    offset: Number.isFinite(offsetNum) && offsetNum >= 0 ? offsetNum : 0,
    filter_mode,
  });

  return NextResponse.json(result, {
    status: 200,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
