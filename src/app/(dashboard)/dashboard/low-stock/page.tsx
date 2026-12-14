// ============================================================
// PSMI System — Low Stock Alerts Cards Page
// ============================================================

import { getLowStockAlerts } from '@/actions/dashboard';
import { listProducts } from '@/actions/products';
import { LoadErrorBanner } from '@/app/(dashboard)/components/load-error-banner';
import LowStockClient from './LowStockClient';

export default async function LowStockPage() {
  const [alertsResult, productsResult] = await Promise.all([
    getLowStockAlerts(),
    listProducts(),
  ]);

  const loadError = alertsResult.error || productsResult.error || null;

  // Build a map of product image URLs and model names keyed by SKU
  const productMap: Record<string, { image_url: string | null; model_name: string; category_badge: string }> = {};
  for (const p of productsResult.data || []) {
    productMap[p.sku] = {
      image_url: p.image_url || null,
      model_name: p.model_name,
      category_badge: p.category_badge || 'POWER_STATION',
    };
  }

  return (
    <div className="space-y-4">
      {loadError && (
        <LoadErrorBanner
          title="Could not load low stock alerts"
          message={loadError}
        />
      )}
      <LowStockClient
        alerts={alertsResult.data || []}
        productMap={productMap}
      />
    </div>
  );
}
