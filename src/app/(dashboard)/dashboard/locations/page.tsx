// ============================================================
// PSMI System — Active Locations Cards Page
// ============================================================

import { getInventoryByLocation } from '@/actions/dashboard';
import { LoadErrorBanner } from '@/app/(dashboard)/components/load-error-banner';
import LocationsClient from './LocationsClient';

export default async function LocationsPage() {
  const locationData = await getInventoryByLocation();

  return (
    <div className="space-y-4">
      {locationData.error && (
        <LoadErrorBanner
          title="Could not load location stock"
          message={locationData.error}
        />
      )}
      <LocationsClient
        locations={locationData.data || []}
      />
    </div>
  );
}
