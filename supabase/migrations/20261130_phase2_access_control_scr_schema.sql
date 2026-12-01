-- ============================================================
-- PSMI System — Phase 2: Access Control (SCR), Repossessed &
-- Server-Side Guard Schema Foundation
-- ============================================================
-- Run this migration in your Supabase SQL Editor.
-- Note: ALTER TYPE ... ADD VALUE runs safely outside explicit
-- multi-statement transaction blocks in Supabase SQL Editor.
-- ============================================================

-- 1. Add 'SCR' to user_role enum and 'REPOSSESSED' to unit_status enum
ALTER TYPE public.user_role ADD VALUE IF NOT EXISTS 'SCR';
ALTER TYPE public.unit_status ADD VALUE IF NOT EXISTS 'REPOSSESSED';

-- 2. Extend transactions for Phase 3 branch-to-branch / HQ returns & receipt locking
ALTER TABLE IF EXISTS public.transactions
  ADD COLUMN IF NOT EXISTS return_reason TEXT,
  ADD COLUMN IF NOT EXISTS return_notes TEXT,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS linked_order_no TEXT,
  ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS received_by UUID REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS shipment_status TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_transactions_return_reason'
  ) THEN
    ALTER TABLE public.transactions
      ADD CONSTRAINT chk_transactions_return_reason
      CHECK (
        return_reason IS NULL OR return_reason IN (
          'BRANCH_TRANSFER',
          'FAULTY_REPLACEMENT',
          'FAULTY_DEFECT',
          'REPOSSESSED'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_transactions_return_reason
  ON public.transactions (return_reason)
  WHERE return_reason IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_shipment_status
  ON public.transactions (shipment_status)
  WHERE shipment_status IS NOT NULL;

-- 3. Ensure audit_log exists and supports server-side requireAccess() guard logs
CREATE TABLE IF NOT EXISTS public.audit_log (
  id BIGSERIAL PRIMARY KEY,
  table_name TEXT NOT NULL,
  record_id TEXT NOT NULL,
  action TEXT NOT NULL,
  old_data JSONB,
  new_data JSONB,
  user_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created_at
  ON public.audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_log_user_action
  ON public.audit_log (user_id, action);

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'audit_log' AND policyname = 'Admins can read audit_log'
  ) THEN
    CREATE POLICY "Admins can read audit_log"
      ON public.audit_log FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.profiles p
          WHERE p.id = auth.uid() AND p.role = 'ADMIN'
        )
      );
  END IF;
END $$;

-- 4. RESTRICTIVE RLS policies scoping SCR users strictly to their assigned branch (location_id)
-- Using AS RESTRICTIVE ensures PostgreSQL ANDs this with any earlier permissive USING (true) policies!
DO $$
BEGIN
  DROP POLICY IF EXISTS "SCR can view own branch units" ON public.inventory_units;
  DROP POLICY IF EXISTS "SCR restricted to own branch units" ON public.inventory_units;
  CREATE POLICY "SCR restricted to own branch units"
    ON public.inventory_units
    AS RESTRICTIVE
    FOR ALL
    TO authenticated
    USING (
      NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.role::text = 'SCR'
      )
      OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role::text = 'SCR'
          AND p.location_id IS NOT NULL
          AND p.location_id = inventory_units.location_id
      )
    );

  DROP POLICY IF EXISTS "SCR can view own branch transactions" ON public.transactions;
  DROP POLICY IF EXISTS "SCR restricted to own branch transactions" ON public.transactions;
  CREATE POLICY "SCR restricted to own branch transactions"
    ON public.transactions
    AS RESTRICTIVE
    FOR ALL
    TO authenticated
    USING (
      NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.role::text = 'SCR'
      )
      OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role::text = 'SCR'
          AND p.location_id IS NOT NULL
          AND (
            p.location_id = transactions.from_location_id
            OR p.location_id = transactions.to_location_id
          )
      )
    );
END $$;
