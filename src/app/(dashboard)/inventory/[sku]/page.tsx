// ============================================================
// PSMI System — Product / Inventory Detail Page
// ============================================================

import { notFound } from 'next/navigation';
import { getProduct } from '@/actions/products';
import { getUnitsBySku, getSoldUnitSalesMap } from '@/actions/inventory';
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

  // Fetch product and all inventory units (including SOLD) in parallel
  const [productResult, unitsResult] = await Promise.all([
    getProduct(decodedSku),
    getUnitsBySku(decodedSku, { includeSold: true }),
  ]);

  if (productResult.error || !productResult.data) {
    notFound();
  }

  const product = productResult.data;
  const units = unitsResult.data || [];

  const soldSerials = units
    .filter((u) => u.status === 'SOLD' && u.serial_number)
    .map((u) => u.serial_number);
  const soldSalesMap = soldSerials.length > 0 ? await getSoldUnitSalesMap(soldSerials) : {};

  return (
    <SkuDetailClient
      initialProduct={product}
      initialUnits={units as any}
      initialSoldSalesMap={soldSalesMap}
      initialSearchSn={initialSearchSn}
    />
  );
}
