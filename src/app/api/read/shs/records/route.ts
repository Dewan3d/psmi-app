import { NextResponse } from 'next/server';
import { getBranchSummaries, getExcludedShsStockAction } from '@/actions/shs/integrity-engine';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [summaries, excluded] = await Promise.all([
      getBranchSummaries(),
      getExcludedShsStockAction(),
    ]);
    return NextResponse.json(
      { summaries, excluded, error: null },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { summaries: [], excluded: null, error: err?.message || 'Unable to load branch stock records.' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
