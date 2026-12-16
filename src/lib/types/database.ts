// ============================================================
// PSMI System — Database TypeScript Types
// ============================================================
// These types mirror the Supabase database schema.
// In production, generate these with `supabase gen types typescript`.
// ============================================================

export type UnitStatus =
  | 'IN_WAREHOUSE'
  | 'RESERVED'
  | 'IN_TRANSIT'
  | 'IN_BRANCH'
  | 'SOLD'
  | 'DAMAGED_REPAIR'
  | 'PENDING_SERIAL'
  | 'REPOSSESSED';

export type TransactionType = 'INBOUND' | 'OUTBOUND';

export type OutboundRoute = 'TB' | 'B2B' | 'B2C';

export type ReturnReason =
  | 'BRANCH_TRANSFER'
  | 'FAULTY_REPLACEMENT'
  | 'FAULTY_DEFECT'
  | 'REPOSSESSED';

export type ProductCategory = 'POWER_STATION' | 'SHS' | 'ACCESSORIES';

export type UserRole = 'ADMIN' | 'VIEWER' | 'WAREHOUSE_MANAGER' | 'BRANCH_STAFF' | 'SCR';

export type LocationType = 'WAREHOUSE' | 'BRANCH';

// ============================================================
// Row Types
// ============================================================

export interface Location {
  id: string;
  name: string;
  type: LocationType;
  address: string | null;
  created_at: string;
}

export interface Profile {
  id: string;
  full_name: string;
  role: UserRole;
  location_id: string | null;
  created_at: string;
  email?: string | null;
  is_approved?: boolean;
}

export interface Product {
  sku: string;
  model_name: string;
  description: string | null;
  low_stock_threshold: number;
  is_serialized: boolean;
  category_badge: ProductCategory;
  image_url?: string | null;
  barcode?: string | null;
  model_group?: string | null;
  cost_price?: number | null;
  retail_price?: number | null;
  created_at: string;
}

export interface InventoryUnit {
  serial_number: string;
  sku: string;
  status: UnitStatus;
  location_id: string;
  upload_date: string;
  updated_at: string;
}

export interface Transaction {
  id: string;
  type: TransactionType;
  route: OutboundRoute | null;
  from_location_id: string | null;
  to_location_id: string | null;
  tracking_number: string | null;
  user_id: string;
  notes: string | null;
  verified: boolean;
  customer_name?: string | null;
  sales_manager?: string | null;
  sold_at?: string | null;
  amount_paid?: number | null;
  payment_status?: 'PAID' | 'PARTIAL' | 'PENDING' | null;
  total_order_amount?: number | null;
  total_units_ordered?: number | null;
  is_donation?: boolean | null;
  donation_program?: string | null;
  return_reason?: ReturnReason | null;
  return_notes?: string | null;
  linked_order_no?: string | null;
  received_at?: string | null;
  received_by?: string | null;
  shipment_status?: string | null;
  created_at: string;
}

export interface TransactionItem {
  id: string;
  transaction_id: string;
  serial_number: string;
  sale_price?: number | null;
  purchase_price?: number | null;
  created_at: string;
}

export interface VerificationDocument {
  id: string;
  transaction_id: string;
  document_type: 'WAYBILL' | 'PAYMENT_RECEIPT' | 'PAYMENT_SCREENSHOT';
  storage_url: string;
  uploaded_at: string;
}

export interface AuditLogEntry {
  id: number;
  table_name: string;
  record_id: string;
  action: 'INSERT' | 'UPDATE' | 'DELETE';
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  user_id: string | null;
  created_at: string;
}

// ============================================================
// Aftersales Replacements
// ============================================================

export interface AftersalesReplacement {
  id: string;
  linked_transaction_id: string | null;
  customer_name: string;
  reason: string;
  notes: string | null;
  handled_by: string;
  replaced_at?: string | null;
  created_at: string;
}

export interface AftersalesReplacementItem {
  id: string;
  replacement_id: string;
  original_serial: string;
  replacement_serial: string | null;
  sku: string;
  created_at: string;
}

export interface AftersalesReplacementWithDetails extends AftersalesReplacement {
  profiles?: Profile;
  linked_transaction?: Transaction | null;
  items: (AftersalesReplacementItem & {
    product?: Product | null;
  })[];
}

// ============================================================
// Extended / Joined Types (used in UI)
// ============================================================

export interface InventoryUnitWithProduct extends InventoryUnit {
  products: Product;
}

export interface InventoryUnitWithLocation extends InventoryUnit {
  locations: Location;
}

export interface TransactionWithDetails extends Transaction {
  profiles: Profile;
  from_location: Location | null;
  to_location: Location | null;
  transaction_items: (TransactionItem & {
    inventory_units: InventoryUnit;
  })[];
  verification_documents: VerificationDocument[];
}

export interface StockSummary {
  sku: string;
  model_name: string;
  category_badge: ProductCategory;
  model_group?: string | null;
  image_url?: string | null;
  total: number;
  in_warehouse: number;
  reserved: number;
  in_transit: number;
  in_branch: number;
  sold: number;
  damaged_repair: number;
  pending_serial: number;
}

export interface ModelGroup {
  model_group: string;
  skus: { sku: string; model_name: string }[];
}

export interface SaleRecord {
  transaction_id: string;
  tracking_number: string | null;
  route: 'B2B' | 'B2C';
  customer_name: string | null;
  sales_manager?: string | null;
  sold_at?: string | null;
  created_at: string;
  verified: boolean;
  user_name: string;
  notes?: string | null;
  amount_paid?: number | null;
  payment_status?: 'PAID' | 'PARTIAL' | 'PENDING' | null;
  total_order_amount?: number | null;
  total_units_ordered?: number | null;
  items: {
    serial_number: string;
    sku: string;
    model_name: string;
    sale_price: number | null;
    cost_price: number | null;
  }[];
  total_sale: number;
  total_cost: number;
  profit: number;
}

export interface SkuSwapResult {
  serial_number: string;
  old_sku: string;
  new_sku: string;
  swapped_at: string;
  user_name?: string;
  reason?: string;
}

export interface LocationStock {
  location_id: string;
  location_name: string;
  location_type: LocationType;
  total_units: number;
  status_breakdown: Record<UnitStatus, number>;
}

export interface LowStockAlert {
  sku: string;
  model_name: string;
  current_count: number;
  threshold: number;
}

export interface FifoUnit extends InventoryUnit {
  age_days: number;
  age_bucket: 'green' | 'amber' | 'red';
}

// ============================================================
// Supabase Database Type Map (for Supabase client generics)
// ============================================================

export interface Database {
  public: {
    Tables: {
      locations: {
        Row: Location;
        Insert: Omit<Location, 'id' | 'created_at'> & {
          id?: string;
          created_at?: string;
        };
        Update: Partial<Omit<Location, 'id'>>;
      };
      profiles: {
        Row: Profile;
        Insert: Omit<Profile, 'created_at'> & {
          created_at?: string;
        };
        Update: Partial<Omit<Profile, 'id'>>;
      };
      products: {
        Row: Product;
        Insert: Omit<Product, 'created_at'> & {
          created_at?: string;
          low_stock_threshold?: number;
          model_group?: string | null;
          cost_price?: number | null;
          retail_price?: number | null;
        };
        Update: Partial<Product>;
      };
      inventory_units: {
        Row: InventoryUnit;
        Insert: Omit<InventoryUnit, 'upload_date' | 'updated_at' | 'status'> & {
          upload_date?: string;
          updated_at?: string;
          status?: UnitStatus;
        };
        Update: Partial<Omit<InventoryUnit, 'serial_number'>>;
      };
      transactions: {
        Row: Transaction;
        Insert: {
          type: TransactionType;
          route: OutboundRoute | null;
          from_location_id: string | null;
          to_location_id: string | null;
          user_id: string;
          notes: string | null;
          id?: string;
          created_at?: string;
          tracking_number?: string;
          verified?: boolean;
          customer_name?: string | null;
          sales_manager?: string | null;
          sold_at?: string | null;
        };
        Update: Partial<Omit<Transaction, 'id'>>;
      };
      transaction_items: {
        Row: TransactionItem;
        Insert: Omit<TransactionItem, 'id' | 'created_at'> & {
          id?: string;
          created_at?: string;
          sale_price?: number | null;
          purchase_price?: number | null;
        };
        Update: Partial<Omit<TransactionItem, 'id'>>;
      };
      verification_documents: {
        Row: VerificationDocument;
        Insert: Omit<VerificationDocument, 'id' | 'uploaded_at'> & {
          id?: string;
          uploaded_at?: string;
        };
        Update: Partial<Omit<VerificationDocument, 'id'>>;
      };
      audit_log: {
        Row: AuditLogEntry;
        Insert: Omit<AuditLogEntry, 'id' | 'created_at'> & {
          created_at?: string;
        };
        Update: never;
      };
      aftersales_replacements: {
        Row: AftersalesReplacement;
        Insert: Omit<AftersalesReplacement, 'id' | 'created_at'> & {
          id?: string;
          created_at?: string;
        };
        Update: Partial<Omit<AftersalesReplacement, 'id'>>;
      };
      aftersales_replacement_items: {
        Row: AftersalesReplacementItem;
        Insert: Omit<AftersalesReplacementItem, 'id' | 'created_at'> & {
          id?: string;
          created_at?: string;
        };
        Update: Partial<Omit<AftersalesReplacementItem, 'id'>>;
      };
    };
    Enums: {
      unit_status: UnitStatus;
      transaction_type: TransactionType;
      outbound_route: OutboundRoute;
      user_role: UserRole;
      location_type: LocationType;
      product_category: ProductCategory;
    };
  };
}
