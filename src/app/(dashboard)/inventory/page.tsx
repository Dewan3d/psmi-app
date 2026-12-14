// ============================================================
// PSMI System — Inventory Catalogue Page
// ============================================================

import { getStockSummary, getLocationSkuStock } from '@/actions/inventory';
import { listLocations } from '@/actions/locations';
import InventoryCatalogueClient from './InventoryCatalogueClient';

export default async function InventoryPage() {
  const [stockRes, locRes, locSkuRes] = await Promise.all([
    getStockSummary(),
    listLocations(),
    getLocationSkuStock(),
  ]);

  const loadError = stockRes.error || locRes.error || locSkuRes.error || null;

  return (
    <InventoryCatalogueClient
      initialStockSummary={stockRes.data || []}
      locations={locRes.data || []}
      initialLocationSkuStock={locSkuRes.data || []}
      loadError={loadError}
    />
  );
}
