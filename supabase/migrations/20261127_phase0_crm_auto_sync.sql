-- ============================================================
-- PSMI System — Phase 0: Automated CRM Sync & Vercel Storage
-- ============================================================
-- Run this migration in your Supabase SQL Editor.
-- ============================================================

-- 1. Extend shs_staff_roster for CRM role tracking & DSA -> TSE upgrade detection
ALTER TABLE IF EXISTS public.shs_staff_roster
  ADD COLUMN IF NOT EXISTS crm_role TEXT,
  ADD COLUMN IF NOT EXISTS role_locked BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS role_review_status TEXT NOT NULL DEFAULT 'OK',
  ADD COLUMN IF NOT EXISTS crm_uid TEXT;

CREATE INDEX IF NOT EXISTS idx_shs_staff_review_status
  ON public.shs_staff_roster (role_review_status);

-- 2. Batched sync cursor & telemetry table for /api/shs/auto-sync
CREATE TABLE IF NOT EXISTS public.shs_sync_state (
  sync_type TEXT PRIMARY KEY,
  last_synced_at TIMESTAMPTZ,
  cursor_page INTEGER NOT NULL DEFAULT 1,
  cursor_timestamp TEXT,
  last_run_status TEXT NOT NULL DEFAULT 'IDLE',
  last_run_message TEXT,
  records_processed INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed initial sync cursors
INSERT INTO public.shs_sync_state (sync_type, last_run_status, last_run_message)
VALUES
  ('transfers', 'IDLE', 'Ready for initial sync'),
  ('details', 'IDLE', 'Ready for initial sync'),
  ('sales', 'IDLE', 'Ready for initial sync'),
  ('aftersales', 'IDLE', 'Ready for initial sync'),
  ('staff', 'IDLE', 'Ready for initial sync')
ON CONFLICT (sync_type) DO NOTHING;

-- 3. Cloud snapshot storage (replaces local JSON files on Vercel's read-only FS)
CREATE TABLE IF NOT EXISTS public.shs_snapshots (
  key TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Enable RLS with authenticated read & service-role full access
ALTER TABLE public.shs_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shs_snapshots ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'shs_sync_state' AND policyname = 'Allow authenticated read shs_sync_state'
  ) THEN
    CREATE POLICY "Allow authenticated read shs_sync_state"
      ON public.shs_sync_state FOR SELECT
      TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'shs_snapshots' AND policyname = 'Allow authenticated read shs_snapshots'
  ) THEN
    CREATE POLICY "Allow authenticated read shs_snapshots"
      ON public.shs_snapshots FOR SELECT
      TO authenticated USING (true);
  END IF;
END $$;
