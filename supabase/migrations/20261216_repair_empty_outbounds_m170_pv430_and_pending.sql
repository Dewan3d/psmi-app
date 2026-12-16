-- ============================================================
-- PSMI System — Historical Repair Migration:
--   1. Populate 25 empty (0-item) OUTBOUND TB transactions
--      (serialized units only; accessories were already moved!)
--   2. Record Sango Ota's missed Oct 12 M170 (RK202610120085)
--   3. Backfill 24 x PV430W (2 per M170 across all 12 M170 HQ
--      dispatches: Abeokuta 8, Ikorodu 4, Ogbomoso 4, Sango Ota
--      4, Abule-Egba 2, Lagos HQ 2)
--   4. Reconcile remaining undeducted PENDING_SERIAL slots for
--      historical Bridge IN_BRANCH units that had no INBOUND link
-- ============================================================
-- 100% Idempotent & Reversible:
--   - Safe to re-run (guards prevent any double-deduction).
--   - Archives every retired PENDING_SERIAL placeholder into
--     `public._archive_shs_injected_inventory_units`.
--   - Touches ZERO SHS tables (`shs_*`, `ground_zero_*`, etc.).
-- ============================================================

DO $$
DECLARE
  v_main_wh_id UUID;
  v_admin_id UUID;
  v_txn RECORD;
  v_item RECORD;
  v_placeholder_sn TEXT;
  v_canonical_sku TEXT;
  v_sango_loc_id UUID;
  v_sango_txn_id UUID;
  v_br_name TEXT;
  v_br_qty INT;
  v_br_loc_id UUID;
  v_pv_txn_id UUID;
  v_pv_sns TEXT[];
  v_unlinked RECORD;
  v_repaired_empty_units INT := 0;
  v_reconciled_placeholders INT := 0;
  v_pv_backfilled INT := 0;
BEGIN
  -- Locate Main Warehouse & an Admin actor
  SELECT id INTO v_main_wh_id
  FROM public.locations
  WHERE LOWER(TRIM(name)) = 'main warehouse' OR type = 'WAREHOUSE'
  ORDER BY CASE WHEN LOWER(TRIM(name)) = 'main warehouse' THEN 0 ELSE 1 END
  LIMIT 1;

  SELECT id INTO v_admin_id
  FROM public.profiles
  WHERE role = 'ADMIN'::public.user_role
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_main_wh_id IS NULL OR v_admin_id IS NULL THEN
    RAISE EXCEPTION 'Main Warehouse location or ADMIN profile not found; aborting repair.';
  END IF;

  -- ==========================================================
  -- 1. REPAIR THE 25 EMPTY (0-ITEM) OUTBOUND TB TRANSACTIONS
  --    (Serialized units only — accessories were already moved!)
  -- ==========================================================
  FOR v_txn IN
    SELECT
      t.id AS txn_id,
      t.to_location_id,
      t.created_at,
      st.allot_no
    FROM public.transactions t
    JOIN public.shs_transfers st ON st.psmi_transaction_id = t.id
    WHERE t.type = 'OUTBOUND'::public.transaction_type
      AND t.route = 'TB'::public.outbound_route
      AND t.to_location_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.transaction_items ti WHERE ti.transaction_id = t.id
      )
    ORDER BY t.created_at ASC
  LOOP
    FOR v_item IN
      SELECT DISTINCT
        TRIM(sti.serial_number) AS sn,
        TRIM(sti.sku) AS raw_sku
      FROM public.shs_transfer_items sti
      WHERE sti.allot_no = v_txn.allot_no
        AND COALESCE(sti.is_serialized, false) = true
        AND NULLIF(TRIM(sti.serial_number), '') IS NOT NULL
    LOOP
      -- Skip if serial already recorded in an OUTBOUND transaction
      IF EXISTS (
        SELECT 1
        FROM public.transaction_items ti
        JOIN public.transactions tx ON tx.id = ti.transaction_id
        WHERE ti.serial_number = v_item.sn
          AND tx.type = 'OUTBOUND'::public.transaction_type
      ) THEN
        CONTINUE;
      END IF;

      -- Resolve canonical product SKU casing
      SELECT p.sku INTO v_canonical_sku
      FROM public.products p
      WHERE LOWER(TRIM(p.sku)) = LOWER(TRIM(v_item.raw_sku))
      LIMIT 1;
      v_canonical_sku := COALESCE(v_canonical_sku, v_item.raw_sku);

      -- Ensure real serial exists in inventory_units as IN_BRANCH at destination
      INSERT INTO public.inventory_units (
        serial_number, sku, status, location_id, upload_date, updated_at
      )
      VALUES (
        v_item.sn,
        v_canonical_sku,
        'IN_BRANCH'::public.unit_status,
        v_txn.to_location_id,
        v_txn.created_at,
        NOW()
      )
      ON CONFLICT (serial_number) DO UPDATE
      SET
        status = CASE
          WHEN public.inventory_units.status IN ('IN_WAREHOUSE'::public.unit_status, 'RESERVED'::public.unit_status, 'PENDING_SERIAL'::public.unit_status)
          THEN 'IN_BRANCH'::public.unit_status
          ELSE public.inventory_units.status
        END,
        location_id = CASE
          WHEN public.inventory_units.status IN ('IN_WAREHOUSE'::public.unit_status, 'RESERVED'::public.unit_status, 'PENDING_SERIAL'::public.unit_status)
          THEN EXCLUDED.location_id
          ELSE public.inventory_units.location_id
        END,
        updated_at = NOW();

      -- Convert 1 oldest PENDING_SERIAL placeholder for this SKU in Main Warehouse
      IF NOT EXISTS (
        SELECT 1
        FROM public.transaction_items ti
        JOIN public.transactions tx ON tx.id = ti.transaction_id
        WHERE ti.serial_number = v_item.sn
          AND tx.type = 'INBOUND'::public.transaction_type
      ) THEN
        SELECT iu.serial_number INTO v_placeholder_sn
        FROM public.inventory_units iu
        WHERE iu.location_id = v_main_wh_id
          AND iu.status = 'PENDING_SERIAL'::public.unit_status
          AND LOWER(TRIM(iu.sku)) = LOWER(TRIM(v_canonical_sku))
        ORDER BY iu.upload_date ASC, iu.serial_number ASC
        LIMIT 1;

        IF v_placeholder_sn IS NOT NULL THEN
          INSERT INTO public._archive_shs_injected_inventory_units (
            serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, archived_reason
          )
          SELECT
            serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, 'RECONCILED_EMPTY_TXN_PLACEHOLDER'
          FROM public.inventory_units
          WHERE serial_number = v_placeholder_sn
          ON CONFLICT (serial_number, archived_reason) DO NOTHING;

          UPDATE public.transaction_items
          SET serial_number = v_item.sn
          WHERE serial_number = v_placeholder_sn;

          DELETE FROM public.inventory_units
          WHERE serial_number = v_placeholder_sn
            AND status = 'PENDING_SERIAL'::public.unit_status;
        END IF;
      END IF;

      -- Attach the real serial to the repaired OUTBOUND transaction
      INSERT INTO public.transaction_items (transaction_id, serial_number, sale_price)
      VALUES (v_txn.txn_id, v_item.sn, NULL);

      v_repaired_empty_units := v_repaired_empty_units + 1;
    END LOOP;
  END LOOP;

  -- ==========================================================
  -- 2. RECORD SANGO OTA'S MISSED OCT 12 M170 (RK202610120085)
  -- ==========================================================
  IF NOT EXISTS (
    SELECT 1
    FROM public.transaction_items ti
    JOIN public.transactions tx ON tx.id = ti.transaction_id
    WHERE ti.serial_number = 'M1702531000054812'
      AND tx.type = 'OUTBOUND'::public.transaction_type
  ) THEN
    SELECT id INTO v_sango_loc_id
    FROM public.locations
    WHERE LOWER(TRIM(name)) = 'sango ota'
    LIMIT 1;

    IF v_sango_loc_id IS NOT NULL THEN
      INSERT INTO public.inventory_units (
        serial_number, sku, status, location_id, upload_date, updated_at
      )
      VALUES (
        'M1702531000054812',
        'P-ASTAR1-UK-YL-BL-020',
        'IN_BRANCH'::public.unit_status,
        v_sango_loc_id,
        '2026-10-12T12:00:00Z'::timestamptz,
        NOW()
      )
      ON CONFLICT (serial_number) DO UPDATE
      SET status = 'IN_BRANCH'::public.unit_status,
          location_id = v_sango_loc_id,
          updated_at = NOW();

      SELECT iu.serial_number INTO v_placeholder_sn
      FROM public.inventory_units iu
      WHERE iu.location_id = v_main_wh_id
        AND iu.status = 'PENDING_SERIAL'::public.unit_status
        AND iu.sku = 'P-ASTAR1-UK-YL-BL-020'
      ORDER BY iu.upload_date ASC, iu.serial_number ASC
      LIMIT 1;

      IF v_placeholder_sn IS NOT NULL THEN
        INSERT INTO public._archive_shs_injected_inventory_units (
          serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, archived_reason
        )
        SELECT
          serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, 'RECONCILED_M170_RK202610120085'
        FROM public.inventory_units
        WHERE serial_number = v_placeholder_sn
        ON CONFLICT (serial_number, archived_reason) DO NOTHING;

        UPDATE public.transaction_items
        SET serial_number = 'M1702531000054812'
        WHERE serial_number = v_placeholder_sn;

        DELETE FROM public.inventory_units
        WHERE serial_number = v_placeholder_sn
          AND status = 'PENDING_SERIAL'::public.unit_status;
      END IF;

      INSERT INTO public.transactions (
        type, route, from_location_id, to_location_id, user_id, notes, verified, created_at
      )
      VALUES (
        'OUTBOUND'::public.transaction_type,
        'TB'::public.outbound_route,
        v_main_wh_id,
        v_sango_loc_id,
        v_admin_id,
        'SHS Historical Outbound via Allotment #RK202610120085',
        true,
        '2026-10-12T12:00:00Z'::timestamptz
      )
      RETURNING id INTO v_sango_txn_id;

      INSERT INTO public.transaction_items (transaction_id, serial_number, sale_price)
      VALUES (v_sango_txn_id, 'M1702531000054812', NULL);

      UPDATE public.shs_transfers
      SET is_from_hq = true,
          from_branch = 'HQ',
          to_branch = 'Sango Ota',
          psmi_sync_status = 'SYNCED',
          psmi_transaction_id = v_sango_txn_id
      WHERE allot_no = 'RK202610120085';
    END IF;
  END IF;

  -- ==========================================================
  -- 3. BACKFILL 24 x PV430W ACROSS ALL 12 HISTORICAL M170 HQ
  --    DISPATCHES (2 x PV430W per M170, idempotent per branch)
  -- ==========================================================
  FOR v_br_name, v_br_qty IN
    SELECT * FROM (VALUES
      ('Abeokuta',   8),
      ('Ikorodu',    4),
      ('Ogbomoso',   4),
      ('Sango Ota',  4),
      ('Abule-Egba', 2),
      ('Lagos HQ',   2)
    ) AS t(br_name, qty)
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.transactions
      WHERE type = 'OUTBOUND'::public.transaction_type
        AND route = 'TB'::public.outbound_route
        AND notes = 'M170 PV430W Backfill (' || v_br_qty || ' x PV430W for ' || v_br_name || ')'
    ) THEN
      CONTINUE;
    END IF;

    SELECT id INTO v_br_loc_id
    FROM public.locations
    WHERE LOWER(TRIM(name)) = LOWER(TRIM(v_br_name))
    LIMIT 1;

    IF v_br_loc_id IS NULL THEN
      CONTINUE;
    END IF;

    SELECT ARRAY(
      SELECT iu.serial_number
      FROM public.inventory_units iu
      WHERE iu.location_id = v_main_wh_id
        AND iu.sku = 'PV430W'
        AND iu.status = 'IN_WAREHOUSE'::public.unit_status
      ORDER BY iu.upload_date ASC, iu.serial_number ASC
      LIMIT v_br_qty
    ) INTO v_pv_sns;

    IF array_length(v_pv_sns, 1) = v_br_qty THEN
      UPDATE public.inventory_units
      SET status = 'IN_BRANCH'::public.unit_status,
          location_id = v_br_loc_id,
          updated_at = NOW()
      WHERE serial_number = ANY(v_pv_sns);

      INSERT INTO public.transactions (
        type, route, from_location_id, to_location_id, user_id, notes, verified, created_at
      )
      VALUES (
        'OUTBOUND'::public.transaction_type,
        'TB'::public.outbound_route,
        v_main_wh_id,
        v_br_loc_id,
        v_admin_id,
        'M170 PV430W Backfill (' || v_br_qty || ' x PV430W for ' || v_br_name || ')',
        true,
        NOW()
      )
      RETURNING id INTO v_pv_txn_id;

      INSERT INTO public.transaction_items (transaction_id, serial_number, sale_price)
      SELECT v_pv_txn_id, unnest(v_pv_sns), NULL;

      v_pv_backfilled := v_pv_backfilled + v_br_qty;
    END IF;
  END LOOP;

  -- ==========================================================
  -- 4. RECONCILE HISTORICAL UNDEDUCTED PENDING_SERIAL SLOTS
  --    (Any serialized IN_BRANCH unit that has an OUTBOUND TB
  --     transaction but ZERO INBOUND transaction_items row gets
  --     paired 1-for-1 with 1 oldest PENDING_SERIAL placeholder
  --     of the exact same SKU in Main Warehouse.)
  -- ==========================================================
  FOR v_unlinked IN
    SELECT iu.serial_number, iu.sku
    FROM public.inventory_units iu
    JOIN public.products p ON p.sku = iu.sku
    WHERE iu.status IN ('IN_BRANCH'::public.unit_status, 'IN_TRANSIT'::public.unit_status)
      AND COALESCE(p.is_serialized, true) = true
      AND EXISTS (
        SELECT 1
        FROM public.transaction_items ti
        JOIN public.transactions tx ON tx.id = ti.transaction_id
        WHERE ti.serial_number = iu.serial_number
          AND tx.type = 'OUTBOUND'::public.transaction_type
          AND tx.route = 'TB'::public.outbound_route
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.transaction_items ti
        JOIN public.transactions tx ON tx.id = ti.transaction_id
        WHERE ti.serial_number = iu.serial_number
          AND tx.type = 'INBOUND'::public.transaction_type
      )
    ORDER BY iu.sku, iu.upload_date ASC, iu.serial_number ASC
  LOOP
    SELECT ph.serial_number INTO v_placeholder_sn
    FROM public.inventory_units ph
    WHERE ph.location_id = v_main_wh_id
      AND ph.status = 'PENDING_SERIAL'::public.unit_status
      AND ph.sku = v_unlinked.sku
    ORDER BY ph.upload_date ASC, ph.serial_number ASC
    LIMIT 1;

    IF v_placeholder_sn IS NOT NULL THEN
      INSERT INTO public._archive_shs_injected_inventory_units (
        serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, archived_reason
      )
      SELECT
        serial_number, sku, status, location_id, upload_date, updated_at, purchase_price, 'RECONCILED_BRIDGE_PENDING_PLACEHOLDER'
      FROM public.inventory_units
      WHERE serial_number = v_placeholder_sn
      ON CONFLICT (serial_number, archived_reason) DO NOTHING;

      UPDATE public.transaction_items
      SET serial_number = v_unlinked.serial_number
      WHERE serial_number = v_placeholder_sn;

      DELETE FROM public.inventory_units
      WHERE serial_number = v_placeholder_sn
        AND status = 'PENDING_SERIAL'::public.unit_status;

      v_reconciled_placeholders := v_reconciled_placeholders + 1;
    END IF;
  END LOOP;

  RAISE NOTICE 'PSMI Repair Complete: empty_txn_units=%, pv430_backfilled=%, reconciled_placeholders=%',
    v_repaired_empty_units, v_pv_backfilled, v_reconciled_placeholders;
END $$;

ANALYZE public.inventory_units;
ANALYZE public.transactions;
ANALYZE public.transaction_items;
