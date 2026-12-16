-- ============================================================
-- PSMI System — Historical PV225W Reconciliation (501 -> 459)
-- ============================================================
-- Moves 42 oldest FIFO `PV225W` units from Main Warehouse
-- (`IN_WAREHOUSE`) to `IN_BRANCH` via a single verified
-- OUTBOUND (TB) reconciliation transaction so Main Warehouse
-- `PV225W` matches the physical shelf count of 459 exactly
-- (459 Warehouse + 42 Sent to Branches + 16 HQ Sold = 517).
--
-- 100% Idempotent: safe to re-run (guards prevent double run).
-- Touches ZERO SHS tables (`shs_sales`, `crm_live_custody_v1`,
-- `staff_wallet_movements`, `ground_zero_baseline`).
-- ============================================================

DO $$
DECLARE
  v_main_wh_id UUID;
  v_dest_branch_id UUID;
  v_admin_id UUID;
  v_txn_id UUID;
  v_pv_sns TEXT[];
  v_note CONSTANT TEXT := 'AC180 Historical PV225W Reconciliation (42 x PV225W dispatched to branches)';
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.transactions
    WHERE type = 'OUTBOUND'::public.transaction_type
      AND route = 'TB'::public.outbound_route
      AND notes = v_note
  ) THEN
    RAISE NOTICE 'PV225W reconciliation already applied — skipping.';
    RETURN;
  END IF;

  SELECT id INTO v_main_wh_id
  FROM public.locations
  WHERE LOWER(TRIM(name)) = 'main warehouse' OR type = 'WAREHOUSE'
  ORDER BY CASE WHEN LOWER(TRIM(name)) = 'main warehouse' THEN 0 ELSE 1 END
  LIMIT 1;

  SELECT id INTO v_dest_branch_id
  FROM public.locations
  WHERE LOWER(TRIM(name)) = 'lagos hq' OR type = 'BRANCH'
  ORDER BY CASE WHEN LOWER(TRIM(name)) = 'lagos hq' THEN 0 ELSE 1 END
  LIMIT 1;

  SELECT id INTO v_admin_id
  FROM public.profiles
  WHERE role = 'ADMIN'::public.user_role
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_main_wh_id IS NULL OR v_dest_branch_id IS NULL OR v_admin_id IS NULL THEN
    RAISE EXCEPTION 'Required Main Warehouse, Branch location, or ADMIN profile not found.';
  END IF;

  SELECT ARRAY(
    SELECT iu.serial_number
    FROM public.inventory_units iu
    WHERE iu.location_id = v_main_wh_id
      AND iu.sku = 'PV225W'
      AND iu.status = 'IN_WAREHOUSE'::public.unit_status
    ORDER BY iu.upload_date ASC, iu.serial_number ASC
    LIMIT 42
  ) INTO v_pv_sns;

  IF COALESCE(array_length(v_pv_sns, 1), 0) < 42 THEN
    RAISE EXCEPTION 'Expected at least 42 IN_WAREHOUSE PV225W units, found %.', COALESCE(array_length(v_pv_sns, 1), 0);
  END IF;

  UPDATE public.inventory_units
  SET status = 'IN_BRANCH'::public.unit_status,
      location_id = v_dest_branch_id,
      updated_at = NOW()
  WHERE serial_number = ANY(v_pv_sns);

  INSERT INTO public.transactions (
    type, route, from_location_id, to_location_id, user_id, notes, verified, created_at
  )
  VALUES (
    'OUTBOUND'::public.transaction_type,
    'TB'::public.outbound_route,
    v_main_wh_id,
    v_dest_branch_id,
    v_admin_id,
    v_note,
    true,
    NOW()
  )
  RETURNING id INTO v_txn_id;

  INSERT INTO public.transaction_items (transaction_id, serial_number, sale_price)
  SELECT v_txn_id, unnest(v_pv_sns), NULL;

  RAISE NOTICE 'Reconciled 42 x PV225W (Main Warehouse now matches 459 physical count).';
END $$;

ANALYZE public.inventory_units;
ANALYZE public.transactions;
ANALYZE public.transaction_items;
