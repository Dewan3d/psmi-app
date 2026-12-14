import { NextRequest, NextResponse } from 'next/server';
import { getSkuDetailPageData } from '@/actions/inventory';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ sku: string }> }
) {
  const { sku } = await context.params;
  const decodedSku = decodeURIComponent(sku);
  const sp = req.nextUrl.searchParams;

  const statusFilter = sp.get('status') || 'ACTIVE';
  const search = sp.get('search') || '';
  const page = Number(sp.get('page') || '1');
  const pageSize = Number(sp.get('pageSize') || '10');

  const result = await getSkuDetailPageData(decodedSku, {
    statusFilter,
    search,
    page: Number.isFinite(page) && page > 0 ? page : 1,
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 10,
  });

  return NextResponse.json(result, {
    status: result.error ? 500 : 200,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
