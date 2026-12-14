-- ============================================================
-- PSMI System — Wave 1 Performance Migration
-- (Covering Indexes + RLS InitPlan Optimization + Outbound Overview View)
-- ============================================================
-- Safe & Idempotent:
-- - Does NOT modify, delete, or alter any rows or columns.
-- - Preserves 100% of the Dec 9 security hardening rules (exact
--   same roles, approval checks, and branch scoping).
-- - Wraps SECURITY DEFINER helper functions in (SELECT ...) so
--   PostgreSQL evaluates them ONCE per query (InitPlan) instead
--   of once per row across 83,940+ inventory_units rows.
-- - Adds covering indexes and a lightweight outbound overview view
--   with security_invoker = true.
-- ============================================================

-- ============================================================
-- 1. COVERING COMPOSITE INDEXES (ACCELERATES STOCK & TXN VIEWS)
-- ============================================================

-- Enables fast index-only scans for location_sku_stock_summary & location_stock_summary
CREATE INDEX IF NOT EXISTS idx_inventory_loc_sku_status
  ON public.inventory_units (location_id, sku, status);

-- Enables fast index-only scans for inventory_stock_summary
CREATE INDEX IF NOT EXISTS idx_inventory_sku_status
  ON public.inventory_units (sku, status);

-- Partial covering index for non-SOLD (active) stock summaries
CREATE INDEX IF NOT EXISTS idx_inventory_active_loc_sku_status
  ON public.inventory_units (location_id, sku, status)
  WHERE status <> 'SOLD'::public.unit_status;

-- Accelerates inbound & outbound transaction listings ordered by created_at DESC
CREATE INDEX IF NOT EXISTS idx_transactions_type_created_at
  ON public.transactions (type, created_at DESC);

-- Accelerates verified sales & dashboard summary queries
CREATE INDEX IF NOT EXISTS idx_transactions_type_verified_route_created
  ON public.transactions (type, verified, route, created_at DESC);

-- Covering index for transaction item counts & pending placeholder lookups
CREATE INDEX IF NOT EXISTS idx_transaction_items_txn_serial
  ON public.transaction_items (transaction_id, serial_number);

-- Accelerates SHS paid-sales scans & ordered wallet movement pagination
DO $$
BEGIN
  IF to_regclass('public.shs_sales') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_shs_sales_paid_order_no ON public.shs_sales (order_no) WHERE amount_paid > 0';
  END IF;
  IF to_regclass('public.staff_wallet_movements') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_staff_wallet_movements_event_id ON public.staff_wallet_movements (event_at ASC, id ASC)';
  END IF;
END $$;

-- ============================================================
-- 2. WRAP RLS HELPER FUNCTIONS IN (SELECT ...) FOR INITPLAN CACHING
--    (Exact same security logic; evaluated 1x/query instead of 1x/row)
-- ============================================================

-- 2A. Profiles policies
DROP POLICY IF EXISTS "profiles_select_approved_or_self" ON public.profiles;
CREATE POLICY "profiles_select_approved_or_self"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR (SELECT public.is_user_approved())
  );

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (
    id = (SELECT auth.uid())
    AND role = (SELECT public.get_user_role())
    AND COALESCE(is_approved, true) = (SELECT public.is_user_approved())
    AND location_id IS NOT DISTINCT FROM (SELECT public.get_user_location_id())
  );

DROP POLICY IF EXISTS "profiles_update_admin" ON public.profiles;
CREATE POLICY "profiles_update_admin"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) = 'ADMIN'::public.user_role
  )
  WITH CHECK (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) = 'ADMIN'::public.user_role
  );

-- 2B. Core operational tables: Restrictive approved-user policies
DO $$
DECLARE
  core_tables text[] := ARRAY[
    'locations',
    'products',
    'inventory_units',
    'transactions',
    'transaction_items',
    'verification_documents',
    'aftersales_replacements',
    'aftersales_replacement_items'
  ];
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY core_tables LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_require_approved_user', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.is_user_approved())) WITH CHECK ((SELECT public.is_user_approved()))',
        tbl || '_require_approved_user',
        tbl
      );
    END IF;
  END LOOP;
END $$;

-- 2C. Core operational write policies (InitPlan wrapped)
DROP POLICY IF EXISTS "locations_insert_admin" ON public.locations;
CREATE POLICY "locations_insert_admin"
  ON public.locations FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.get_user_role()) = 'ADMIN'::public.user_role);

DROP POLICY IF EXISTS "locations_update_admin" ON public.locations;
CREATE POLICY "locations_update_admin"
  ON public.locations FOR UPDATE TO authenticated
  USING ((SELECT public.get_user_role()) = 'ADMIN'::public.user_role);

DROP POLICY IF EXISTS "locations_delete_admin" ON public.locations;
CREATE POLICY "locations_delete_admin"
  ON public.locations FOR DELETE TO authenticated
  USING ((SELECT public.get_user_role()) = 'ADMIN'::public.user_role);

DROP POLICY IF EXISTS "products_insert_managers" ON public.products;
CREATE POLICY "products_insert_managers"
  ON public.products FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role));

DROP POLICY IF EXISTS "products_update_managers" ON public.products;
CREATE POLICY "products_update_managers"
  ON public.products FOR UPDATE TO authenticated
  USING ((SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role));

DROP POLICY IF EXISTS "products_delete_admin" ON public.products;
CREATE POLICY "products_delete_admin"
  ON public.products FOR DELETE TO authenticated
  USING ((SELECT public.get_user_role()) = 'ADMIN'::public.user_role);

DROP POLICY IF EXISTS "inventory_insert_managers" ON public.inventory_units;
CREATE POLICY "inventory_insert_managers"
  ON public.inventory_units FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role));

DROP POLICY IF EXISTS "inventory_update_managers" ON public.inventory_units;
CREATE POLICY "inventory_update_managers"
  ON public.inventory_units FOR UPDATE TO authenticated
  USING ((SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role));

DROP POLICY IF EXISTS "inventory_update_branch_staff" ON public.inventory_units;
CREATE POLICY "inventory_update_branch_staff"
  ON public.inventory_units FOR UPDATE TO authenticated
  USING (
    (SELECT public.get_user_role()) = 'BRANCH_STAFF'::public.user_role
    AND location_id = (SELECT public.get_user_location_id())
  );

DROP POLICY IF EXISTS "inventory_delete_managers" ON public.inventory_units;
CREATE POLICY "inventory_delete_managers"
  ON public.inventory_units FOR DELETE TO authenticated
  USING ((SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role));

DROP POLICY IF EXISTS "transactions_insert_operators" ON public.transactions;
CREATE POLICY "transactions_insert_operators"
  ON public.transactions FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) IN (
      'ADMIN'::public.user_role,
      'WAREHOUSE_MANAGER'::public.user_role,
      'BRANCH_STAFF'::public.user_role,
      'SCR'::public.user_role
    )
  );

DROP POLICY IF EXISTS "transactions_update_managers" ON public.transactions;
CREATE POLICY "transactions_update_managers"
  ON public.transactions FOR UPDATE TO authenticated
  USING ((SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role));

DROP POLICY IF EXISTS "transaction_items_insert_operators" ON public.transaction_items;
CREATE POLICY "transaction_items_insert_operators"
  ON public.transaction_items FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) IN (
      'ADMIN'::public.user_role,
      'WAREHOUSE_MANAGER'::public.user_role,
      'BRANCH_STAFF'::public.user_role,
      'SCR'::public.user_role
    )
  );

DROP POLICY IF EXISTS "transaction_items_update_managers" ON public.transaction_items;
CREATE POLICY "transaction_items_update_managers"
  ON public.transaction_items FOR UPDATE TO authenticated
  USING ((SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role));

DROP POLICY IF EXISTS "transaction_items_delete_managers" ON public.transaction_items;
CREATE POLICY "transaction_items_delete_managers"
  ON public.transaction_items FOR DELETE TO authenticated
  USING ((SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role));

DROP POLICY IF EXISTS "verification_docs_insert_operators" ON public.verification_documents;
CREATE POLICY "verification_docs_insert_operators"
  ON public.verification_documents FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_user_approved())
    AND (SELECT public.get_user_role()) IN (
      'ADMIN'::public.user_role,
      'WAREHOUSE_MANAGER'::public.user_role,
      'BRANCH_STAFF'::public.user_role,
      'SCR'::public.user_role
    )
  );

DO $$
BEGIN
  IF to_regclass('public.audit_log') IS NOT NULL THEN
    DROP POLICY IF EXISTS "audit_log_select_approved_admin" ON public.audit_log;
    CREATE POLICY "audit_log_select_approved_admin"
      ON public.audit_log FOR SELECT TO authenticated
      USING (
        (SELECT public.is_user_approved())
        AND (SELECT public.get_user_role()) = 'ADMIN'::public.user_role
      );
  END IF;
END $$;

-- 2D. SHS, Ground Zero, Wallet & Claims tables (InitPlan wrapped)
DO $$
DECLARE
  hq_only_tables text[] := ARRAY[
    'shs_staff_roster',
    'shs_transfers',
    'shs_transfer_items',
    'shs_sales',
    'shs_aftersales_records',
    'shs_snapshots',
    'ground_zero_unclaimed',
    'ground_zero_verifications',
    'ground_zero_serial_alerts',
    'transaction_accessory_items'
  ];
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY hq_only_tables LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_select_approved_hq', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT public.is_user_approved()) AND (SELECT public.get_user_role()) IN (''ADMIN''::public.user_role, ''WAREHOUSE_MANAGER''::public.user_role, ''BRANCH_STAFF''::public.user_role, ''VIEWER''::public.user_role))',
        tbl || '_select_approved_hq',
        tbl
      );
    END IF;
  END LOOP;

  IF to_regclass('public.shs_sync_state') IS NOT NULL THEN
    DROP POLICY IF EXISTS "shs_sync_state_select_admin" ON public.shs_sync_state;
    CREATE POLICY "shs_sync_state_select_admin"
      ON public.shs_sync_state FOR SELECT TO authenticated
      USING ((SELECT public.is_user_approved()) AND (SELECT public.get_user_role()) = 'ADMIN'::public.user_role);
  END IF;

  IF to_regclass('public.ground_zero_config') IS NOT NULL THEN
    DROP POLICY IF EXISTS "ground_zero_config_select_approved" ON public.ground_zero_config;
    CREATE POLICY "ground_zero_config_select_approved"
      ON public.ground_zero_config FOR SELECT TO authenticated
      USING ((SELECT public.is_user_approved()));
  END IF;

  FOREACH tbl IN ARRAY ARRAY['ground_zero_baseline', 'staff_wallet_movements'] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_select_scoped', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT public.is_user_approved()) AND ((SELECT public.get_user_role()) IN (''ADMIN''::public.user_role, ''WAREHOUSE_MANAGER''::public.user_role, ''BRANCH_STAFF''::public.user_role, ''VIEWER''::public.user_role) OR ((SELECT public.get_user_role()) = ''SCR''::public.user_role AND lower(trim(branch)) = lower(trim(COALESCE((SELECT public.get_user_location_name()), ''''))))))',
        tbl || '_select_scoped',
        tbl
      );
    END IF;
  END LOOP;

  IF to_regclass('public.branch_pending_claims') IS NOT NULL THEN
    DROP POLICY IF EXISTS "branch_pending_claims_select_scoped" ON public.branch_pending_claims;
    CREATE POLICY "branch_pending_claims_select_scoped"
      ON public.branch_pending_claims FOR SELECT TO authenticated
      USING (
        (SELECT public.is_user_approved())
        AND (
          (SELECT public.get_user_role()) IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role, 'BRANCH_STAFF'::public.user_role, 'VIEWER'::public.user_role)
          OR (
            (SELECT public.get_user_role()) = 'SCR'::public.user_role
            AND (SELECT public.get_user_location_id()) IS NOT NULL
            AND (
              from_location_id = (SELECT public.get_user_location_id())
              OR to_location_id = (SELECT public.get_user_location_id())
            )
          )
        )
      );
  END IF;
END $$;

-- ============================================================
-- 3. LIGHTWEIGHT OUTBOUND SHIPMENTS OVERVIEW VIEW
--    (Replaces 1.2 MB browser nested query with ~35 KB aggregated rows)
-- ============================================================

CREATE OR REPLACE VIEW public.outbound_shipments_overview AS
SELECT
  t.id,
  t.tracking_number,
  t.route,
  t.created_at,
  t.verified,
  t.notes,
  t.customer_name,
  t.sales_manager,
  COALESCE(t.is_donation, false) AS is_donation,
  t.donation_program,
  t.total_units_ordered,
  fl.name AS from_name,
  tl.name AS to_name,
  pr.full_name AS user_name,
  COALESCE(agg.item_count, 0)::int AS item_count,
  COALESCE(agg.first_sku, '') AS sku,
  COALESCE(agg.first_model_name, '') AS model_name,
  COALESCE(agg.has_power_station, false) AS has_power_station,
  COALESCE(agg.has_shs, false) AS has_shs,
  COALESCE(agg.has_accessories, false) AS has_accessories,
  COALESCE(agg.categories_present, ARRAY[]::text[]) AS categories_present
FROM public.transactions t
LEFT JOIN public.locations fl ON fl.id = t.from_location_id
LEFT JOIN public.locations tl ON tl.id = t.to_location_id
LEFT JOIN public.profiles pr ON pr.id = t.user_id
LEFT JOIN LATERAL (
  SELECT
    COUNT(*)::int AS item_count,
    MIN(iu.sku) AS first_sku,
    MIN(p.model_name) AS first_model_name,
    BOOL_OR(p.category_badge = 'POWER_STATION') AS has_power_station,
    BOOL_OR(p.category_badge = 'SHS') AS has_shs,
    BOOL_OR(p.category_badge = 'ACCESSORIES') AS has_accessories,
    ARRAY_REMOVE(ARRAY_AGG(DISTINCT COALESCE(p.category_badge::text, 'OTHER')), NULL) AS categories_present
  FROM public.transaction_items ti
  LEFT JOIN public.inventory_units iu ON iu.serial_number = ti.serial_number
  LEFT JOIN public.products p ON p.sku = iu.sku
  WHERE ti.transaction_id = t.id
) agg ON true
WHERE t.type = 'OUTBOUND'::public.transaction_type;

ALTER VIEW public.outbound_shipments_overview SET (security_invoker = true);

REVOKE ALL ON public.outbound_shipments_overview FROM PUBLIC, anon;
GRANT SELECT ON public.outbound_shipments_overview TO authenticated, service_role;

-- Refresh planner statistics so PostgreSQL immediately uses the new indexes
ANALYZE public.inventory_units;
ANALYZE public.transactions;
ANALYZE public.transaction_items;
