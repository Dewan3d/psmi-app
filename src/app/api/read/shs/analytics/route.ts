import { NextRequest, NextResponse } from 'next/server';
import { getShsAnalyticsDataAction } from '@/actions/shs/integrity-engine';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const branch = req.nextUrl.searchParams.get('branch') || 'ALL';
  try {
    const data = await getShsAnalyticsDataAction(branch);
    return NextResponse.json(
      { data, error: null },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { data: null, error: err?.message || 'Unable to load SHS analytics.' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
