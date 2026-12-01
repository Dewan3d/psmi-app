-- ============================================================
-- PSMI System — Migration: Add SHS Integration Schema
-- ============================================================
-- Creates tables for the SHS Integration module:
-- 1. shs_staff_roster: staff mapping (Branch, Role: SCR, TSE, DSA, etc.)
-- 2. shs_transfers: master allotment transfer orders
-- 3. shs_transfer_items: serialized paygo units and non-serialized accessories
-- 4. shs_sales: customer sales matched from sales ledger
-- 5. shs_config: key/value storage for CRM auth and cut-off configuration
-- ============================================================

-- 1. Staff Directory (Roster)
CREATE TABLE IF NOT EXISTS public.shs_staff_roster (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    branch TEXT NOT NULL,
    staff_name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'DSA',
    telephone TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Fast lookup indexes
CREATE INDEX IF NOT EXISTS idx_shs_staff_branch ON public.shs_staff_roster (branch);
CREATE INDEX IF NOT EXISTS idx_shs_staff_role ON public.shs_staff_roster (role);

-- 2. Transfer Orders Master
CREATE TABLE IF NOT EXISTS public.shs_transfers (
    allot_no VARCHAR(64) PRIMARY KEY,
    allot_time TIMESTAMPTZ NOT NULL,
    allot_status TEXT,
    sender TEXT NOT NULL,
    receiver TEXT NOT NULL,
    from_branch TEXT,
    to_branch TEXT,
    is_from_hq BOOLEAN DEFAULT FALSE,
    is_cross_branch BOOLEAN DEFAULT FALSE,
    psmi_sync_status VARCHAR(32) DEFAULT 'PENDING',
    psmi_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
    scraped_at TIMESTAMPTZ DEFAULT now(),
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shs_transfers_time ON public.shs_transfers (allot_time);
CREATE INDEX IF NOT EXISTS idx_shs_transfers_sender ON public.shs_transfers (sender);
CREATE INDEX IF NOT EXISTS idx_shs_transfers_receiver ON public.shs_transfers (receiver);
CREATE INDEX IF NOT EXISTS idx_shs_transfers_from_branch ON public.shs_transfers (from_branch);
CREATE INDEX IF NOT EXISTS idx_shs_transfers_to_branch ON public.shs_transfers (to_branch);
CREATE INDEX IF NOT EXISTS idx_shs_transfers_sync ON public.shs_transfers (psmi_sync_status);

-- 3. Transfer Line Items (Serialized Units & Accessories)
CREATE TABLE IF NOT EXISTS public.shs_transfer_items (
    id BIGSERIAL PRIMARY KEY,
    allot_no VARCHAR(64) NOT NULL REFERENCES public.shs_transfers(allot_no) ON DELETE CASCADE,
    is_serialized BOOLEAN DEFAULT TRUE,
    serial_number VARCHAR(128),
    paygo_no VARCHAR(64),
    sku VARCHAR(128) NOT NULL,
    quantity INTEGER DEFAULT 1,
    status TEXT,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shs_items_sn ON public.shs_transfer_items (serial_number);
CREATE INDEX IF NOT EXISTS idx_shs_items_sku ON public.shs_transfer_items (sku);
CREATE INDEX IF NOT EXISTS idx_shs_items_allot ON public.shs_transfer_items (allot_no);

-- 4. Sales Records
CREATE TABLE IF NOT EXISTS public.shs_sales (
    order_no VARCHAR(64) PRIMARY KEY,
    order_date TIMESTAMPTZ NOT NULL,
    customer_name TEXT,
    dsa_name TEXT NOT NULL,
    branch TEXT NOT NULL,
    sn VARCHAR(128),
    product_name TEXT,
    product_detail TEXT,
    order_status TEXT,
    amount_paid NUMERIC(14, 2),
    total_price NUMERIC(14, 2),
    commission_name TEXT,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shs_sales_sn ON public.shs_sales (sn);
CREATE INDEX IF NOT EXISTS idx_shs_sales_branch ON public.shs_sales (branch);
CREATE INDEX IF NOT EXISTS idx_shs_sales_dsa ON public.shs_sales (dsa_name);
CREATE INDEX IF NOT EXISTS idx_shs_sales_date ON public.shs_sales (order_date);

-- 5. Configuration & Persistent Metadata
CREATE TABLE IF NOT EXISTS public.shs_config (
    key VARCHAR(64) PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- Seed default configuration
INSERT INTO public.shs_config (key, value)
VALUES 
    ('sync_cutoff_date', '2026-09-29T00:00:00Z'),
    ('main_warehouse_sender', 'Lagos HQ')
ON CONFLICT (key) DO NOTHING;

-- Enable RLS
ALTER TABLE public.shs_staff_roster ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shs_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shs_transfer_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shs_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shs_config ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users full read/write access
DROP POLICY IF EXISTS "Allow authenticated full access to shs_staff_roster" ON public.shs_staff_roster;
CREATE POLICY "Allow authenticated full access to shs_staff_roster"
    ON public.shs_staff_roster FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated full access to shs_transfers" ON public.shs_transfers;
CREATE POLICY "Allow authenticated full access to shs_transfers"
    ON public.shs_transfers FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated full access to shs_transfer_items" ON public.shs_transfer_items;
CREATE POLICY "Allow authenticated full access to shs_transfer_items"
    ON public.shs_transfer_items FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated full access to shs_sales" ON public.shs_sales;
CREATE POLICY "Allow authenticated full access to shs_sales"
    ON public.shs_sales FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow authenticated full access to shs_config" ON public.shs_config;
CREATE POLICY "Allow authenticated full access to shs_config"
    ON public.shs_config FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Grant permissions to authenticated and service_role
GRANT ALL ON public.shs_staff_roster TO authenticated, service_role;
GRANT ALL ON public.shs_transfers TO authenticated, service_role;
GRANT ALL ON public.shs_transfer_items TO authenticated, service_role;
GRANT ALL ON public.shs_sales TO authenticated, service_role;
GRANT ALL ON public.shs_config TO authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.shs_transfer_items_id_seq TO authenticated, service_role;

