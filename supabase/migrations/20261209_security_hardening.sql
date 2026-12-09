-- ============================================================
-- PSMI System — Comprehensive Security Hardening Migration
-- ============================================================
-- Run this ONCE in Supabase Dashboard -> SQL Editor AFTER the
-- corresponding PSMI app code has been deployed to Vercel.
--
-- Safe & Idempotent:
-- - Does NOT delete or alter any inventory, sales, transfer,
--   Ground Zero, wallet, or user account data.
-- - Preserves full service_role access for Server Actions and
--   automated CRM sync endpoints.
-- - Preserves all everyday workflows for approved ADMIN,
--   WAREHOUSE_MANAGER, BRANCH_STAFF, VIEWER, and SCR users.
-- ============================================================

-- ============================================================
-- 1. HARDEN HELPER FUNCTIONS (SET search_path = '')
-- ============================================================

CREATE OR REPLACE FUNCTION public.get_user_role()
RETURNS public.user_role
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.get_user_location_id()
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT location_id FROM public.profiles WHERE id = auth.uid();
$$;

-- Returns true iff the authenticated caller's profile exists and is approved
-- (NULL defaults to true for legacy pre-approval profiles, matching app logic).
CREATE OR REPLACE FUNCTION public.is_user_approved()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT COALESCE(p.is_approved, true) FROM public.profiles p WHERE p.id = auth.uid()),
    false
  );
$$;

-- Returns the normalized branch/location name assigned to the caller (if any).
CREATE OR REPLACE FUNCTION public.get_user_location_name()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT l.name
  FROM public.profiles p
  JOIN public.locations l ON l.id = p.location_id
  WHERE p.id = auth.uid();
$$;

REVOKE ALL ON FUNCTION public.get_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_user_location_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_user_approved() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_user_location_name() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_user_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_location_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_user_approved() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_location_name() TO authenticated, service_role;

-- Harden log_audit trigger function with empty search_path
CREATE OR REPLACE FUNCTION public.log_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  rec_id text;
  actor_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    rec_id := COALESCE(NEW.sku::text, OLD.sku::text);
  ELSIF TG_TABLE_NAME = 'inventory_units' THEN
    rec_id := COALESCE(NEW.serial_number::text, OLD.serial_number::text);
  ELSE
    rec_id := COALESCE(NEW.id::text, OLD.id::text);
  END IF;

  BEGIN
    actor_id := COALESCE(
      NULLIF(current_setting('app.current_user_id', true), '')::uuid,
      auth.uid()
    );
  EXCEPTION WHEN OTHERS THEN
    actor_id := NULL;
  END;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.audit_log (table_name, record_id, action, old_data, new_data, user_id)
    VALUES (TG_TABLE_NAME, rec_id, 'INSERT', NULL, to_jsonb(NEW), actor_id);
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO public.audit_log (table_name, record_id, action, old_data, new_data, user_id)
    VALUES (TG_TABLE_NAME, rec_id, 'UPDATE', to_jsonb(OLD), to_jsonb(NEW), actor_id);
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.audit_log (table_name, record_id, action, old_data, new_data, user_id)
    VALUES (TG_TABLE_NAME, rec_id, 'DELETE', to_jsonb(OLD), NULL, actor_id);
    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

-- ============================================================
-- 2. PREVENT SELF-PRIVILEGE ESCALATION ON PROFILES & SIGNUP
-- ============================================================

-- Always default self-registered accounts to VIEWER + is_approved = false.
-- Never trust client-supplied raw_user_meta_data->>'is_approved' or role!
-- (Admin invites immediately upsert role + is_approved = true via service_role.)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, role, is_approved, email)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''), 'New User'),
    'VIEWER'::public.user_role,
    false,
    NEW.email
  )
  ON CONFLICT (id) DO UPDATE
  SET
    full_name = EXCLUDED.full_name,
    email = COALESCE(EXCLUDED.email, public.profiles.email);
  RETURN NEW;
END;
$$;

-- Defense-in-depth trigger blocking non-admin / non-service-role users from
-- modifying role, is_approved, location_id, or email on public.profiles.
CREATE OR REPLACE FUNCTION public.protect_profile_sensitive_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  is_privileged boolean;
BEGIN
  IF (
    NEW.role IS DISTINCT FROM OLD.role
    OR NEW.is_approved IS DISTINCT FROM OLD.is_approved
    OR NEW.location_id IS DISTINCT FROM OLD.location_id
    OR NEW.email IS DISTINCT FROM OLD.email
  ) THEN
    is_privileged := (
      COALESCE(auth.role(), '') = 'service_role'
      OR current_user IN ('postgres', 'supabase_admin', 'service_role')
      OR (public.is_user_approved() AND public.get_user_role() = 'ADMIN'::public.user_role)
    );

    IF NOT is_privileged THEN
      RAISE EXCEPTION 'Forbidden: only administrators may modify role, approval status, location, or email.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_sensitive_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_sensitive_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_sensitive_columns();

-- Tighten profiles RLS policies
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Drop direct client INSERT policy (profiles are created only by handle_new_user trigger or service_role)
DROP POLICY IF EXISTS "profiles_insert_self" ON public.profiles;
DROP POLICY IF EXISTS "Allow profile insert on signup" ON public.profiles;

-- Users can always read their own profile (even while pending approval),
-- and approved users can read profiles (needed for displaying creator names in UI).
DROP POLICY IF EXISTS "profiles_select_all" ON public.profiles;
CREATE POLICY "profiles_select_approved_or_self"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR public.is_user_approved()
  );

-- Users can only update their own non-sensitive fields (full_name);
-- Uses SECURITY DEFINER helpers (avoiding self-referential RLS recursion),
-- backed by trg_protect_profile_sensitive_columns for exact column immutability.
DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (
    id = (SELECT auth.uid())
    AND role = public.get_user_role()
    AND COALESCE(is_approved, true) = public.is_user_approved()
    AND location_id IS NOT DISTINCT FROM public.get_user_location_id()
  );

DROP POLICY IF EXISTS "profiles_update_admin" ON public.profiles;
CREATE POLICY "profiles_update_admin"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (public.is_user_approved() AND public.get_user_role() = 'ADMIN'::public.user_role)
  WITH CHECK (public.is_user_approved() AND public.get_user_role() = 'ADMIN'::public.user_role);

-- ============================================================
-- 3. LOCK DOWN CRM SECRETS IN public.shs_config (SERVICE-ROLE ONLY)
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.shs_config') IS NOT NULL THEN
    ALTER TABLE public.shs_config ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Allow authenticated full access to shs_config" ON public.shs_config;
    REVOKE ALL ON TABLE public.shs_config FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.shs_config TO service_role;
  END IF;
END $$;

-- ============================================================
-- 4. LOCK DOWN SHS, GROUND ZERO, WALLET & CLAIMS TABLES
--    (No direct authenticated writes; approved / role-scoped reads)
-- ============================================================

DO $$
DECLARE
  pol RECORD;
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
  -- 4A. HQ-read-only tables (ADMIN, WAREHOUSE_MANAGER, BRANCH_STAFF, VIEWER)
  FOREACH tbl IN ARRAY hq_only_tables LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
      FOR pol IN
        SELECT policyname FROM pg_policies
        WHERE schemaname = 'public' AND tablename = tbl
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, tbl);
      END LOOP;

      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', tbl);
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);

      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_user_approved() AND public.get_user_role() IN (''ADMIN''::public.user_role, ''WAREHOUSE_MANAGER''::public.user_role, ''BRANCH_STAFF''::public.user_role, ''VIEWER''::public.user_role))',
        tbl || '_select_approved_hq',
        tbl
      );
    END IF;
  END LOOP;

  -- Revoke sequence usage on shs_transfer_items_id_seq from anon/authenticated
  IF to_regclass('public.shs_transfer_items_id_seq') IS NOT NULL THEN
    REVOKE ALL ON SEQUENCE public.shs_transfer_items_id_seq FROM PUBLIC, anon, authenticated;
    GRANT USAGE, SELECT ON SEQUENCE public.shs_transfer_items_id_seq TO service_role;
  END IF;

  -- 4B. shs_sync_state: Admin-only read, service-role writes
  IF to_regclass('public.shs_sync_state') IS NOT NULL THEN
    ALTER TABLE public.shs_sync_state ENABLE ROW LEVEL SECURITY;
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'shs_sync_state'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.shs_sync_state', pol.policyname);
    END LOOP;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.shs_sync_state FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.shs_sync_state TO authenticated;
    GRANT ALL ON TABLE public.shs_sync_state TO service_role;
    CREATE POLICY "shs_sync_state_select_admin"
      ON public.shs_sync_state FOR SELECT TO authenticated
      USING (public.is_user_approved() AND public.get_user_role() = 'ADMIN'::public.user_role);
  END IF;

  -- 4C. ground_zero_config: approved users read-only, service-role writes
  IF to_regclass('public.ground_zero_config') IS NOT NULL THEN
    ALTER TABLE public.ground_zero_config ENABLE ROW LEVEL SECURITY;
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'ground_zero_config'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.ground_zero_config', pol.policyname);
    END LOOP;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.ground_zero_config FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.ground_zero_config TO authenticated;
    GRANT ALL ON TABLE public.ground_zero_config TO service_role;
    CREATE POLICY "ground_zero_config_select_approved"
      ON public.ground_zero_config FOR SELECT TO authenticated
      USING (public.is_user_approved());
  END IF;

  -- 4D. ground_zero_baseline & staff_wallet_movements: approved HQ read all, SCR read own branch only
  FOREACH tbl IN ARRAY ARRAY['ground_zero_baseline', 'staff_wallet_movements'] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
      FOR pol IN
        SELECT policyname FROM pg_policies
        WHERE schemaname = 'public' AND tablename = tbl
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, tbl);
      END LOOP;
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', tbl);
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_user_approved() AND (public.get_user_role() IN (''ADMIN''::public.user_role, ''WAREHOUSE_MANAGER''::public.user_role, ''BRANCH_STAFF''::public.user_role, ''VIEWER''::public.user_role) OR (public.get_user_role() = ''SCR''::public.user_role AND lower(trim(branch)) = lower(trim(COALESCE(public.get_user_location_name(), ''''))))))',
        tbl || '_select_scoped',
        tbl
      );
    END IF;
  END LOOP;

  -- 4E. branch_pending_claims: approved HQ read all, SCR read own branch claims only
  IF to_regclass('public.branch_pending_claims') IS NOT NULL THEN
    ALTER TABLE public.branch_pending_claims ENABLE ROW LEVEL SECURITY;
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'branch_pending_claims'
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.branch_pending_claims', pol.policyname);
    END LOOP;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.branch_pending_claims FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.branch_pending_claims TO authenticated;
    GRANT ALL ON TABLE public.branch_pending_claims TO service_role;
    CREATE POLICY "branch_pending_claims_select_scoped"
      ON public.branch_pending_claims FOR SELECT TO authenticated
      USING (
        public.is_user_approved()
        AND (
          public.get_user_role() IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role, 'BRANCH_STAFF'::public.user_role, 'VIEWER'::public.user_role)
          OR (
            public.get_user_role() = 'SCR'::public.user_role
            AND public.get_user_location_id() IS NOT NULL
            AND (from_location_id = public.get_user_location_id() OR to_location_id = public.get_user_location_id())
          )
        )
      );
  END IF;
END $$;

-- ============================================================
-- 5. TIGHTEN CORE OPERATIONAL TABLE POLICIES (BLOCK VIEWER WRITES
--    AND UNAPPROVED ACCOUNTS)
-- ============================================================

-- 5A. Restrictive approved-account policy across all core operational tables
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
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_require_approved_user', tbl);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (public.is_user_approved()) WITH CHECK (public.is_user_approved())',
        tbl || '_require_approved_user',
        tbl
      );
    END IF;
  END LOOP;
END $$;

-- 5B. Block VIEWER from inserting into transactions, transaction_items, verification_documents
DROP POLICY IF EXISTS "transactions_insert_all" ON public.transactions;
CREATE POLICY "transactions_insert_operators"
  ON public.transactions FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_user_approved()
    AND public.get_user_role() IN (
      'ADMIN'::public.user_role,
      'WAREHOUSE_MANAGER'::public.user_role,
      'BRANCH_STAFF'::public.user_role,
      'SCR'::public.user_role
    )
  );

DROP POLICY IF EXISTS "transaction_items_insert_all" ON public.transaction_items;
CREATE POLICY "transaction_items_insert_operators"
  ON public.transaction_items FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_user_approved()
    AND public.get_user_role() IN (
      'ADMIN'::public.user_role,
      'WAREHOUSE_MANAGER'::public.user_role,
      'BRANCH_STAFF'::public.user_role,
      'SCR'::public.user_role
    )
  );

DROP POLICY IF EXISTS "verification_docs_insert_all" ON public.verification_documents;
CREATE POLICY "verification_docs_insert_operators"
  ON public.verification_documents FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_user_approved()
    AND public.get_user_role() IN (
      'ADMIN'::public.user_role,
      'WAREHOUSE_MANAGER'::public.user_role,
      'BRANCH_STAFF'::public.user_role,
      'SCR'::public.user_role
    )
  );

-- 5C. Restrict audit_log SELECT to approved ADMIN only
DO $$
BEGIN
  IF to_regclass('public.audit_log') IS NOT NULL THEN
    ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "audit_log_select_admin" ON public.audit_log;
    DROP POLICY IF EXISTS "Admins can read audit_log" ON public.audit_log;
    CREATE POLICY "audit_log_select_approved_admin"
      ON public.audit_log FOR SELECT
      TO authenticated
      USING (public.is_user_approved() AND public.get_user_role() = 'ADMIN'::public.user_role);
  END IF;
END $$;

-- ============================================================
-- 6. HARDEN SECURITY DEFINER SERIAL-ASSIGNMENT RPCs
--    (Role check + SET search_path = '' + REVOKE from PUBLIC/anon)
-- ============================================================

CREATE OR REPLACE FUNCTION public.assign_bulk_serials(
  p_transaction_id uuid,
  p_real_serials text[],
  p_sku_override text DEFAULT NULL
) RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_serial text;
  v_assigned_count int := 0;
  v_pending_count int := 0;
  v_placeholder text;
  v_placeholder_sku text;
  v_placeholder_loc uuid;
  v_final_sku text;
  v_override_model_group text;
  v_original_model_group text;
  v_errors jsonb := '[]'::jsonb;
  v_existing_ti_id uuid;
  v_existing_unit_status public.unit_status;
  v_placeholders text[];
  v_total_pending int;
  i int;
BEGIN
  -- Authorization guard: allow service_role (Server Actions after requireAccess)
  -- or approved ADMIN / WAREHOUSE_MANAGER callers directly.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND current_user NOT IN ('postgres', 'supabase_admin', 'service_role')
     AND NOT (
       public.is_user_approved()
       AND public.get_user_role() IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role)
     )
  THEN
    RETURN json_build_object(
      'assigned', 0,
      'pending_remaining', 0,
      'errors', jsonb_build_array(jsonb_build_object('serial', 'AUTH', 'error', 'Forbidden: requires ADMIN or WAREHOUSE_MANAGER role.'))
    );
  END IF;

  -- 1. Get all pending placeholders for this transaction in order
  SELECT array_agg(serial_number ORDER BY serial_number ASC)
  INTO v_placeholders
  FROM public.transaction_items
  WHERE transaction_id = p_transaction_id
    AND serial_number LIKE 'PENDING-%';

  v_total_pending := COALESCE(array_length(v_placeholders, 1), 0);

  IF v_total_pending = 0 THEN
    RETURN json_build_object(
      'assigned', 0,
      'pending_remaining', 0,
      'errors', jsonb_build_array(jsonb_build_object('serial', 'BATCH', 'error', 'No pending slots remain for this receipt.'))
    );
  END IF;

  IF array_length(p_real_serials, 1) > v_total_pending THEN
    RETURN json_build_object(
      'assigned', 0,
      'pending_remaining', v_total_pending,
      'errors', jsonb_build_array(jsonb_build_object('serial', 'BATCH', 'error', 'You provided ' || array_length(p_real_serials, 1) || ' serial(s), but only ' || v_total_pending || ' pending slot(s) remain.'))
    );
  END IF;

  -- 2. Process each serial number
  FOR i IN 1..array_length(p_real_serials, 1) LOOP
    v_clean_serial := trim(p_real_serials[i]);
    v_placeholder := v_placeholders[v_assigned_count + 1];

    IF v_clean_serial IS NULL OR v_clean_serial = '' THEN
      v_errors := v_errors || jsonb_build_object('serial', COALESCE(p_real_serials[i], ''), 'error', 'Serial number cannot be empty.');
      CONTINUE;
    END IF;

    SELECT id INTO v_existing_ti_id
    FROM public.transaction_items
    WHERE serial_number = v_clean_serial
    LIMIT 1;

    IF v_existing_ti_id IS NOT NULL THEN
      v_errors := v_errors || jsonb_build_object('serial', v_clean_serial, 'error', 'Serial number is already assigned in transaction records.');
      CONTINUE;
    END IF;

    SELECT sku, location_id INTO v_placeholder_sku, v_placeholder_loc
    FROM public.inventory_units
    WHERE serial_number = v_placeholder;

    IF v_placeholder_sku IS NULL THEN
      v_errors := v_errors || jsonb_build_object('serial', v_clean_serial, 'error', 'Pending slot placeholder not found in inventory.');
      CONTINUE;
    END IF;

    v_final_sku := v_placeholder_sku;
    IF p_sku_override IS NOT NULL AND p_sku_override <> '' AND p_sku_override <> v_placeholder_sku THEN
      SELECT model_group INTO v_override_model_group FROM public.products WHERE sku = p_sku_override;
      SELECT model_group INTO v_original_model_group FROM public.products WHERE sku = v_placeholder_sku;
      IF v_override_model_group IS NOT NULL AND v_original_model_group IS NOT NULL AND v_override_model_group = v_original_model_group THEN
        v_final_sku := p_sku_override;
      END IF;
    END IF;

    SELECT status INTO v_existing_unit_status
    FROM public.inventory_units
    WHERE serial_number = v_clean_serial;

    IF v_existing_unit_status IS NOT NULL THEN
      UPDATE public.inventory_units
      SET sku = v_final_sku, location_id = v_placeholder_loc, status = 'IN_WAREHOUSE'::public.unit_status
      WHERE serial_number = v_clean_serial;
    ELSE
      INSERT INTO public.inventory_units (serial_number, sku, location_id, status)
      VALUES (v_clean_serial, v_final_sku, v_placeholder_loc, 'IN_WAREHOUSE'::public.unit_status);
    END IF;

    UPDATE public.transaction_items
    SET serial_number = v_clean_serial
    WHERE transaction_id = p_transaction_id
      AND serial_number = v_placeholder;

    DELETE FROM public.inventory_units
    WHERE serial_number = v_placeholder;

    v_assigned_count := v_assigned_count + 1;
  END LOOP;

  SELECT count(*) INTO v_pending_count
  FROM public.transaction_items
  WHERE transaction_id = p_transaction_id
    AND serial_number LIKE 'PENDING-%';

  RETURN json_build_object(
    'assigned', v_assigned_count,
    'pending_remaining', v_pending_count,
    'errors', v_errors
  );
EXCEPTION WHEN OTHERS THEN
  RETURN json_build_object(
    'assigned', v_assigned_count,
    'pending_remaining', v_total_pending - v_assigned_count,
    'errors', jsonb_build_array(jsonb_build_object('serial', 'BATCH', 'error', SQLERRM))
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_single_serial(
  p_transaction_id uuid,
  p_placeholder_serial text,
  p_real_serial text,
  p_sku_override text DEFAULT NULL
) RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_serial text := trim(p_real_serial);
  v_placeholder_sku text;
  v_placeholder_loc uuid;
  v_final_sku text;
  v_override_model_group text;
  v_original_model_group text;
  v_existing_ti_id uuid;
  v_existing_unit_status public.unit_status;
  v_pending_count int;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND current_user NOT IN ('postgres', 'supabase_admin', 'service_role')
     AND NOT (
       public.is_user_approved()
       AND public.get_user_role() IN ('ADMIN'::public.user_role, 'WAREHOUSE_MANAGER'::public.user_role)
     )
  THEN
    RETURN json_build_object('error', 'Forbidden: requires ADMIN or WAREHOUSE_MANAGER role.');
  END IF;

  IF v_clean_serial IS NULL OR v_clean_serial = '' THEN
    RETURN json_build_object('error', 'Serial number cannot be empty.');
  END IF;

  SELECT id INTO v_existing_ti_id
  FROM public.transaction_items
  WHERE serial_number = v_clean_serial
  LIMIT 1;

  IF v_existing_ti_id IS NOT NULL THEN
    RETURN json_build_object('error', 'Serial number "' || v_clean_serial || '" is already assigned in transaction records.');
  END IF;

  SELECT sku, location_id INTO v_placeholder_sku, v_placeholder_loc
  FROM public.inventory_units
  WHERE serial_number = p_placeholder_serial;

  IF v_placeholder_sku IS NULL THEN
    RETURN json_build_object('error', 'Pending slot placeholder unit not found.');
  END IF;

  v_final_sku := v_placeholder_sku;
  IF p_sku_override IS NOT NULL AND p_sku_override <> '' AND p_sku_override <> v_placeholder_sku THEN
    SELECT model_group INTO v_override_model_group FROM public.products WHERE sku = p_sku_override;
    SELECT model_group INTO v_original_model_group FROM public.products WHERE sku = v_placeholder_sku;
    IF v_override_model_group IS NOT NULL AND v_original_model_group IS NOT NULL AND v_override_model_group = v_original_model_group THEN
      v_final_sku := p_sku_override;
    END IF;
  END IF;

  SELECT status INTO v_existing_unit_status
  FROM public.inventory_units
  WHERE serial_number = v_clean_serial;

  IF v_existing_unit_status IS NOT NULL THEN
    UPDATE public.inventory_units
    SET sku = v_final_sku, location_id = v_placeholder_loc, status = 'IN_WAREHOUSE'::public.unit_status
    WHERE serial_number = v_clean_serial;
  ELSE
    INSERT INTO public.inventory_units (serial_number, sku, location_id, status)
    VALUES (v_clean_serial, v_final_sku, v_placeholder_loc, 'IN_WAREHOUSE'::public.unit_status);
  END IF;

  UPDATE public.transaction_items
  SET serial_number = v_clean_serial
  WHERE transaction_id = p_transaction_id
    AND serial_number = p_placeholder_serial;

  DELETE FROM public.inventory_units
  WHERE serial_number = p_placeholder_serial;

  SELECT count(*) INTO v_pending_count
  FROM public.transaction_items
  WHERE transaction_id = p_transaction_id
    AND serial_number LIKE 'PENDING-%';

  RETURN json_build_object('error', null, 'pending_remaining', v_pending_count);
EXCEPTION WHEN OTHERS THEN
  RETURN json_build_object('error', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.assign_bulk_serials(uuid, text[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_bulk_serials(uuid, text[], text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.assign_single_serial(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_single_serial(uuid, text, text, text) TO authenticated, service_role;

-- ============================================================
-- 7. MAKE verification-docs STORAGE BUCKET PRIVATE WITH STRICT MIME/SIZE CAP
--    (App now serves 1-hour signed URLs for both legacy & new uploads)
-- ============================================================

UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
WHERE id = 'verification-docs';

DO $$
DECLARE
  pol RECORD;
BEGIN
  -- Remove any legacy public/permissive policies targeting verification-docs
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND (
        COALESCE(qual, '') LIKE '%verification-docs%'
        OR COALESCE(with_check, '') LIKE '%verification-docs%'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON storage.objects', pol.policyname);
  END LOOP;

  -- Recreate scoped policies for approved users (uploads/deletes restricted to operators)
  CREATE POLICY "verification_docs_select_approved"
    ON storage.objects FOR SELECT
    TO authenticated
    USING (
      bucket_id = 'verification-docs'
      AND public.is_user_approved()
    );

  CREATE POLICY "verification_docs_insert_operators"
    ON storage.objects FOR INSERT
    TO authenticated
    WITH CHECK (
      bucket_id = 'verification-docs'
      AND public.is_user_approved()
      AND public.get_user_role() IN (
        'ADMIN'::public.user_role,
        'WAREHOUSE_MANAGER'::public.user_role,
        'BRANCH_STAFF'::public.user_role,
        'SCR'::public.user_role
      )
    );

  CREATE POLICY "verification_docs_delete_operators"
    ON storage.objects FOR DELETE
    TO authenticated
    USING (
      bucket_id = 'verification-docs'
      AND public.is_user_approved()
      AND public.get_user_role() IN (
        'ADMIN'::public.user_role,
        'WAREHOUSE_MANAGER'::public.user_role,
        'BRANCH_STAFF'::public.user_role
      )
    );
END $$;
