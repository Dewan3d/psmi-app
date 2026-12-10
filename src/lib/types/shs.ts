// ============================================================
// PSMI System — SHS Integration Type Definitions
// ============================================================

export type StaffRole = 'SCR' | 'TSE' | 'DSA' | 'SCR;DSA' | 'MANAGER';

export interface SHSStaffMember {
  id: string;
  branch: string;
  staff_name: string;
  role: StaffRole;
  telephone?: string | null;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export type PSMISyncStatus =
  | 'PENDING'
  | 'ALREADY_DISPATCHED'
  | 'SYNCED'
  | 'NEEDS_REVIEW'
  | 'SKIPPED_HISTORICAL';

export interface SHSTransferOrder {
  allot_no: string;
  allot_time: string;
  allot_status?: string | null;
  sender: string;
  receiver: string;
  from_branch?: string | null;
  to_branch?: string | null;
  is_from_hq: boolean;
  is_cross_branch: boolean;
  psmi_sync_status: PSMISyncStatus;
  psmi_transaction_id?: string | null;
  scraped_at?: string;
  items?: SHSTransferItem[];
}

export interface SHSTransferItem {
  id?: number;
  allot_no: string;
  is_serialized: boolean;
  serial_number?: string | null;
  paygo_no?: string | null;
  sku: string;
  quantity: number;
  status?: string | null;
}

export interface SHSSaleRecord {
  order_no: string;
  order_date: string;
  customer_name?: string | null;
  dsa_name: string;
  branch: string;
  sn?: string | null;
  product_name?: string | null;
  product_detail?: string | null;
  order_status?: string | null;
  amount_paid?: number | null;
  total_price?: number | null;
  commission_name?: string | null;
}

export interface SHSAftersalesRecord {
  id?: string;
  aftersales_order_no: string;
  sales_order_no?: string | null;
  application_date?: string | null;
  branch?: string | null;
  customer_name?: string | null;
  dsa_name?: string | null;
  business_manager?: string | null;
  product_name?: string | null;
  device_sku?: string | null;
  old_serial_number?: string | null;
  new_serial_number?: string | null;
  work_order_type?: string | null;
  audit_status?: string | null;
  replacement_status?: string | null;
  is_processed_in_inventory?: boolean;
}

export interface DefectiveDeviceRecord {
  old_sn: string;
  new_sn?: string | null;
  aftersales_order_no: string;
  sales_order_no?: string | null;
  sku: string;
  label: string;
  branch: string;
  dsa_name: string;
  customer_name?: string | null;
  swap_date: string;
}

export interface CustodianDeviceItem {
  sn: string;
  paygo_no?: string | null;
  sku: string;
  label: string;
  allot_no: string;
  received_date: string;
}

export interface SkuBreakdownItem {
  sku: string;
  label: string;
  quantity: number;
}

export interface BranchCustodianDetail {
  name: string;
  role: 'SCR' | 'TSE' | 'DSA' | 'TRANSIT';
  is_active?: boolean;
  units: number;
  raw_inbound_units: number;
  deducted_sales_count: number;
  accessories_count: number;
  devices: CustodianDeviceItem[];
  accessories: SkuBreakdownItem[];
}

export interface ExcludedBranchStockItem {
  branch: string;
  units: number;
  accessories: number;
  custodians: Array<{
    name: string;
    role: string;
    units: number;
    accessories: number;
    is_active: boolean;
  }>;
}

export interface ExcludedInactiveStaffItem {
  branch: string;
  staff_id: string;
  name: string;
  role: string;
  units: number;
  accessories: number;
}

export interface ExcludedShsStockSummary {
  total_excluded_units: number;
  total_excluded_accessories: number;
  closed_branches: ExcludedBranchStockItem[];
  inactive_staff: ExcludedInactiveStaffItem[];
}

export interface BranchCustodyInspectorData {
  branch: string;
  total_units: number;
  scr_holding: number;
  tse_holding: number;
  dsa_holding: number;
  transit_holding?: number;
  defective_count?: number;
  defective_devices?: DefectiveDeviceRecord[];
  accessories_count: number;
  total_sales: number;
  custodians: BranchCustodianDetail[];
  units_by_sku: SkuBreakdownItem[];
  accessories_by_sku: SkuBreakdownItem[];
}

export interface StaffTransactionDeviceItem {
  sn: string;
  paygo_no?: string | null;
  sku: string;
  label: string;
  status?: string | null;
}

export interface StaffTransactionRecord {
  allot_no: string;
  allot_time: string;
  direction: 'INBOUND' | 'OUTBOUND';
  sender: string;
  receiver: string;
  counterparty: string;
  status: string;
  units_count: number;
  accessories_count: number;
  devices: StaffTransactionDeviceItem[];
  accessories: SkuBreakdownItem[];
}

export interface StaffSaleHistoryItem {
  order_no: string;
  order_date: string;
  customer_name?: string | null;
  sn?: string | null;
  product_name?: string | null;
  product_detail?: string | null;
  order_status?: string | null;
  amount_paid?: number | null;
  is_verified_paid: boolean;
}

export interface StaffCustodyHistoryData {
  staff_name: string;
  role: 'SCR' | 'TSE' | 'DSA' | 'TRANSIT';
  branch: string;
  net_units: number;
  raw_inbound_units: number;
  total_inbound_units: number;
  total_outbound_units: number;
  deducted_sales_count: number;
  net_accessories_count: number;
  total_inbound_accessories: number;
  total_outbound_accessories: number;
  active_devices: CustodianDeviceItem[];
  active_accessories: SkuBreakdownItem[];
  transactions: StaffTransactionRecord[];
  sales: StaffSaleHistoryItem[];
}

export interface BranchStockSummary {
  branch: string;
  is_closed_branch?: boolean;
  excluded_inactive_units?: number;
  total_units: number;
  scr_holding: number;
  tse_holding: number;
  dsa_holding: number;
  transit_holding?: number;
  defective_count?: number;
  accessories_count: number;
  total_sales: number;
  sales_rate_30d: number;
  days_of_stock_left: number;
  replenishment_status: 'HEALTHY' | 'LOW_STOCK' | 'CRITICAL';
  suggested_replenishment_qty: number;
  staff_breakdown?: {
    name: string;
    role?: 'SCR' | 'TSE' | 'DSA';
    units: number;
    accessories_count?: number;
  }[];
}

export interface StaffCustodyDetail {
  staff_name: string;
  role: StaffRole;
  branch: string;
  telephone?: string | null;
  holding_count: number;
  sales_count: number;
  devices: {
    sn: string;
    sku: string;
    received_date: string;
    allot_no: string;
  }[];
  accessories: {
    sku: string;
    quantity: number;
    allot_no: string;
  }[];
}

// ── Stock Audit: Daily / Weekly Movement Spreadsheet Types ───
export type MovementEventType =
  | 'HQ_INBOUND'
  | 'SENT_TO_DSA'
  | 'SENT_TO_TSE'
  | 'RETURNED_TO_SCR'
  | 'INTERNAL_TRANSFER'
  | 'SALE';

export interface StockMovementColumn {
  id: string;
  timestamp: string;
  dateOnly: string;
  type: MovementEventType;
  headerLabel: string; // e.g., "Sent to DSA; Musa Ibrahim" or "Sold_ORD2026101201"
  subLabel: string; // e.g., "RK202610120045 • 12/10/2026" or "DSA: Musa Ibrahim"
  referenceNo: string; // allot_no or order_no
  counterparty: string;
  quantitiesBySku: Record<string, number>;
}

export interface StockMovementRow {
  sku: string;
  label: string;
  category: 'SHS' | 'ACCESSORY';
  hasMovementInWindow: boolean;
  branch_opening_total: number;
  scr_opening: number;
  tse_opening: number;
  dsa_opening: number;
  field_opening: number;
  eventQuantities: Record<string, number>; // column.id -> signed or unsigned qty
  scr_closing: number;
  tse_closing: number;
  dsa_closing: number;
  field_closing: number;
  branch_closing_total: number;
}

export interface DateActivityItem {
  date: string;
  transfersCount: number;
  salesCount: number;
  totalEvents: number;
}

export interface SaleOrderDetailModalData {
  order_no: string;
  order_date: string;
  formatted_date: string;
  customer_name: string;
  dsa_name: string;
  branch: string;
  sn: string | null;
  product_name: string;
  product_detail: string;
  order_status: string;
  decomposed_items: Array<{
    sku: string;
    label: string;
    category: 'SHS' | 'ACCESSORY';
    quantity: number;
  }>;
}

export interface StockMovementSheetData {
  branch: string;
  mode: 'DAILY' | 'WEEKLY';
  startDate: string;
  endDate: string;
  availableDates: string[];
  dateActivities: DateActivityItem[];
  columns: StockMovementColumn[];
  rows: StockMovementRow[];
  totals: {
    branch_opening_shs: number;
    scr_opening_shs: number;
    field_opening_shs: number;
    scr_closing_shs: number;
    tse_closing_shs: number;
    dsa_closing_shs: number;
    field_closing_shs: number;
    branch_closing_shs: number;
    branch_opening_acc: number;
    scr_opening_acc: number;
    field_opening_acc: number;
    scr_closing_acc: number;
    field_closing_acc: number;
    branch_closing_acc: number;
  };
}

// ── Branch Outbounds & Logistics Records Types ───────────────
export interface BranchOutboundRecord {
  allot_no: string;
  allot_time: string;
  formatted_date: string; // DD/MM/YYYY
  sender: string;
  receiver: string;
  to_branch: string;
  units_count: number;
  parts_count: number;
  sku_summary: string;
  is_post_cutoff: boolean;
  alreadyDispatched: boolean;
  hasIssue: boolean;
  issueReason?: string | null;
  status: 'RECORDED_SYNCED' | 'RECORDED_HISTORICAL' | 'PENDING_PROCESS' | 'ISSUE_NEEDS_REVIEW';
}

export interface AllotmentTransferDetailModalData {
  allot_no: string;
  allot_time: string;
  formatted_date: string;
  sender: string;
  receiver: string;
  to_branch: string;
  status: string;
  units_count: number;
  accessories_count: number;
  devices: StaffTransactionDeviceItem[];
  accessories: SkuBreakdownItem[];
}

export interface BranchLastOutboundSummary {
  branch: string;
  last_allot_no: string;
  last_allot_time: string;
  last_formatted_date: string;
  last_receiver: string;
  last_units: number;
  last_parts: number;
  total_shipments: number;
  total_units_sent: number;
  total_parts_sent: number;
}

// ── SHS Dedicated Analytics Types ────────────────────────────
export interface ShsAnalyticsData {
  selectedBranch: string;
  branches: string[];
  kpis: {
    totalBranchStock: number;
    scrStock: number;
    tseStock: number;
    dsaStock: number;
    accessoriesStock: number;
    totalVerifiedSales: number;
    salesLast30d: number;
    fieldConversionRate: number;
  };
  custodySplitChart: Array<{
    name: string;
    scr: number;
    tse: number;
    dsa: number;
    accessories: number;
    total: number;
  }>;
  velocityTrendChart: Array<{
    period: string;
    label: string;
    hqInboundUnits: number;
    dispatchedToDsaUnits: number;
    verifiedSalesCount: number;
  }>;
  skuDistributionChart: Array<{
    sku: string;
    label: string;
    category: 'SHS' | 'ACCESSORY';
    scrHeld: number;
    fieldHeld: number;
    soldCount: number;
    totalVolume: number;
  }>;
  dsaConversionChart: Array<{
    name: string;
    role: string;
    branch: string;
    unsoldUnits: number;
    accessoriesHeld: number;
    verifiedSales: number;
    conversionRate: number;
  }>;
  custodyFunnel: Array<{
    stage: string;
    units: number;
    accessories: number;
    description: string;
  }>;
}

