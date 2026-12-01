-- ============================================================
-- PSMI System — Phase 0b: Staff CRM Code (BGO...) Unique Key
-- ============================================================
-- Run this short migration in your Supabase SQL Editor so all
-- 2,588 CRM staff (1,309 Active + 1,279 Inactive) sync cleanly
-- keyed by their unique Bluetti CRM Code (no = BGO...).
-- ============================================================

ALTER TABLE IF EXISTS public.shs_staff_roster
  ADD COLUMN IF NOT EXISTS crm_code TEXT;

-- Drop the old (staff_name, branch) unique constraint/index so
-- re-created accounts (e.g. an Inactive + Active pair at the same
-- branch) can both be stored with their unique crm_code.
DROP INDEX IF EXISTS public.idx_shs_staff_name_branch;
ALTER TABLE IF EXISTS public.shs_staff_roster
  DROP CONSTRAINT IF EXISTS shs_staff_roster_staff_name_branch_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_shs_staff_crm_code
  ON public.shs_staff_roster (crm_code)
  WHERE crm_code IS NOT NULL;
