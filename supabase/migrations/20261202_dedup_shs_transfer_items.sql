-- ============================================================
-- PSMI System — Prevent Duplicate Rows in shs_transfer_items
-- ============================================================
-- Adds partial unique indexes so repeated scrapes or concurrent
-- syncs can never insert duplicate serialized units or duplicate
-- non-serialized accessory rows for the same allotment order.
-- ============================================================

-- 1. Unique serialized unit per allotment order
CREATE UNIQUE INDEX IF NOT EXISTS idx_shs_transfer_items_unique_sn
  ON public.shs_transfer_items (allot_no, UPPER(TRIM(serial_number)))
  WHERE is_serialized = TRUE AND serial_number IS NOT NULL;

-- 2. Unique non-serialized accessory SKU per allotment order
CREATE UNIQUE INDEX IF NOT EXISTS idx_shs_transfer_items_unique_part_sku
  ON public.shs_transfer_items (allot_no, UPPER(TRIM(sku)))
  WHERE is_serialized = FALSE;
