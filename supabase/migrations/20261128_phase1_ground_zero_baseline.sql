-- ============================================================
-- PSMI System — Phase 1: Ground Zero Baseline & Verify Mode
-- ============================================================
-- Run this migration in your Supabase SQL Editor.
-- ============================================================

-- 1. Global Ground Zero Lock & As-Of Date Config (single row id = 'default')
CREATE TABLE IF NOT EXISTS public.ground_zero_config (
  id TEXT PRIMARY KEY DEFAULT 'default',
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  as_of_date TIMESTAMPTZ,
  source_filename TEXT,
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.ground_zero_config (id, is_locked)
VALUES ('default', FALSE)
ON CONFLICT (id) DO NOTHING;

-- 2. Ground Zero Baseline per Branch x SKU (accessories qty + verified serials)
CREATE TABLE IF NOT EXISTS public.ground_zero_baseline (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch TEXT NOT NULL,
  sku TEXT NOT NULL,
  is_serialized BOOLEAN NOT NULL DEFAULT TRUE,
  physical_qty INTEGER NOT NULL DEFAULT 0,
  system_qty INTEGER NOT NULL DEFAULT 0,
  variance INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING', -- MATCHED | SHORTFALL | SURPLUS | VERIFIED | LOCKED
  confirmed_serials JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ num, sn, holder, role, source }]
  as_of_date TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (branch, sku)
);

CREATE INDEX IF NOT EXISTS idx_gz_baseline_branch ON public.ground_zero_baseline (branch);
CREATE INDEX IF NOT EXISTS idx_gz_baseline_status ON public.ground_zero_baseline (status);

-- 3. Single Consolidated Unclaimed Pool (non-branch, sample, unmapped, unverified surplus serials)
CREATE TABLE IF NOT EXISTS public.ground_zero_unclaimed (
  serial_number TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
  source_branch TEXT,
  source_holder TEXT,
  reason TEXT NOT NULL DEFAULT 'UNMAPPED_OR_SURPLUS',
  assigned_branch TEXT,
  status TEXT NOT NULL DEFAULT 'UNCLAIMED', -- UNCLAIMED | ASSIGNED
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gz_unclaimed_status ON public.ground_zero_unclaimed (status);
CREATE INDEX IF NOT EXISTS idx_gz_unclaimed_sku ON public.ground_zero_unclaimed (sku);

-- 4. Verify Mode Exception Scan Sessions (per Branch x SKU, saved for Admin review)
CREATE TABLE IF NOT EXISTS public.ground_zero_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch TEXT NOT NULL,
  sku TEXT NOT NULL,
  scanned_by TEXT,
  scanned_serials JSONB NOT NULL DEFAULT '[]'::jsonb,
  matched_serials JSONB NOT NULL DEFAULT '[]'::jsonb,
  found_in_unclaimed JSONB NOT NULL DEFAULT '[]'::jsonb,
  found_in_other_branch JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ sn, otherBranch, otherHolder }]
  unknown_serials JSONB NOT NULL DEFAULT '[]'::jsonb,
  not_found_serials JSONB NOT NULL DEFAULT '[]'::jsonb,
  sold_recently JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ sn, orderNo, orderDate }]
  status TEXT NOT NULL DEFAULT 'PENDING_REVIEW', -- PENDING_REVIEW | APPROVED | REJECTED
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gz_verifications_branch_sku ON public.ground_zero_verifications (branch, sku);
CREATE INDEX IF NOT EXISTS idx_gz_verifications_status ON public.ground_zero_verifications (status);

-- 5. Ongoing Serial Guard Alerts (post-cutoff sales/swaps/transfers referencing unmapped or wrong-branch SNs)
CREATE TABLE IF NOT EXISTS public.ground_zero_serial_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number TEXT NOT NULL,
  sku TEXT,
  event_type TEXT NOT NULL, -- SALE | TRANSFER | AFTERSALES
  reference_no TEXT NOT NULL,
  event_branch TEXT,
  recorded_branch TEXT,
  alert_type TEXT NOT NULL, -- NOT_IN_ANY_WALLET | CROSS_BRANCH_MISMATCH
  status TEXT NOT NULL DEFAULT 'OPEN', -- OPEN | RESOLVED | DISMISSED
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (serial_number, event_type, reference_no)
);

CREATE INDEX IF NOT EXISTS idx_gz_alerts_status ON public.ground_zero_serial_alerts (status);

-- 6. Enable RLS with authenticated read (service-role handles writes via server actions)
ALTER TABLE public.ground_zero_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ground_zero_baseline ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ground_zero_unclaimed ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ground_zero_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ground_zero_serial_alerts ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'ground_zero_config',
    'ground_zero_baseline',
    'ground_zero_unclaimed',
    'ground_zero_verifications',
    'ground_zero_serial_alerts'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies WHERE tablename = tbl AND policyname = 'Allow authenticated read ' || tbl
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)',
        'Allow authenticated read ' || tbl,
        tbl
      );
    END IF;
  END LOOP;
END $$;
