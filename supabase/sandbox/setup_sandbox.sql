-- ============================================================
-- PSMI System — Live Black-Box Sandbox SETUP
-- ============================================================
-- Run in Supabase SQL Editor to create 2 isolated test branches
-- and 5 dummy serialized units (SANDBOX-P150-001..005).
-- Zero real branches or real inventory units are touched.
-- ============================================================

-- 1. Create 2 temporary sandbox branches
INSERT INTO public.locations (name, type)
SELECT v.name, 'BRANCH'
FROM (VALUES ('Sandbox Branch A'), ('Sandbox Branch B')) AS v(name)
WHERE NOT EXISTS (
  SELECT 1 FROM public.locations l WHERE l.name = v.name
);

-- 2. Seed 5 dummy serialized units under an existing serialized SKU
--    - SANDBOX-P150-001 -> Main Warehouse (for HQ -> Branch A test)
--    - SANDBOX-P150-002..005 -> Sandbox Branch A (for Branch A -> B, Claims & Repossession tests)
DO $$
DECLARE
  v_sku TEXT;
  v_hq_id UUID;
  v_branch_a_id UUID;
BEGIN
  SELECT sku INTO v_sku
  FROM public.products
  WHERE is_serialized = TRUE
  ORDER BY sku
  LIMIT 1;

  SELECT id INTO v_hq_id
  FROM public.locations
  WHERE type = 'WAREHOUSE'
  ORDER BY name
  LIMIT 1;

  SELECT id INTO v_branch_a_id
  FROM public.locations
  WHERE name = 'Sandbox Branch A'
  LIMIT 1;

  IF v_sku IS NULL OR v_branch_a_id IS NULL THEN
    RAISE EXCEPTION 'Missing serialized product SKU or Sandbox Branch A';
  END IF;

  -- Unit 1 at HQ Warehouse (for HQ -> Sandbox Branch A test)
  IF v_hq_id IS NOT NULL THEN
    INSERT INTO public.inventory_units (serial_number, sku, status, location_id)
    VALUES ('SANDBOX-P150-001', v_sku, 'IN_WAREHOUSE', v_hq_id)
    ON CONFLICT (serial_number) DO UPDATE
      SET status = 'IN_WAREHOUSE', location_id = v_hq_id, updated_at = now();
  END IF;

  -- Units 2..5 at Sandbox Branch A
  INSERT INTO public.inventory_units (serial_number, sku, status, location_id)
  VALUES
    ('SANDBOX-P150-002', v_sku, 'IN_BRANCH', v_branch_a_id),
    ('SANDBOX-P150-003', v_sku, 'IN_BRANCH', v_branch_a_id),
    ('SANDBOX-P150-004', v_sku, 'IN_BRANCH', v_branch_a_id),
    ('SANDBOX-P150-005', v_sku, 'IN_BRANCH', v_branch_a_id)
  ON CONFLICT (serial_number) DO UPDATE
    SET status = 'IN_BRANCH', location_id = v_branch_a_id, updated_at = now();
END $$;
