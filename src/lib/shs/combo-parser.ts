// ============================================================
// PSMI System — Combo Parser & Decomposition Engine
// ============================================================

export interface ComboItem {
  sku: string;
  quantity: number;
  isPrimaryDevice: boolean;
}

export function parseProductDetailCombo(
  productDetail: string,
  primarySn?: string | null
): ComboItem[] {
  if (!productDetail || !productDetail.trim()) return [];

  // ProductDetail format: "P-P150-UK-GN-BL-010-P0*1,P-PV50G-SA-BK-BL-010*1,A-FN-BL-0224*1"
  const parts = productDetail.split(',').map((p) => p.trim()).filter(Boolean);
  const items: ComboItem[] = [];

  for (const part of parts) {
    const [skuRaw, qtyRaw] = part.split('*').map((s) => s.trim());
    if (!skuRaw) continue;

    const sku = skuRaw.toUpperCase();
    const quantity = parseInt(qtyRaw || '1', 10) || 1;

    // Detect if this is the primary PayGo battery/power station unit:
    // Usually starts with P-P, P-E, or contains power station identifiers
    const isPrimaryDevice =
      Boolean(primarySn) &&
      (sku.startsWith('P-P') ||
        sku.startsWith('P-E') ||
        sku.includes('P150') ||
        sku.includes('P260') ||
        sku.includes('E60') ||
        sku.includes('P200') ||
        sku.includes('P100'));

    items.push({
      sku,
      quantity,
      isPrimaryDevice,
    });
  }

  return items;
}

