import { NextResponse } from 'next/server';
import { listInboundTransactions } from '@/actions/inbound';

export const dynamic = 'force-dynamic';

export async function GET() {
  const result = await listInboundTransactions();
  return NextResponse.json(result, {
    status: result.error ? 500 : 200,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
