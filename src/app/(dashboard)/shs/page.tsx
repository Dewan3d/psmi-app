import { redirect } from 'next/navigation';

export default async function ShsIndexRedirectPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; sn?: string }>;
}) {
  const params = await searchParams;
  if (params?.sn) {
    redirect(`/shs/audit?sn=${encodeURIComponent(params.sn)}`);
  }
  if (params?.tab === 'integrity') {
    redirect('/shs/audit');
  }
  if (params?.tab === 'outbound') {
    redirect('/shs/outbounds');
  }
  if (params?.tab === 'upload') {
    redirect('/shs/ledgers');
  }
  redirect('/shs/records');
}
