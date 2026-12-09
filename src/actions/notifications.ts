'use server';

// ============================================================
// PSMI System — Role-Segmented Notifications Server Action
// ============================================================
// - SCR users ONLY see notifications for their assigned branch
//   (incoming shipments, pending claims, Ground Zero updates).
// - HQ / Admin / Viewer users see strictly chronological real-time
//   operational notifications (newest first), while persistent
//   Low Stock states are returned separately in deterministic
//   severity order so they never bury new events.
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

export type NotificationType = 'ALERT' | 'INBOUND' | 'SALE_VERIFIED';

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  description: string;
  timestamp: string;
  linkUrl: string;
  metadata?: Record<string, any>;
  severity?: 'critical' | 'warning' | 'info' | 'success';
}

export interface LowStockNotificationItem {
  sku: string;
  modelName: string;
  count: number;
  threshold: number;
  severity: 'critical' | 'warning';
  linkUrl: string;
}

function toMs(ts?: string | null): number {
  if (!ts) return 0;
  const ms = new Date(ts).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

export async function getSystemNotifications(): Promise<{
  data: AppNotification[];
  lowStock: LowStockNotificationItem[];
  error: string | null;
}> {
  try {
    const authClient = await createClient();
    const {
      data: { user },
    } = await authClient.auth.getUser();

    if (!user) {
      return { data: [], lowStock: [], error: null };
    }

    let supabase: any;
    try {
      supabase = createAdminClient();
    } catch {
      supabase = authClient;
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('role, location_id, is_approved, locations(name)')
      .eq('id', user.id)
      .maybeSingle();

    if (!profile || profile.is_approved === false) {
      return { data: [], lowStock: [], error: null };
    }

    const role = String(profile.role || 'VIEWER').toUpperCase();
    const locationId: string | null = profile?.location_id || null;
    const locationName: string = String(
      (profile?.locations as { name?: string } | null)?.name || ''
    ).trim();

    const notifications: AppNotification[] = [];

    // ── SCR BRANCH-SCOPED NOTIFICATIONS (Single parallel round-trip) ──
    if (role === 'SCR') {
      if (!locationId) {
        return { data: [], lowStock: [], error: null };
      }

      const [incomingRes, claimsAgainstRes, myClaimsRes, gzUpdatesRes] = await Promise.all([
        supabase
          .from('transactions')
          .select(`
            id,
            tracking_number,
            return_reason,
            created_at,
            from_loc:locations!from_location_id(name)
          `)
          .eq('type', 'OUTBOUND')
          .eq('to_location_id', locationId)
          .eq('shipment_status', 'PENDING')
          .order('created_at', { ascending: false })
          .limit(10),
        supabase
          .from('branch_pending_claims')
          .select(`
            id,
            serial_number,
            created_at,
            claiming_loc:locations!to_location_id(name)
          `)
          .eq('from_location_id', locationId)
          .eq('status', 'PENDING_CLAIM')
          .order('created_at', { ascending: false })
          .limit(10),
        supabase
          .from('branch_pending_claims')
          .select(`
            id,
            serial_number,
            status,
            resolved_at,
            created_at
          `)
          .eq('to_location_id', locationId)
          .in('status', ['APPROVED', 'REJECTED'])
          .order('resolved_at', { ascending: false })
          .limit(8),
        locationName
          ? supabase
              .from('ground_zero_verifications')
              .select('id, sku, status, reviewed_at, created_at')
              .ilike('branch', locationName)
              .in('status', ['APPROVED', 'REJECTED'])
              .order('reviewed_at', { ascending: false })
              .limit(6)
          : Promise.resolve({ data: [] }),
      ]);

      for (const sh of incomingRes.data || []) {
        notifications.push({
          id: `scr-incoming-${sh.id}`,
          type: 'INBOUND',
          title: 'Incoming Branch Shipment',
          description: `${sh.tracking_number || 'Transfer'} from ${sh.from_loc?.name || 'HQ/Branch'} is IN_TRANSIT to ${locationName || 'your branch'}. Tap to receive.`,
          timestamp: sh.created_at,
          linkUrl: `/scan?mode=receive`,
          severity: 'info',
        });
      }

      for (const cl of claimsAgainstRes.data || []) {
        notifications.push({
          id: `scr-claim-against-${cl.id}`,
          type: 'ALERT',
          title: 'Action Needed: Stock Claim Request',
          description: `${cl.claiming_loc?.name || 'Another branch'} claimed serial ${cl.serial_number} from your branch. Approve or reject in Receive.`,
          timestamp: cl.created_at,
          linkUrl: `/scan?mode=receive`,
          severity: 'warning',
        });
      }

      for (const cl of myClaimsRes.data || []) {
        const approved = cl.status === 'APPROVED';
        notifications.push({
          id: `scr-claim-resolved-${cl.id}-${cl.status}`,
          type: approved ? 'SALE_VERIFIED' : 'ALERT',
          title: approved ? 'Claim Approved' : 'Claim Rejected',
          description: `Your claim for serial ${cl.serial_number} was ${approved ? 'approved and added to your branch' : 'rejected'}.`,
          timestamp: cl.resolved_at || cl.created_at,
          linkUrl: `/scan?mode=receive`,
          severity: approved ? 'success' : 'critical',
        });
      }

      for (const gz of gzUpdatesRes.data || []) {
        const approved = gz.status === 'APPROVED';
        notifications.push({
          id: `scr-gz-${gz.id}-${gz.status}`,
          type: approved ? 'SALE_VERIFIED' : 'ALERT',
          title: approved ? 'Verify Mode Approved' : 'Verify Mode Needs Recheck',
          description: `SKU ${gz.sku} verification for ${locationName} was ${approved ? 'approved by Admin' : 'rejected — please re-verify'}.`,
          timestamp: gz.reviewed_at || gz.created_at,
          linkUrl: `/shs/ground-zero`,
          severity: approved ? 'success' : 'warning',
        });
      }

      notifications.sort((a, b) => toMs(b.timestamp) - toMs(a.timestamp));
      return { data: notifications.slice(0, 25), lowStock: [], error: null };
    }

    // ── HQ / ADMIN / VIEWER NOTIFICATIONS (Single parallel round-trip) ──
    const [
      recentInboundsRes,
      verifiedSalesRes,
      lowStockProductsRes,
      stockSummaryRes,
      pendingSalesRes,
      hqReturnsRes,
      openClaimsRes,
      shortfallsRes,
      pendingGzRes,
    ] = await Promise.all([
      supabase
        .from('transactions')
        .select(`
          id,
          tracking_number,
          created_at,
          notes,
          from_location_id,
          to_location_id,
          to_loc:locations!to_location_id(name),
          transaction_items(count)
        `)
        .eq('type', 'INBOUND')
        .order('created_at', { ascending: false })
        .limit(10),
      supabase
        .from('transactions')
        .select(`
          id,
          tracking_number,
          customer_name,
          route,
          sold_at,
          created_at,
          total_order_amount,
          transaction_items(count)
        `)
        .eq('type', 'OUTBOUND')
        .eq('verified', true)
        .in('route', ['B2B', 'B2C'])
        .order('created_at', { ascending: false })
        .limit(10),
      supabase
        .from('products')
        .select('sku, model_name, low_stock_threshold')
        .gt('low_stock_threshold', 0)
        .order('model_name', { ascending: true }),
      supabase
        .from('inventory_stock_summary')
        .select('sku, status, count'),
      supabase
        .from('transactions')
        .select(`
          id,
          tracking_number,
          customer_name,
          created_at
        `)
        .eq('type', 'OUTBOUND')
        .eq('verified', false)
        .in('route', ['B2B', 'B2C'])
        .order('created_at', { ascending: false })
        .limit(10),
      supabase
        .from('transactions')
        .select(`
          id,
          tracking_number,
          return_reason,
          linked_order_no,
          created_at,
          from_loc:locations!from_location_id(name),
          to_loc:locations!to_location_id(name, type)
        `)
        .in('return_reason', ['FAULTY_REPLACEMENT', 'FAULTY_DEFECT', 'REPOSSESSED'])
        .eq('shipment_status', 'PENDING')
        .order('created_at', { ascending: false })
        .limit(8),
      supabase
        .from('branch_pending_claims')
        .select(`
          id,
          serial_number,
          created_at,
          claiming_loc:locations!to_location_id(name),
          from_loc:locations!from_location_id(name)
        `)
        .eq('status', 'PENDING_CLAIM')
        .order('created_at', { ascending: false })
        .limit(8),
      supabase
        .from('transaction_accessory_items')
        .select('id, sku, sent_qty, received_qty, discrepancy_qty, created_at')
        .neq('discrepancy_qty', 0)
        .order('created_at', { ascending: false })
        .limit(8),
      supabase
        .from('ground_zero_verifications')
        .select('id, branch, sku, created_at')
        .eq('status', 'PENDING_REVIEW')
        .order('created_at', { ascending: false })
        .limit(8),
    ]);

    for (const ib of recentInboundsRes.data || []) {
      const itemCount = ib.transaction_items?.[0]?.count || 0;
      notifications.push({
        id: `inbound-${ib.id}`,
        type: 'INBOUND',
        title: 'New Inbound Onboarded',
        description: `${itemCount} unit(s) onboarded to ${ib.to_loc?.name || 'Warehouse'} (${ib.tracking_number || 'Batch'})`,
        timestamp: ib.created_at,
        linkUrl: `/inbound`,
        severity: 'info',
      });
    }

    for (const sale of verifiedSalesRes.data || []) {
      const units = sale.transaction_items?.[0]?.count || 0;
      // Use created_at (or sold_at only if newer than created_at) so backdated sale dates don't scramble feed order
      const effectiveTs =
        sale.sold_at && toMs(sale.sold_at) > toMs(sale.created_at)
          ? sale.sold_at
          : sale.created_at;
      notifications.push({
        id: `sale-${sale.id}`,
        type: 'SALE_VERIFIED',
        title: 'Order Verified & Turned to Sale',
        description: `${sale.customer_name || 'Customer'} • ${units} unit(s) verified as SOLD (${sale.route})`,
        timestamp: effectiveTs,
        linkUrl: `/sales`,
        severity: 'success',
      });
    }

    for (const ps of pendingSalesRes.data || []) {
      notifications.push({
        id: `pending-waybill-${ps.id}`,
        type: 'ALERT',
        title: 'Action Required: Waybill Pending',
        description: `Dispatch ${ps.tracking_number || ps.id.slice(0, 8)} for ${ps.customer_name || 'Customer'} requires document verification.`,
        timestamp: ps.created_at,
        linkUrl: `/outbound`,
        severity: 'warning',
      });
    }

    const scanNotifLink = role === 'ADMIN' ? '/scan?mode=receive' : '/scan/history';

    for (const hr of hqReturnsRes.data || []) {
      const reasonLabel =
        hr.return_reason === 'REPOSSESSED'
          ? 'Repossessed Return'
          : hr.return_reason === 'FAULTY_REPLACEMENT'
            ? 'Customer Replacement Return'
            : 'Faulty Device Return';
      notifications.push({
        id: `hq-return-${hr.id}`,
        type: 'ALERT',
        title: `Incoming ${reasonLabel}`,
        description: `${hr.tracking_number || 'Shipment'} from ${hr.from_loc?.name || 'Branch'} → ${hr.to_loc?.name || 'HQ'}${hr.linked_order_no ? ` (Order ${hr.linked_order_no})` : ''}.`,
        timestamp: hr.created_at,
        linkUrl: scanNotifLink,
        severity: hr.return_reason === 'REPOSSESSED' ? 'warning' : 'info',
      });
    }

    for (const cl of openClaimsRes.data || []) {
      notifications.push({
        id: `hq-claim-${cl.id}`,
        type: 'ALERT',
        title: 'Pending Branch Claim',
        description: `${cl.claiming_loc?.name || 'Branch'} claimed ${cl.serial_number} from ${cl.from_loc?.name || 'unknown branch'}.`,
        timestamp: cl.created_at,
        linkUrl: scanNotifLink,
        severity: 'warning',
      });
    }

    for (const sf of shortfallsRes.data || []) {
      notifications.push({
        id: `hq-shortfall-${sf.id}`,
        type: 'ALERT',
        title: 'Accessory Shortfall Flagged',
        description: `SKU ${sf.sku}: sent ${sf.sent_qty}, received ${sf.received_qty ?? 0}.`,
        timestamp: sf.created_at,
        linkUrl: scanNotifLink,
        severity: 'critical',
      });
    }

    if (role === 'ADMIN') {
      for (const gz of pendingGzRes.data || []) {
        notifications.push({
          id: `hq-gz-pending-${gz.id}`,
          type: 'ALERT',
          title: 'Ground Zero Verification Submitted',
          description: `${gz.branch} submitted verification for ${gz.sku} — awaiting Admin approval.`,
          timestamp: gz.created_at,
          linkUrl: `/shs/ground-zero`,
          severity: 'info',
        });
      }
    }

    // Persistent Low Stock states — separated from real-time event feed and deterministically sorted
    const lowStock: LowStockNotificationItem[] = [];
    const lowStockProducts = lowStockProductsRes.data || [];
    const summaryRows = stockSummaryRes.data || [];
    if (lowStockProducts.length > 0 && summaryRows.length > 0) {
      const everInboundedSkus = new Set<string>();
      const warehouseCounts: Record<string, number> = {};
      for (const row of summaryRows) {
        everInboundedSkus.add(row.sku);
        if (row.status === 'IN_WAREHOUSE') {
          warehouseCounts[row.sku] = (warehouseCounts[row.sku] || 0) + (Number(row.count) || 0);
        }
      }

      for (const prod of lowStockProducts) {
        if (!everInboundedSkus.has(prod.sku)) continue;
        const count = warehouseCounts[prod.sku] || 0;
        const threshold = Number(prod.low_stock_threshold) || 0;
        if (count < threshold) {
          lowStock.push({
            sku: prod.sku,
            modelName: prod.model_name || prod.sku,
            count,
            threshold,
            severity: count === 0 ? 'critical' : 'warning',
            linkUrl: `/inventory/${prod.sku}`,
          });
        }
      }

      // Deterministic severity order: 0-unit Out-of-Stock first, then lowest % of threshold, then SKU
      lowStock.sort((a, b) => {
        if (a.count === 0 && b.count > 0) return -1;
        if (b.count === 0 && a.count > 0) return 1;
        const ratioA = a.threshold > 0 ? a.count / a.threshold : 1;
        const ratioB = b.threshold > 0 ? b.count / b.threshold : 1;
        if (ratioA !== ratioB) return ratioA - ratioB;
        return a.modelName.localeCompare(b.modelName) || a.sku.localeCompare(b.sku);
      });
    }

    // Strictly newest-first chronological sort for all real-time notifications
    notifications.sort((a, b) => toMs(b.timestamp) - toMs(a.timestamp));

    return { data: notifications.slice(0, 30), lowStock, error: null };
  } catch (err: any) {
    return { data: [], lowStock: [], error: err.message || 'Failed to fetch notifications' };
  }
}
