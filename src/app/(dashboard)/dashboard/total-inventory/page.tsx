// ============================================================
// PSMI System — Total Inventory Cards Page
// ============================================================

import { getStockSummary } from '@/actions/inventory';
import { listProducts } from '@/actions/products';
import { LoadErrorBanner } from '@/app/(dashboard)/components/load-error-banner';
import TotalInventoryClient from './TotalInventoryClient';

export default async function TotalInventoryPage() {
  const [stockResult, productsResult] = await Promise.all([
    getStockSummary(),
    listProducts(),
  ]);

  const loadError = stockResult.error || productsResult.error || null;

  // Build a map of product image URLs keyed by SKU
  const imageMap: Record<string, string | null> = {};
  for (const p of productsResult.data || []) {
    imageMap[p.sku] = p.image_url || null;
  }

  return (
    <div className="space-y-4">
      {loadError && (
        <LoadErrorBanner
          title="Could not load total inventory"
          message={loadError}
        />
      )}
      <TotalInventoryClient
        initialStock={stockResult.data || []}
        imageMap={imageMap}
      />
    </div>
  );
}
