-- ============================================================
-- PSMI System — Migration: Update SHS Staff Constraint & Add Aftersales Records
-- ============================================================

-- 1. Drop the legacy single-column unique index on staff_name if present
DROP INDEX IF EXISTS idx_shs_staff_name;
ALTER TABLE IF EXISTS public.shs_staff_roster DROP CONSTRAINT IF EXISTS shs_staff_roster_staff_name_key;

-- 2. Create composite unique index on (LOWER(TRIM(staff_name)), LOWER(TRIM(branch)))
-- This allows individuals with the same name across different branches (e.g. Osogbo vs Ilorin)
CREATE UNIQUE INDEX IF NOT EXISTS idx_shs_staff_name_branch 
ON public.shs_staff_roster (LOWER(TRIM(staff_name)), LOWER(TRIM(branch)));

-- 3. Create table for Aftersales Replacements and Swaps
CREATE TABLE IF NOT EXISTS public.shs_aftersales_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    aftersales_order_no VARCHAR(64) UNIQUE NOT NULL,
    sales_order_no VARCHAR(64),
    application_date TIMESTAMPTZ,
    branch TEXT,
    customer_name TEXT,
    dsa_name TEXT,
    business_manager TEXT,
    product_name TEXT,
    device_sku VARCHAR(128),
    old_serial_number VARCHAR(128),
    new_serial_number VARCHAR(128),
    work_order_type TEXT DEFAULT 'Replacement Instead of Repair',
    audit_status TEXT,
    replacement_status TEXT,
    is_processed_in_inventory BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Fast lookup indexes for Aftersales
CREATE INDEX IF NOT EXISTS idx_shs_aftersales_sales_order ON public.shs_aftersales_records (sales_order_no);
CREATE INDEX IF NOT EXISTS idx_shs_aftersales_branch ON public.shs_aftersales_records (branch);
CREATE INDEX IF NOT EXISTS idx_shs_aftersales_dsa ON public.shs_aftersales_records (dsa_name);
CREATE INDEX IF NOT EXISTS idx_shs_aftersales_new_sn ON public.shs_aftersales_records (new_serial_number);
CREATE INDEX IF NOT EXISTS idx_shs_aftersales_old_sn ON public.shs_aftersales_records (old_serial_number);

