import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';

export const dynamic = 'force-dynamic';

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const auth = req.headers.get('authorization') || '';
  if (auth === `Bearer ${secret}`) return true;
  if ((req.headers.get('x-cron-secret') || '') === secret) return true;
  return false;
}

export async function POST(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: valid CRON_SECRET required.' },
      { status: 401 }
    );
  }

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const token = String(body?.token || '').trim();
  if (!token || token.length < 15) {
    return NextResponse.json(
      { success: false, error: 'Missing or invalid token field.' },
      { status: 400 }
    );
  }

  const admin = createAdminClient();
  const { error } = await admin.from('shs_config').upsert(
    {
      key: 'crm_bearer_token',
      value: token,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );

  if (error) {
    return NextResponse.json(
      { success: false, error: `Failed to save token: ${error.message}` },
      { status: 500 }
    );
  }

  return NextResponse.json({
    success: true,
    updatedAt: new Date().toISOString(),
  });
}
