// ============================================================
// PSMI System — Inventory Catalogue Page
// ============================================================

import { getStockSummary, getLocationSkuStock } from '@/actions/inventory';
import { listLocations } from '@/actions/locations';
import InventoryCatalogueClient from './InventoryCatalogueClient';

export default async function InventoryPage() {
  const [{ data: stockSummary }, { data: locations }, { data: locationSkuStock }] = await Promise.all([
    getStockSummary(),
    listLocations(),
    getLocationSkuStock(),
  ]);

  return (
    <InventoryCatalogueClient
      initialStockSummary={stockSummary || []}
      locations={locations || []}
      initialLocationSkuStock={locationSkuStock || []}
    />
  );
}
