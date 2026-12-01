-- ============================================================
-- PSMI System — Phase 5: Unified Personal Staff Wallets
-- ("Newton's Law" — Keyed by immutable staff_id)
-- ============================================================
-- Run this migration in your Supabase SQL Editor.
-- Purely additive: does NOT alter inventory_units or
-- ground_zero_baseline counts.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.staff_wallet_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id TEXT NOT NULL,                -- Immutable key (crm_code e.g. BGO..., or PROFILE:<uuid>)
  staff_name TEXT NOT NULL,
  staff_role TEXT NOT NULL DEFAULT 'DSA',-- Role snapshot at event time (preserves DSA -> TSE -> SCR history)
  branch TEXT NOT NULL,
  sku TEXT NOT NULL,
  is_serialized BOOLEAN NOT NULL DEFAULT TRUE,
  serial_number TEXT,                    -- Populated for serialized units; NULL for accessories
  qty_delta INTEGER NOT NULL CHECK (qty_delta <> 0),
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'GROUND_ZERO_OPENING',
      'CRM_TRANSFER_IN',
      'CRM_TRANSFER_OUT',
      'CRM_SALE',
      'CRM_REPLACEMENT',
      'CRM_RETURN_REFUND',
      'CRM_REPOSSESSION',
      'BRANCH_SCAN_OUT',
      'BRANCH_SCAN_IN',
      'CLAIM_OUT',
      'CLAIM_IN',
      'MANUAL_ADJUSTMENT'
    )
  ),
  source_ref TEXT NOT NULL,              -- Deterministic idempotency key per event + item
  counterparty TEXT,                     -- Other staff, branch, HQ, or customer order ref
  notes TEXT,
  event_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (staff_id, source_ref)
);

CREATE INDEX IF NOT EXISTS idx_wallet_movements_staff_time
  ON public.staff_wallet_movements (staff_id, event_at DESC);

CREATE INDEX IF NOT EXISTS idx_wallet_movements_branch
  ON public.staff_wallet_movements (branch, staff_id);

CREATE INDEX IF NOT EXISTS idx_wallet_movements_serial
  ON public.staff_wallet_movements (serial_number)
  WHERE serial_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wallet_movements_event_type
  ON public.staff_wallet_movements (event_type);

-- Enable RLS (authenticated read; mutations strictly via requireAccess() server actions)
ALTER TABLE public.staff_wallet_movements ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'staff_wallet_movements'
      AND policyname = 'Allow authenticated read staff_wallet_movements'
  ) THEN
    CREATE POLICY "Allow authenticated read staff_wallet_movements"
      ON public.staff_wallet_movements FOR SELECT
      TO authenticated USING (true);
  END IF;
END $$;
