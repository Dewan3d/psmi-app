import { NextResponse } from 'next/server';
import { getGroundZeroOverviewAction } from '@/actions/shs/ground-zero';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const overview = await getGroundZeroOverviewAction();
    return NextResponse.json(
      { overview, error: null },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err: any) {
    return NextResponse.json(
      { overview: null, error: err?.message || 'Unable to load Ground Zero overview.' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
