import { NextRequest, NextResponse } from 'next/server';
import { performGlobalSearch } from '@/actions/search';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get('q') || '';
  const data = await performGlobalSearch(q);
  return NextResponse.json(data, {
    status: 200,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
