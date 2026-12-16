-- ============================================================
-- PSMI System — Clean PSMI / SHS Separation, CRM Pass-Through
-- Pool, and Aftersales Replacement Date Migration
-- ============================================================
-- Safe, Idempotent, and 100% Reversible:
-- 1. Creates `public.crm_hq_passthrough_ledger` (RLS enabled) to
--    track non-serialized accessories sent INTO Central Warehouse
--    from branches so re-dispatches are never falsely deducted
--    from physical Main Warehouse PSMI stock.
-- 2. Adds `replaced_at TIMESTAMPTZ` + index to
--    `public.aftersales_replacements`.
-- 3. Adds index on `public.shs_transfer_items (serial_number)` so
--    serialized provenance checks run in milliseconds.
-- 4. Archives every SHS-injected row into
--    `public._archive_shs_injected_inventory_units` (RLS enabled,
--    ADMIN-only) BEFORE removing pure SHS-injected rows from
--    `inventory_units` and restoring TB-dispatched units that SHS
--    overwrote to SOLD.
-- 5. Touches ZERO rows in any SHS table (`shs_*`,
--    `ground_zero_*`, `staff_wallet_movements`) and ZERO rows in
--    `transactions`, `transaction_items`, `products`, `locations`,
--    `verification_documents`, or `audit_log`.
-- ============================================================

-- ============================================================
-- 1. CRM CENTRAL WAREHOUSE PASS-THROUGH LEDGER (ACCESSORIES)
-- ============================================================

CREATE TABLE IF NOT EXISTS public.crm_hq_passthrough_ledger (
  id BIGSERIAL PRIMARY KEY,
  allot_no TEXT NOT NULL,
  sku TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT', 'ADJUST')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  allot_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source_branch TEXT,
  target_branch TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_crm_hq_passthrough_allot_sku_dir UNIQUE (allot_no, sku, direction)
);

CREATE INDEX IF NOT EXISTS idx_crm_hq_passthrough_sku_time
  ON public.crm_hq_passthrough_ledger (sku, allot_time ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_crm_hq_passthrough_allot_no
  ON public.crm_hq_passthrough_ledger (allot_no);

ALTER TABLE public.crm_hq_passthrough_ledger ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "crm_hq_passthrough_select_approved_hq" ON public.crm_hq_passthrough_ledger;
CREATE POLICY "crm_hq_passthrough_select_approved_hq"
  ON public.crm_hq_passthrough_ledger FOR SELECT
  TO authenticated
  USING (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) IN (
      'ADMIN'::public.user_role,
      'WAREHOUSE_MANAGER'::public.user_role,
      'BRANCH_STAFF'::public.user_role,
      'VIEWER'::public.user_role
    )
  );

DROP POLICY IF EXISTS "crm_hq_passthrough_manage_admin" ON public.crm_hq_passthrough_ledger;
CREATE POLICY "crm_hq_passthrough_manage_admin"
  ON public.crm_hq_passthrough_ledger FOR ALL
  TO authenticated
  USING (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) = 'ADMIN'::public.user_role
  )
  WITH CHECK (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) = 'ADMIN'::public.user_role
  );

-- Seed CREDIT entries for post-cutoff (2026-09-29+) completed CRM transfers
-- sent INTO Central Warehouse / Lagos HQ from branches or staff.
DO $$
BEGIN
  IF to_regclass('public.shs_transfers') IS NOT NULL
     AND to_regclass('public.shs_transfer_items') IS NOT NULL THEN
    INSERT INTO public.crm_hq_passthrough_ledger (
      allot_no,
      sku,
      direction,
      quantity,
      allot_time,
      source_branch,
      target_branch,
      notes
    )
    SELECT
      t.allot_no,
      UPPER(TRIM(i.sku)) AS sku,
      'CREDIT' AS direction,
      SUM(GREATEST(1, COALESCE(i.quantity, 1)))::int AS quantity,
      t.allot_time,
      COALESCE(NULLIF(TRIM(t.from_branch), ''), NULLIF(TRIM(t.sender), ''), 'Branch') AS source_branch,
      'Central Warehouse' AS target_branch,
      'Seeded from post-cutoff CRM transfer into Central Warehouse'
    FROM public.shs_transfers t
    JOIN public.shs_transfer_items i ON i.allot_no = t.allot_no
    WHERE t.allot_time >= '2026-09-29T00:00:00Z'::timestamptz
      AND LOWER(COALESCE(t.allot_status, '')) = 'inbound completed'
      AND COALESCE(i.is_serialized, false) = false
      AND NULLIF(TRIM(i.sku), '') IS NOT NULL
      AND (
        LOWER(COALESCE(t.to_branch, '')) IN ('hq', 'lagos hq', 'central warehouse')
        OR LOWER(COALESCE(t.receiver, '')) LIKE '%central warehouse%'
        OR LOWER(COALESCE(t.receiver, '')) LIKE '%lagos hq%'
      )
      AND NOT (
        LOWER(COALESCE(t.sender, '')) LIKE '%central warehouse%'
        AND LOWER(COALESCE(t.receiver, '')) LIKE '%central warehouse%'
      )
    GROUP BY t.allot_no, UPPER(TRIM(i.sku)), t.allot_time, t.from_branch, t.sender
    HAVING SUM(GREATEST(1, COALESCE(i.quantity, 1))) > 0
    ON CONFLICT (allot_no, sku, direction) DO NOTHING;
  END IF;
END $$;

-- ============================================================
-- 2. FAST SERIAL PROVENANCE INDEX ON SHS TRANSFER ITEMS
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.shs_transfer_items') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_shs_transfer_items_serial_upper ON public.shs_transfer_items (UPPER(serial_number)) WHERE serial_number IS NOT NULL';
  END IF;
END $$;

-- ============================================================
-- 3. AFTERSALES REPLACEMENT DATE COLUMN + INDEX
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.aftersales_replacements') IS NOT NULL THEN
    ALTER TABLE public.aftersales_replacements
      ADD COLUMN IF NOT EXISTS replaced_at TIMESTAMPTZ;

    CREATE INDEX IF NOT EXISTS idx_aftersales_replacements_effective_date
      ON public.aftersales_replacements (COALESCE(replaced_at, created_at) DESC);
  END IF;
END $$;

-- ============================================================
-- 4. REVERSIBLE ARCHIVE & CLEANUP OF SHS-INJECTED INVENTORY ROWS
-- ============================================================

CREATE TABLE IF NOT EXISTS public._archive_shs_injected_inventory_units (
  serial_number TEXT NOT NULL,
  sku TEXT NOT NULL,
  status public.unit_status NOT NULL,
  location_id UUID,
  upload_date TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  purchase_price NUMERIC,
  archived_reason TEXT NOT NULL,
  archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (serial_number, archived_reason)
);

ALTER TABLE public._archive_shs_injected_inventory_units ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "archive_shs_inv_admin_only" ON public._archive_shs_injected_inventory_units;
CREATE POLICY "archive_shs_inv_admin_only"
  ON public._archive_shs_injected_inventory_units FOR ALL
  TO authenticated
  USING (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) = 'ADMIN'::public.user_role
  )
  WITH CHECK (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) = 'ADMIN'::public.user_role
  );

-- 4A. Archive & remove pure SHS-injected IN_BRANCH rows
--     (STRICT GUARD: zero rows in transaction_items AND zero rows in aftersales_replacement_items)
WITH shs_injected_branch AS (
  SELECT iu.*
  FROM public.inventory_units iu
  WHERE iu.status = 'IN_BRANCH'::public.unit_status
    AND NOT EXISTS (
      SELECT 1 FROM public.transaction_items ti
      WHERE ti.serial_number = iu.serial_number
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.aftersales_replacement_items ari
      WHERE ari.original_serial = iu.serial_number
         OR ari.replacement_serial = iu.serial_number
    )
)
INSERT INTO public._archive_shs_injected_inventory_units (
  serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, archived_reason
)
SELECT
  serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, 'SHS_INJECTED_IN_BRANCH'
FROM shs_injected_branch
ON CONFLICT (serial_number, archived_reason) DO NOTHING;

DELETE FROM public.inventory_units iu
WHERE iu.status = 'IN_BRANCH'::public.unit_status
  AND NOT EXISTS (
    SELECT 1 FROM public.transaction_items ti
    WHERE ti.serial_number = iu.serial_number
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.aftersales_replacement_items ari
    WHERE ari.original_serial = iu.serial_number
       OR ari.replacement_serial = iu.serial_number
  );

-- 4B. Archive & remove pure SHS-injected SOLD rows
--     (STRICT GUARD: zero rows in transaction_items AND zero rows in aftersales_replacement_items)
WITH shs_injected_sold AS (
  SELECT iu.*
  FROM public.inventory_units iu
  WHERE iu.status = 'SOLD'::public.unit_status
    AND NOT EXISTS (
      SELECT 1 FROM public.transaction_items ti
      WHERE ti.serial_number = iu.serial_number
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.aftersales_replacement_items ari
      WHERE ari.original_serial = iu.serial_number
         OR ari.replacement_serial = iu.serial_number
    )
)
INSERT INTO public._archive_shs_injected_inventory_units (
  serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, archived_reason
)
SELECT
  serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, 'SHS_INJECTED_SOLD'
FROM shs_injected_sold
ON CONFLICT (serial_number, archived_reason) DO NOTHING;

DELETE FROM public.inventory_units iu
WHERE iu.status = 'SOLD'::public.unit_status
  AND NOT EXISTS (
    SELECT 1 FROM public.transaction_items ti
    WHERE ti.serial_number = iu.serial_number
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.aftersales_replacement_items ari
    WHERE ari.original_serial = iu.serial_number
       OR ari.replacement_serial = iu.serial_number
  );

-- 4C. Restore Warehouse-Dispatched (OUTBOUND TB) rows overwritten to SOLD by SHS
--     (STRICT GUARD: has OUTBOUND TB, zero OUTBOUND B2B/B2C, zero aftersales replacement issuance)
WITH tb_overwritten_sold AS (
  SELECT
    iu.*,
    (
      SELECT t.to_location_id
      FROM public.transaction_items ti
      JOIN public.transactions t ON t.id = ti.transaction_id
      WHERE ti.serial_number = iu.serial_number
        AND t.type = 'OUTBOUND'::public.transaction_type
        AND t.route = 'TB'::public.outbound_route
        AND t.to_location_id IS NOT NULL
      ORDER BY t.created_at DESC
      LIMIT 1
    ) AS tb_to_location_id
  FROM public.inventory_units iu
  WHERE iu.status = 'SOLD'::public.unit_status
    AND EXISTS (
      SELECT 1
      FROM public.transaction_items ti
      JOIN public.transactions t ON t.id = ti.transaction_id
      WHERE ti.serial_number = iu.serial_number
        AND t.type = 'OUTBOUND'::public.transaction_type
        AND t.route = 'TB'::public.outbound_route
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.transaction_items ti
      JOIN public.transactions t ON t.id = ti.transaction_id
      WHERE ti.serial_number = iu.serial_number
        AND t.type = 'OUTBOUND'::public.transaction_type
        AND t.route IN ('B2B'::public.outbound_route, 'B2C'::public.outbound_route)
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.aftersales_replacement_items ari
      WHERE ari.replacement_serial = iu.serial_number
    )
),
logged AS (
  INSERT INTO public._archive_shs_injected_inventory_units (
    serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, archived_reason
  )
  SELECT
    serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, 'RESTORED_TB_FROM_SHS_SOLD'
  FROM tb_overwritten_sold
  ON CONFLICT (serial_number, archived_reason) DO NOTHING
  RETURNING serial_number
)
UPDATE public.inventory_units iu
SET
  status = 'IN_BRANCH'::public.unit_status,
  location_id = COALESCE(src.tb_to_location_id, iu.location_id),
  updated_at = NOW()
FROM tb_overwritten_sold src
WHERE iu.serial_number = src.serial_number;

-- Refresh planner statistics so Wave 1 indexes stay optimal
ANALYZE public.inventory_units;
ANALYZE public.crm_hq_passthrough_ledger;
DO $$
BEGIN
  IF to_regclass('public.shs_transfer_items') IS NOT NULL THEN
    EXECUTE 'ANALYZE public.shs_transfer_items';
  END IF;
  IF to_regclass('public.aftersales_replacements') IS NOT NULL THEN
    EXECUTE 'ANALYZE public.aftersales_replacements';
  END IF;
END $$;
