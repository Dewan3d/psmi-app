-- ============================================================
-- PSMI System — Phase 3: SCR Branch /scan Module,
-- Accessories Shipment Locking & PENDING_CLAIM Freeze
-- ============================================================
-- Run this migration in your Supabase SQL Editor.
-- ============================================================

-- 1. Accessories-only / mixed shipment items locked to a TXN-* transaction
CREATE TABLE IF NOT EXISTS public.transaction_accessory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  sent_qty INTEGER NOT NULL CHECK (sent_qty > 0),
  received_qty INTEGER,
  discrepancy_qty INTEGER GENERATED ALWAYS AS (COALESCE(received_qty, sent_qty) - sent_qty) STORED,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_txn_acc_items_txn_id
  ON public.transaction_accessory_items (transaction_id);

-- 2. PENDING_CLAIM table (when receiver scans a serial sender forgot to scan out)
-- Freezes the serial until sender SCR or Admin approves/rejects.
CREATE TABLE IF NOT EXISTS public.branch_pending_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number TEXT NOT NULL,
  sku TEXT,
  from_location_id UUID NOT NULL REFERENCES public.locations(id),
  to_location_id UUID NOT NULL REFERENCES public.locations(id),
  claimed_by UUID NOT NULL REFERENCES auth.users(id),
  status TEXT NOT NULL DEFAULT 'PENDING_CLAIM' CHECK (status IN ('PENDING_CLAIM', 'APPROVED', 'REJECTED')),
  notes TEXT,
  resolved_by UUID REFERENCES auth.users(id),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pending_claims_status
  ON public.branch_pending_claims (status);

CREATE INDEX IF NOT EXISTS idx_pending_claims_serial
  ON public.branch_pending_claims (serial_number)
  WHERE status = 'PENDING_CLAIM';

CREATE INDEX IF NOT EXISTS idx_pending_claims_from_loc
  ON public.branch_pending_claims (from_location_id, status);

-- 3. RLS policies (authenticated read; mutations strictly via requireAccess() server actions)
ALTER TABLE public.transaction_accessory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branch_pending_claims ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'transaction_accessory_items' AND policyname = 'Allow authenticated read transaction_accessory_items'
  ) THEN
    CREATE POLICY "Allow authenticated read transaction_accessory_items"
      ON public.transaction_accessory_items FOR SELECT
      TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'branch_pending_claims' AND policyname = 'Allow authenticated read branch_pending_claims'
  ) THEN
    CREATE POLICY "Allow authenticated read branch_pending_claims"
      ON public.branch_pending_claims FOR SELECT
      TO authenticated USING (true);
  END IF;
END $$;
