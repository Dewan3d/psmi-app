import { NextRequest, NextResponse } from 'next/server';
import { runShsAutoSync } from '@/lib/shs/auto-sync-engine';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function isAuthorizedCron(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  const authHeader = req.headers.get('authorization') || '';
  if (authHeader === `Bearer ${secret}`) return true;

  const headerSecret = req.headers.get('x-cron-secret') || '';
  if (headerSecret === secret) return true;

  const querySecret = req.nextUrl.searchParams.get('secret') || '';
  if (querySecret === secret) return true;

  return false;
}

async function handleSync(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: valid CRON_SECRET required.' },
      { status: 401 }
    );
  }

  const batchSize = Number(req.nextUrl.searchParams.get('batchSize') || 50);
  const detailLimit = Number(req.nextUrl.searchParams.get('detailLimit') || 25);
  const includeStaff = req.nextUrl.searchParams.get('includeStaff') !== 'false';

  const result = await runShsAutoSync({
    batchSize: Number.isFinite(batchSize) ? batchSize : 50,
    detailLimit: Number.isFinite(detailLimit) ? detailLimit : 25,
    includeStaff,
  });

  const status = result.success ? 200 : result.needsTokenRefresh ? 401 : 500;
  return NextResponse.json(result, { status });
}

export async function GET(req: NextRequest) {
  return handleSync(req);
}

export async function POST(req: NextRequest) {
  return handleSync(req);
}
