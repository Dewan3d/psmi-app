import { timingSafeEqual } from 'crypto';
import { after, NextRequest, NextResponse } from 'next/server';
import { runShsAutoSync } from '@/lib/shs/auto-sync-engine';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function safeSecretEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isAuthorizedCron(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  const authHeader = (req.headers.get('authorization') || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer && safeSecretEquals(bearer, secret)) return true;
  }

  const headerSecret = (req.headers.get('x-cron-secret') || '').trim();
  if (headerSecret && safeSecretEquals(headerSecret, secret)) return true;

  return false;
}

async function handleSync(req: NextRequest) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: valid CRON_SECRET required.' },
      { status: 401 }
    );
  }

  const rawBatchSize = Number(req.nextUrl.searchParams.get('batchSize') || 50);
  const rawDetailLimit = Number(req.nextUrl.searchParams.get('detailLimit') || 25);
  const batchSize = Number.isFinite(rawBatchSize)
    ? Math.max(1, Math.min(200, Math.floor(rawBatchSize)))
    : 50;
  const detailLimit = Number.isFinite(rawDetailLimit)
    ? Math.max(1, Math.min(100, Math.floor(rawDetailLimit)))
    : 25;
  const includeStaff = req.nextUrl.searchParams.get('includeStaff') !== 'false';
  const waitForCompletion = req.nextUrl.searchParams.get('sync') === 'true';

  if (waitForCompletion) {
    const result = await runShsAutoSync({
      batchSize,
      detailLimit,
      includeStaff,
    });

    const status = result.success ? 200 : result.needsTokenRefresh ? 401 : 500;
    return NextResponse.json(result, { status });
  }

  // Return 200 OK immediately so cron runners with a 30s HTTP timeout (e.g. cron-job.org)
  // never time out, while Vercel keeps the serverless function alive via Next.js after()
  // up to maxDuration (60s) to finish all 5 CRM pipelines + ledger replay.
  const startedAt = new Date().toISOString();
  after(async () => {
    try {
      const result = await runShsAutoSync({
        batchSize,
        detailLimit,
        includeStaff,
      });
      if (!result.success) {
        console.error('[SHS Auto-Sync] Background run reported failure:', result.error);
      }
    } catch (err) {
      console.error('[SHS Auto-Sync] Unhandled background error:', err);
    }
  });

  return NextResponse.json(
    {
      success: true,
      queued: true,
      batchSize,
      detailLimit,
      includeStaff,
      startedAt,
    },
    { status: 200 }
  );
}

export async function GET(req: NextRequest) {
  return handleSync(req);
}

export async function POST(req: NextRequest) {
  return handleSync(req);
}
