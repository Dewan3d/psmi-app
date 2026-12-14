import { NextResponse } from 'next/server';
import { getSystemNotifications } from '@/actions/notifications';

export const dynamic = 'force-dynamic';

export async function GET() {
  const result = await getSystemNotifications();
  return NextResponse.json(result, {
    status: 200,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
