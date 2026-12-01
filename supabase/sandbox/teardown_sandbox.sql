-- ============================================================
-- PSMI System — Live Black-Box Sandbox TEARDOWN (1-Click Cleanup)
-- ============================================================
-- Run in Supabase SQL Editor after finishing live testing.
-- Removes all SANDBOX-* units, test transactions, claims,
-- wallet movements, and both Sandbox Branch A & B locations.
-- ============================================================

DO $$
DECLARE
  v_sandbox_loc_ids UUID[];
BEGIN
  SELECT array_agg(id) INTO v_sandbox_loc_ids
  FROM public.locations
  WHERE name IN ('Sandbox Branch A', 'Sandbox Branch B');

  -- 1. Unassign any test user profiles from sandbox locations
  IF v_sandbox_loc_ids IS NOT NULL THEN
    UPDATE public.profiles
    SET location_id = NULL
    WHERE location_id = ANY(v_sandbox_loc_ids);
  END IF;

  -- 2. Delete sandbox wallet movements
  DELETE FROM public.staff_wallet_movements
  WHERE serial_number LIKE 'SANDBOX-%'
     OR branch IN ('Sandbox Branch A', 'Sandbox Branch B');

  -- 3. Delete sandbox pending claims
  DELETE FROM public.branch_pending_claims
  WHERE serial_number LIKE 'SANDBOX-%'
     OR (v_sandbox_loc_ids IS NOT NULL AND (
       from_location_id = ANY(v_sandbox_loc_ids)
       OR to_location_id = ANY(v_sandbox_loc_ids)
     ));

  -- 4. Delete sandbox transactions (cascades to transaction_items & transaction_accessory_items)
  DELETE FROM public.transactions
  WHERE id IN (
    SELECT DISTINCT transaction_id
    FROM public.transaction_items
    WHERE serial_number LIKE 'SANDBOX-%'
  )
  OR (v_sandbox_loc_ids IS NOT NULL AND (
    from_location_id = ANY(v_sandbox_loc_ids)
    OR to_location_id = ANY(v_sandbox_loc_ids)
  ));

  -- 5. Delete dummy serialized units
  DELETE FROM public.inventory_units
  WHERE serial_number LIKE 'SANDBOX-%';

  -- 6. Delete temporary sandbox branches
  IF v_sandbox_loc_ids IS NOT NULL THEN
    DELETE FROM public.locations
    WHERE id = ANY(v_sandbox_loc_ids);
  END IF;
END $$;
