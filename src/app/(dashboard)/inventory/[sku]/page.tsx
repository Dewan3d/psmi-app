// ============================================================
// PSMI System — Product / Inventory Detail Page
// ============================================================

import { notFound } from 'next/navigation';
import { getProduct } from '@/actions/products';
import { getSkuDetailPageData } from '@/actions/inventory';
import SkuDetailClient from './SkuDetailClient';

export default async function InventoryDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ sku: string }>;
  searchParams: Promise<{ sn?: string }>;
}) {
  const [{ sku }, sp] = await Promise.all([params, searchParams]);
  const decodedSku = decodeURIComponent(sku);
  const initialSearchSn = typeof sp?.sn === 'string' ? sp.sn.trim() : '';

  // Fetch product + ONLY page 1 (10 units) + SQL-aggregated status counts in parallel
  const [productResult, pageResult] = await Promise.all([
    getProduct(decodedSku),
    getSkuDetailPageData(decodedSku, {
      statusFilter: initialSearchSn ? 'ALL' : 'ACTIVE',
      search: initialSearchSn,
      page: 1,
      pageSize: 10,
    }),
  ]);

  if (productResult.error || !productResult.data) {
    notFound();
  }

  return (
    <SkuDetailClient
      initialProduct={productResult.data}
      initialUnits={pageResult.units as any}
      initialTotalMatching={pageResult.totalMatching}
      initialStatusBreakdown={pageResult.statusBreakdown}
      initialSoldSalesMap={pageResult.soldSalesMap}
      initialSearchSn={initialSearchSn}
      initialError={pageResult.error}
    />
  );
}
