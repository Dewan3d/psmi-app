'use server';

// ============================================================
// PSMI System — SHS Stock Integrity & Analytics Engine
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { getScrAssignedBranch, logAuditEvent } from '@/lib/auth/require-access';
import { normalizeShsBranchName, resolvePsmiLocationName } from '@/lib/shs/branch-aliases';
import { canonicalizeGroundZeroBranch } from '@/lib/shs/ground-zero-engine';
import { buildLiveBranchLedgerSnapshot } from '@/lib/shs/live-ledger-engine';
import type {
  BranchStockSummary,
  BranchCustodyInspectorData,
  StaffCustodyHistoryData,
  StaffTransactionRecord,
  StaffSaleHistoryItem,
  SkuBreakdownItem,
  StockMovementSheetData,
  StockMovementColumn,
  StockMovementRow,
  MovementEventType,
  DateActivityItem,
  SaleOrderDetailModalData,
  BranchOutboundRecord,
  BranchLastOutboundSummary,
  AllotmentTransferDetailModalData,
  ShsAnalyticsData,
} from '@/lib/types/shs';
import { syncScrapedCacheToSnapshotsAction } from '@/actions/shs/run-scraper';
import fs from 'fs';
import path from 'path';

const CACHE_FILE = path.resolve(process.cwd(), '../FISR/cache/transfers_detail_cache.json');

const SKU_LABELS: Record<string, string> = {
  'P-E60-UK-GN-BL-010-P0': 'Bluetti E60 Solar Home System',
  'P-E60-SA-GN-BL-010-P0': 'Bluetti E60 Solar Home System (SA)',
  'P-E40-SA-GN-BL-010-P0': 'Bluetti E40 Solar Home System',
  'P-P80-UK-GN-BL-010-P0': 'Bluetti P80 PayGo System',
  'P-P100-UK-GN-BL-010-P0': 'Bluetti P100 PayGo System',
  'P-P150-UK-GN-BL-010-P0': 'Bluetti P150 PayGo System',
  'P-P200-EU-BK-BL-010-P0': 'Bluetti P200 PayGo Power Station',
  'P-P200-SA-BK-BL-010-P0': 'Bluetti P200 PayGo Power Station (SA)',
  'P-P260-UK-GN-BL-010-P0': 'Bluetti P260 PayGo System',
  'P-P350-UK-GN-BL-010-P0': 'Bluetti P350 PayGo Power System',
  'P-P350-SA-GN-BL-010-P0': 'Bluetti P350 PayGo Power System (SA)',
  'P-P510-UK-GN-BL-010-P0': 'Bluetti P510 PayGo Power System',
  'P-AC180-UK-BK-BL-010-P0': 'Bluetti AC180 Portable Power Station',
  'P-AC200MAX-UK-BK-BL-00': 'Bluetti AC200MAX Expandable Power Station',
  'P-AC500-EU-GY-BL-010-P0': 'Bluetti AC500 Inverter Module',
  'P-B300S-UN-GY-BL-010-P0': 'Bluetti B300S Expansion Battery',
  'P-EP500P-EU-GY-BL-00': 'Bluetti EP500Pro Solar Power Station',
  'P-EP500P-UK-WH-BL-010': 'Bluetti EP500Pro Solar Power Station (UK)',
  'P-ASTAR1-UK-WH-BL-010-P0': 'Bluetti ASTAR-1 Solar System',
  'A-FN-BL-0224': 'Bluetti DC Standing Fan',
  'A-DCFAN-SA': 'Solar DC Standing Fan',
  'A-LCD-SA': 'Solar LCD Television',
  'A-LCD-UN-32IN-0199': '32-inch Solar LED TV',
  'A-LCD-UN-43IN-0343': '43-inch Solar LED TV',
  'A-RADIO-SA': 'Solar Rechargeable Radio',
  'A-FREEZER-UN-0215': 'Solar DC Chest Freezer',
  'P-PV50G-SA-BK-BL-010': '50W Solar Panel (PV50G)',
  'P-PV55-EU-BK-BL-010': '55W Solar Panel (PV55)',
  'P-PV75-EU-BK-BL-010': '75W Solar Panel (PV75)',
  'P-PV75G-SA-BK-BL-010': '75W Solar Panel (PV75G)',
  'P-PV100G-UN-WH-10': '100W Solar Panel (PV100G)',
  'P-PV110-EU-BK-BL-010': '110W Solar Panel (PV110)',
  'P-PV125G-SA-BK-BL-010': '125W Solar Panel (PV125G)',
};

function getSkuLabel(sku: string): string {
  const clean = String(sku || '').trim().toUpperCase();
  if (SKU_LABELS[clean]) return SKU_LABELS[clean];
  if (clean.startsWith('P-PV')) return `Solar Panel (${clean})`;
  if (clean.startsWith('A-')) return `SHS Accessory (${clean})`;
  if (clean.startsWith('P-')) return `Bluetti SHS Unit (${clean})`;
  return clean || 'SHS Equipment';
}

function normStaffName(s?: string | null): string {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export async function getBranchSummaries(): Promise<BranchStockSummary[]> {
  try {
    // Primary source: LIVE unified Supabase ledger (Ground Zero + Post-Cutoff CRM + /scan)
    try {
      const live = await buildLiveBranchLedgerSnapshot();
      if (live.hasLiveData && live.summaries.length > 0) {
        const scrBranch = await getScrAssignedBranch();
        if (scrBranch) {
          if (!scrBranch.locationName) return [];
          const targetCanon = (
            resolvePsmiLocationName(scrBranch.locationName) || scrBranch.locationName
          )
            .trim()
            .toLowerCase();
          return live.summaries.filter((r) => {
            const rowCanon = (resolvePsmiLocationName(r.branch) || r.branch).trim().toLowerCase();
            return rowCanon === targetCanon;
          });
        }
        return live.summaries;
      }
    } catch (liveErr) {
      console.error('Live branch summaries fallback warning:', liveErr);
    }

    const jsonPath = path.join(process.cwd(), 'src/lib/shs/reconciled_stock_data.json');
    const detailsPath = path.join(process.cwd(), 'src/lib/shs/branch_custody_details.json');

    let data: any = null;
    if (fs.existsSync(jsonPath)) {
      try {
        data = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
      } catch {
        data = null;
      }
    }

    // Automatically rebuild v3 double-entry custodial snapshot + inspector details if outdated
    if (!data || data.ledger_version !== 3 || !fs.existsSync(detailsPath)) {
      await syncScrapedCacheToSnapshotsAction();
      if (fs.existsSync(jsonPath)) {
        data = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
      }
    }

    if (!data) {
      return [];
    }

    const branchHolding: Record<string, number> = data.branch_holding || {};
    const branchRoleHolding: Record<string, { scr: number; tse: number; dsa: number; transit?: number }> =
      data.branch_role_holding || {};
    const branchParts: Record<string, number> = data.branch_parts || {};
    const branchStaffHolding: Record<string, Record<string, number>> =
      data.branch_staff_holding || {};
    const branchStaffRoles: Record<string, Record<string, 'SCR' | 'TSE' | 'DSA' | 'TRANSIT'>> =
      data.branch_staff_roles || {};
    const salesByBranch: Record<string, { total: number; last30: number }> = {
      ...(data.sales_by_branch || {}),
    };

    // Overlay LIVE 30-day paid sales directly from Supabase `shs_sales`
    // (on Vercel the static JSON snapshot is read-only, so live sales must come from Supabase)
    try {
      const admin = createAdminClient();
      const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const live30ByNorm = new Map<string, { canonical: string; count: number }>();

      const sPageSize = 1000;
      for (let from = 0; ; from += sPageSize) {
        const { data: recentSales, error: salesErr } = await admin
          .from('shs_sales')
          .select('branch, order_date, amount_paid')
          .gte('order_date', thirtyDaysAgoIso)
          .gt('amount_paid', 0)
          .range(from, from + sPageSize - 1);
        if (salesErr || !recentSales || recentSales.length === 0) break;
        for (const s of recentSales) {
          const canon = normalizeShsBranchName(s.branch, s.order_date);
          if (!canon || canon === 'Other') continue;
          const key = canon.toLowerCase();
          const prev = live30ByNorm.get(key);
          if (prev) prev.count += 1;
          else live30ByNorm.set(key, { canonical: canon, count: 1 });
        }
        if (recentSales.length < sPageSize) break;
      }

      if (live30ByNorm.size > 0) {
        const existingKeyMap = new Map<string, string>();
        for (const k of [...Object.keys(branchHolding), ...Object.keys(salesByBranch)]) {
          existingKeyMap.set(k.toLowerCase(), k);
        }
        for (const [normKey, info] of live30ByNorm.entries()) {
          const targetKey = existingKeyMap.get(normKey) || info.canonical;
          const prev = salesByBranch[targetKey] || { total: 0, last30: 0 };
          const delta = Math.max(0, info.count - (prev.last30 || 0));
          salesByBranch[targetKey] = {
            total: (prev.total || 0) + delta,
            last30: info.count,
          };
        }
      }
    } catch {
      // Fall back cleanly to static snapshot if Supabase query fails
    }

    const allBranchNames = Array.from(
      new Set([...Object.keys(branchHolding), ...Object.keys(salesByBranch)])
    ).filter(
      (b) =>
        b &&
        b !== 'Other' &&
        b !== 'Lagos HQ' &&
        b !== 'Central Warehouse' &&
        b !== 'Unassigned Custodians' &&
        b !== 'General / Field Custody'
    );

    allBranchNames.sort((a, b) => {
      const stockA = branchHolding[a] || 0;
      const stockB = branchHolding[b] || 0;
      if (stockB !== stockA) return stockB - stockA;
      return (salesByBranch[b]?.total || 0) - (salesByBranch[a]?.total || 0);
    });

    let detailsMap: Record<string, BranchCustodyInspectorData> | null = null;
    if (fs.existsSync(detailsPath)) {
      try {
        detailsMap = JSON.parse(fs.readFileSync(detailsPath, 'utf-8'));
      } catch {
        detailsMap = null;
      }
    }

    const results = allBranchNames.map((branch) => {
      const netUnits = branchHolding[branch] || 0;
      const parts = branchParts[branch] || 0;
      const sales = salesByBranch[branch] || { total: 0, last30: 0 };
      const staffMap = branchStaffHolding[branch] || {};
      const rolesMap = branchStaffRoles[branch] || {};
      const roleHolding = branchRoleHolding[branch];

      let scrCount = 0;
      let tseCount = 0;
      let dsaCount = 0;
      let transitCount = 0;

      if (roleHolding) {
        scrCount = roleHolding.scr || 0;
        tseCount = roleHolding.tse || 0;
        dsaCount = roleHolding.dsa || 0;
        transitCount = (roleHolding as any).transit || 0;
      } else {
        for (const [name, count] of Object.entries(staffMap)) {
          const r = rolesMap[name] || 'DSA';
          if (r === 'SCR') scrCount += count;
          else if (r === 'TSE') tseCount += count;
          else if (r === 'TRANSIT') transitCount += count;
          else dsaCount += count;
        }
      }

      const dailyRate = sales.last30 > 0 ? sales.last30 / 30 : 0.2;
      const daysLeft = netUnits > 0 ? Math.round(netUnits / (dailyRate || 1)) : 0;

      let replenishment_status: 'HEALTHY' | 'LOW_STOCK' | 'CRITICAL' = 'HEALTHY';
      if (netUnits === 0 || daysLeft < 7) replenishment_status = 'CRITICAL';
      else if (daysLeft < 20 || netUnits < 15) replenishment_status = 'LOW_STOCK';

      const suggested_replenishment_qty =
        replenishment_status === 'CRITICAL'
          ? Math.max(25, Math.round(dailyRate * 30) - netUnits)
          : replenishment_status === 'LOW_STOCK'
            ? Math.max(10, Math.round(dailyRate * 21) - netUnits)
            : 0;

      const staffList = Object.entries(staffMap);
      const staff_breakdown = staffList
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([name, units]) => ({
          name,
          role: (rolesMap[name] as any) || 'DSA',
          units,
        }));

      const inspectorBranch = detailsMap?.[branch];
      const defectiveCount = inspectorBranch?.defective_count || 0;

      return {
        branch,
        total_units: netUnits,
        scr_holding: scrCount,
        tse_holding: tseCount,
        dsa_holding: dsaCount,
        transit_holding: transitCount,
        defective_count: defectiveCount,
        accessories_count: parts,
        total_sales: sales.total,
        sales_rate_30d: sales.last30,
        days_of_stock_left: daysLeft,
        replenishment_status,
        suggested_replenishment_qty,
        staff_breakdown,
      };
    });

    // If the signed-in user is an SCR, return strictly their assigned branch only
    const scrBranch = await getScrAssignedBranch();
    if (scrBranch) {
      if (!scrBranch.locationName) return [];
      const targetCanon = (resolvePsmiLocationName(scrBranch.locationName) || scrBranch.locationName)
        .trim()
        .toLowerCase();
      return results.filter((r) => {
        const rowCanon = (resolvePsmiLocationName(r.branch) || r.branch).trim().toLowerCase();
        return rowCanon === targetCanon;
      });
    }

    return results;
  } catch (err) {
    console.error('Error reading reconciled stock data:', err);
    return [];
  }
}

// ── Fetch Item-Level Branch Custody Inspector Details ────────
export async function getBranchCustodyDetailsAction(
  branchName: string
): Promise<BranchCustodyInspectorData | null> {
  try {
    const scrBranch = await getScrAssignedBranch();
    if (scrBranch) {
      const targetCanon = (
        resolvePsmiLocationName(scrBranch.locationName) ||
        scrBranch.locationName ||
        ''
      )
        .trim()
        .toLowerCase();
      const reqCanon = (resolvePsmiLocationName(branchName) || branchName).trim().toLowerCase();
      if (!targetCanon || targetCanon !== reqCanon) {
        await logAuditEvent({
          tableName: 'shs_branch_custody',
          recordId: branchName,
          action: 'ACCESS_DENIED',
          userId: scrBranch.userId,
          newData: { reason: 'SCR_CROSS_BRANCH_VIEW', assigned: scrBranch.locationName, requested: branchName },
        });
        return null;
      }
    }
    // Primary source: LIVE unified Supabase ledger (Ground Zero + Post-Cutoff CRM + /scan)
    try {
      const live = await buildLiveBranchLedgerSnapshot();
      if (live.hasLiveData) {
        if (live.detailsByBranch[branchName]) {
          return live.detailsByBranch[branchName];
        }
        const cleanTarget = branchName.trim().toLowerCase();
        const canonTarget = canonicalizeGroundZeroBranch(branchName).branch.trim().toLowerCase();
        for (const [k, val] of Object.entries(live.detailsByBranch)) {
          const kl = k.trim().toLowerCase();
          if (kl === cleanTarget || kl === canonTarget) {
            return val;
          }
        }
      }
    } catch (liveErr) {
      console.error('Live branch custody details fallback warning:', liveErr);
    }

    const detailsPath = path.join(process.cwd(), 'src/lib/shs/branch_custody_details.json');
    if (!fs.existsSync(detailsPath)) {
      await syncScrapedCacheToSnapshotsAction();
    }
    if (!fs.existsSync(detailsPath)) {
      return null;
    }

    const raw = fs.readFileSync(detailsPath, 'utf-8');
    const allDetails: Record<string, BranchCustodyInspectorData> = JSON.parse(raw);

    if (allDetails[branchName]) {
      return allDetails[branchName];
    }

    const cleanTarget = branchName.trim().toLowerCase();
    for (const [k, val] of Object.entries(allDetails)) {
      if (k.trim().toLowerCase() === cleanTarget) {
        return val;
      }
    }
    return null;
  } catch (err) {
    console.error('Error loading branch custody details:', err);
    return null;
  }
}

// ── Fetch Complete Transaction & Custody History for a Single Staff Member ──
export async function getStaffCustodyHistoryAction(
  branchName: string,
  staffName: string
): Promise<StaffCustodyHistoryData | null> {
  try {
    const targetNorm = normStaffName(staffName);
    if (!targetNorm) return null;

    const branchDetails = await getBranchCustodyDetailsAction(branchName);
    const custodianMatch = branchDetails?.custodians.find(
      (c) => normStaffName(c.name) === targetNorm
    );

    const transactions: StaffTransactionRecord[] = [];
    let totalInboundUnits = 0;
    let totalOutboundUnits = 0;
    let totalInboundAccessories = 0;
    let totalOutboundAccessories = 0;

    // Load transfer history live from Supabase (works on Vercel & local; falls back to CACHE_FILE if empty)
    let loadedFromSupabase = false;
    try {
      const admin = createAdminClient();
      const safeName = staffName.trim().replace(/[,%()]/g, '');
      if (safeName && !safeName.toLowerCase().includes('branch store')) {
        const [{ data: inboundTr }, { data: outboundTr }] = await Promise.all([
          admin
            .from('shs_transfers')
            .select('allot_no, allot_time, sender, receiver, allot_status')
            .ilike('receiver', safeName)
            .order('allot_time', { ascending: false })
            .limit(150),
          admin
            .from('shs_transfers')
            .select('allot_no, allot_time, sender, receiver, allot_status')
            .ilike('sender', safeName)
            .order('allot_time', { ascending: false })
            .limit(150),
        ]);

        const combined = new Map<string, any>();
        for (const t of [...(inboundTr || []), ...(outboundTr || [])]) {
          const st = String(t.allot_status || '').trim();
          if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
          if (!combined.has(t.allot_no)) combined.set(t.allot_no, t);
        }

        const allotNos = Array.from(combined.keys());
        if (allotNos.length > 0) {
          loadedFromSupabase = true;
          const itemsByAllot = new Map<string, any[]>();
          for (let i = 0; i < allotNos.length; i += 100) {
            const { data: items } = await admin
              .from('shs_transfer_items')
              .select('allot_no, serial_number, paygo_no, sku, is_serialized, quantity, status')
              .in('allot_no', allotNos.slice(i, i + 100));
            for (const it of items || []) {
              const st = String(it.status || '').trim();
              if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
              const arr = itemsByAllot.get(it.allot_no) || [];
              arr.push(it);
              itemsByAllot.set(it.allot_no, arr);
            }
          }

          for (const [allotNo, order] of combined.entries()) {
            const senderRaw = String(order.sender || '').trim();
            const receiverRaw = String(order.receiver || '').trim();
            const isInbound = normStaffName(receiverRaw) === targetNorm;
            const direction: 'INBOUND' | 'OUTBOUND' = isInbound ? 'INBOUND' : 'OUTBOUND';
            const counterparty = isInbound ? senderRaw || 'Lagos HQ' : receiverRaw || 'Branch Staff';

            const rawItems = itemsByAllot.get(allotNo) || [];
            const devices = rawItems
              .filter((it) => it.is_serialized !== false && Boolean(it.serial_number))
              .map((it) => {
                const sku = String(it.sku || '').trim().toUpperCase();
                return {
                  sn: String(it.serial_number || '').trim(),
                  paygo_no: String(it.paygo_no || '').trim() || null,
                  sku,
                  label: getSkuLabel(sku),
                  status: String(it.status || order.allot_status || 'Completed').trim(),
                };
              });

            const accCounter = new Map<string, number>();
            for (const it of rawItems) {
              if (it.is_serialized !== false && it.serial_number) continue;
              const sku = String(it.sku || '').trim().toUpperCase();
              const qty = Number(it.quantity) || 1;
              if (!sku || qty <= 0) continue;
              accCounter.set(sku, (accCounter.get(sku) || 0) + qty);
            }

            const accessories: SkuBreakdownItem[] = Array.from(accCounter.entries()).map(
              ([sku, quantity]) => ({
                sku,
                label: getSkuLabel(sku),
                quantity,
              })
            );

            const unitsCount = devices.length;
            const accessoriesCount = accessories.reduce((acc, a) => acc + a.quantity, 0);
            if (isInbound) {
              totalInboundUnits += unitsCount;
              totalInboundAccessories += accessoriesCount;
            } else {
              totalOutboundUnits += unitsCount;
              totalOutboundAccessories += accessoriesCount;
            }

            transactions.push({
              allot_no: allotNo,
              allot_time: String(order.allot_time || '').trim(),
              direction,
              sender: senderRaw,
              receiver: receiverRaw,
              counterparty,
              status: String(order.allot_status || 'Inbound Completed').trim(),
              units_count: unitsCount,
              accessories_count: accessoriesCount,
              devices,
              accessories,
            });
          }
        }
      }
    } catch {
      // Fall back to local cache if present
    }

    if (!loadedFromSupabase && fs.existsSync(CACHE_FILE)) {
      const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
      for (const [allotNo, order] of Object.entries(cache) as any) {
        const orderStatus = String(order.allot_status || '').trim();
        if (orderStatus === 'Reject Inventory Entry' || orderStatus === 'Draft') continue;

        const senderRaw = String(order.sender || '').trim();
        const receiverRaw = String(order.receiver || '').trim();
        const sNorm = normStaffName(senderRaw);
        const rNorm = normStaffName(receiverRaw);

        const isInbound = rNorm === targetNorm;
        const isOutbound = sNorm === targetNorm;
        if (!isInbound && !isOutbound) continue;

        const direction: 'INBOUND' | 'OUTBOUND' = isInbound ? 'INBOUND' : 'OUTBOUND';
        const counterparty = isInbound ? senderRaw || 'Lagos HQ' : receiverRaw || 'Branch Staff';

        const devices = (order.paygo_products || [])
          .filter((eq: any) => {
            const st = String(eq.status || '').trim();
            return st !== 'Reject Inventory Entry' && st !== 'Draft';
          })
          .map((eq: any) => {
            const sku = String(eq.sku || '').trim().toUpperCase();
            return {
              sn: String(eq.sn || '').trim(),
              paygo_no: String(eq.paygo_no || '').trim() || null,
              sku,
              label: getSkuLabel(sku),
              status: String(eq.status || orderStatus || 'Completed').trim(),
            };
          })
          .filter((d: any) => Boolean(d.sn));

        const accCounter = new Map<string, number>();
        for (const pt of order.parts_products || []) {
          const sku = String(pt.sku || '').trim().toUpperCase();
          const qty = Number(pt.quantity) || 0;
          if (!sku || qty <= 0) continue;
          accCounter.set(sku, (accCounter.get(sku) || 0) + qty);
        }

        const accessories: SkuBreakdownItem[] = Array.from(accCounter.entries()).map(
          ([sku, quantity]) => ({
            sku,
            label: getSkuLabel(sku),
            quantity,
          })
        );

        const unitsCount = devices.length;
        const accessoriesCount = accessories.reduce((acc, a) => acc + a.quantity, 0);

        if (isInbound) {
          totalInboundUnits += unitsCount;
          totalInboundAccessories += accessoriesCount;
        } else {
          totalOutboundUnits += unitsCount;
          totalOutboundAccessories += accessoriesCount;
        }

        transactions.push({
          allot_no: String(order.allot_no || allotNo).trim(),
          allot_time: String(order.allot_time || '').trim(),
          direction,
          sender: senderRaw,
          receiver: receiverRaw,
          counterparty,
          status: orderStatus || 'Inbound Completed',
          units_count: unitsCount,
          accessories_count: accessoriesCount,
          devices,
          accessories,
        });
      }
    }

    // Sort newest transactions first
    transactions.sort((a, b) => {
      if (a.allot_time !== b.allot_time) return b.allot_time.localeCompare(a.allot_time);
      return b.allot_no.localeCompare(a.allot_no);
    });

    // Query customer sales attributed to this staff member in Supabase
    const sales: StaffSaleHistoryItem[] = [];
    try {
      const admin = createAdminClient();
      const [{ data: byDsa }, { data: byComm }] = await Promise.all([
        admin
          .from('shs_sales')
          .select(
            'order_no, order_date, customer_name, sn, product_name, product_detail, order_status, amount_paid'
          )
          .ilike('dsa_name', staffName.trim())
          .limit(300),
        admin
          .from('shs_sales')
          .select(
            'order_no, order_date, customer_name, sn, product_name, product_detail, order_status, amount_paid'
          )
          .ilike('commission_name', staffName.trim())
          .limit(300),
      ]);

      const seenOrders = new Set<string>();
      for (const row of [...(byDsa || []), ...(byComm || [])]) {
        const ordNo = String(row.order_no || '').trim();
        if (!ordNo || seenOrders.has(ordNo)) continue;
        seenOrders.add(ordNo);
        const isPaid =
          Number(row.amount_paid || 0) > 0 &&
          !String(row.order_status || '').toLowerCase().includes('pending');
        sales.push({
          order_no: ordNo,
          order_date: String(row.order_date || ''),
          customer_name: row.customer_name || null,
          sn: row.sn || null,
          product_name: row.product_name || null,
          product_detail: row.product_detail || null,
          order_status: row.order_status || null,
          amount_paid: row.amount_paid ?? null,
          is_verified_paid: isPaid,
        });
      }
      sales.sort((a, b) => b.order_date.localeCompare(a.order_date));
    } catch {
      // Non-fatal if Supabase sales query fails
    }

    return {
      staff_name: custodianMatch?.name || staffName,
      role: custodianMatch?.role || 'DSA',
      branch: branchName,
      net_units: custodianMatch?.units ?? Math.max(0, totalInboundUnits - totalOutboundUnits),
      raw_inbound_units: custodianMatch?.raw_inbound_units ?? totalInboundUnits,
      total_inbound_units: totalInboundUnits,
      total_outbound_units: totalOutboundUnits,
      deducted_sales_count: custodianMatch?.deducted_sales_count ?? 0,
      net_accessories_count:
        custodianMatch?.accessories_count ??
        Math.max(0, totalInboundAccessories - totalOutboundAccessories),
      total_inbound_accessories: totalInboundAccessories,
      total_outbound_accessories: totalOutboundAccessories,
      active_devices: custodianMatch?.devices || [],
      active_accessories: custodianMatch?.accessories || [],
      transactions,
      sales,
    };
  } catch (err) {
    console.error('Error loading staff custody history:', err);
    return null;
  }
}

// ── Search Device Journey by Serial Number ───────────────────
export async function searchDeviceJourney(serialNumber: string) {
  const admin = createAdminClient();
  const cleanSn = serialNumber.trim();
  const cleanSnLower = cleanSn.toLowerCase();

  const { data: items } = await admin
    .from('shs_transfer_items')
    .select('*, shs_transfers(*)')
    .eq('serial_number', cleanSn);

  const transfersList: Array<{
    allotNo: string;
    allotTime: string;
    sender: string;
    receiver: string;
    fromBranch?: string | null;
    toBranch?: string | null;
    status: string;
    sku: string;
  }> = (items || []).map((i) => ({
    allotNo: i.allot_no,
    allotTime: i.shs_transfers?.allot_time,
    sender: i.shs_transfers?.sender,
    receiver: i.shs_transfers?.receiver,
    fromBranch: i.shs_transfers?.from_branch,
    toBranch: i.shs_transfers?.to_branch,
    status: i.shs_transfers?.allot_status,
    sku: i.sku,
  }));

  if (transfersList.length === 0 && fs.existsSync(CACHE_FILE)) {
    try {
      const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
      for (const [allotNo, order] of Object.entries(cache) as any) {
        for (const eq of order.paygo_products || []) {
          const eqSn = String(eq.sn || '').trim().toLowerCase();
          const eqPaygo = String(eq.paygo_no || '').trim().toLowerCase();
          if (eqSn === cleanSnLower || (eqPaygo && eqPaygo === cleanSnLower)) {
            transfersList.push({
              allotNo: order.allot_no || allotNo,
              allotTime: order.allot_time || '',
              sender: String(order.sender || '').trim(),
              receiver: String(order.receiver || '').trim(),
              fromBranch: null,
              toBranch: null,
              status: order.allot_status || eq.status || 'Inbound Completed',
              sku: eq.sku || '',
            });
          }
        }
      }
      transfersList.sort((a, b) =>
        String(a.allotTime || '').localeCompare(String(b.allotTime || ''))
      );
    } catch (e) {
      console.error('Error searching local transfer cache:', e);
    }
  }

  const { data: sale } = await admin
    .from('shs_sales')
    .select('*')
    .ilike('sn', cleanSn)
    .maybeSingle();

  const isPaid =
    sale &&
    Number(sale.amount_paid || 0) > 0 &&
    !String(sale.order_status || '').toLowerCase().includes('pending');

  return {
    serialNumber: cleanSn,
    isPaidSale: Boolean(isPaid),
    isPendingPayment: Boolean(sale && !isPaid),
    transfers: transfersList,
    sale: sale || null,
  };
}

// ── List Post-Cutoff Lagos HQ Outbounds & Verification Status ─
export async function getPostCutoffLagosOutbounds() {
  const jsonPath = path.join(process.cwd(), 'src/lib/shs/post_cutoff_orders.json');
  if (!fs.existsSync(jsonPath)) return [];

  const orders = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
  const admin = createAdminClient();

  const { data: psmiTxns } = await admin
    .from('transactions')
    .select('id, notes, created_at, to_location_id, locations!to_location_id(name)')
    .eq('type', 'OUTBOUND');

  const txnNotes = (psmiTxns || []).map((t) => String(t.notes || ''));

  return orders.map((o: any) => {
    const alreadyDispatched = txnNotes.some((n) => n.includes(o.allot_no));
    return {
      allot_no: o.allot_no,
      allot_time: o.allot_time,
      sender: o.sender,
      receiver: o.receiver,
      to_branch: o.to_branch || null,
      units_count: Number(o.units_count) || 0,
      parts_count: Number(o.parts_count) || 0,
      alreadyDispatched,
      status: alreadyDispatched ? 'ALREADY_DISPATCHED' : 'UNVERIFIED / PENDING_REVIEW',
    };
  });
}

// ============================================================
// Fast In-Memory Ledger Index Cache (60-second TTL)
// ============================================================
interface LedgerIndexCache {
  timestamp: number;
  staffBranch: Map<string, string>;
  staffRole: Map<string, 'SCR' | 'TSE' | 'DSA' | 'TRANSIT'>;
  displayNames: Map<string, string>;
  validOrders: any[];
  paidSales: Array<{
    order_no: string;
    order_date: string;
    dateOnly: string;
    branch: string;
    agentNorm: string;
    agentDisplay: string;
    sn: string;
    product_name: string;
    product_detail: string;
  }>;
  snToSkuMap: Map<string, string>;
  knownPartSkus: Set<string>;
}

let cachedLedgerIndex: LedgerIndexCache | null = null;

function isHqName(name?: string | null): boolean {
  const n = normStaffName(name);
  return (
    n === 'central warehouse' ||
    n === 'lagos hq' ||
    n.includes('central warehouse') ||
    n.includes('lagos hq')
  );
}

function formatDdMmYyyy(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const clean = String(dateStr).trim();
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  const d = new Date(clean);
  if (Number.isNaN(d.getTime())) return clean;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}

function isAccessorySku(sku: string, knownPartSkus?: Set<string>): boolean {
  const clean = String(sku || '').trim().toUpperCase();
  if (knownPartSkus?.has(clean)) return true;
  return (
    clean.startsWith('A-') ||
    clean.startsWith('P-PV') ||
    clean.startsWith('P-B300') ||
    clean.includes('PANEL') ||
    clean.includes('FAN') ||
    clean.includes('TV')
  );
}

export async function invalidateShsLedgerCache(): Promise<void> {
  cachedLedgerIndex = null;
}

async function getOrBuildLedgerIndex(): Promise<LedgerIndexCache> {
  if (cachedLedgerIndex && Date.now() - cachedLedgerIndex.timestamp < 60_000) {
    return cachedLedgerIndex;
  }

  const staffBranch = new Map<string, string>();
  const staffRole = new Map<string, 'SCR' | 'TSE' | 'DSA' | 'TRANSIT'>();
  const displayNames = new Map<string, string>();
  const snToSkuMap = new Map<string, string>();
  const knownPartSkus = new Set<string>();

  // 1. Seed staff -> branch and staff -> role from pre-reconciled snapshot first (instant & comprehensive)
  const reconciledPath = path.join(process.cwd(), 'src/lib/shs/reconciled_stock_data.json');
  if (fs.existsSync(reconciledPath)) {
    try {
      const snap = JSON.parse(fs.readFileSync(reconciledPath, 'utf-8'));
      const rolesByBranch: Record<string, Record<string, 'SCR' | 'TSE' | 'DSA'>> =
        snap.branch_staff_roles || {};
      for (const [br, map] of Object.entries(rolesByBranch)) {
        for (const [rawName, role] of Object.entries(map)) {
          const n = normStaffName(rawName);
          if (!n) continue;
          displayNames.set(n, rawName);
          if (br && br !== 'Other') staffBranch.set(n, br);
          staffRole.set(n, role);
        }
      }
    } catch {
      // ignore
    }
  }

  // Also seed from branch_custody_details.json
  const detailsPath = path.join(process.cwd(), 'src/lib/shs/branch_custody_details.json');
  if (fs.existsSync(detailsPath)) {
    try {
      const detailsMap: Record<string, BranchCustodyInspectorData> = JSON.parse(
        fs.readFileSync(detailsPath, 'utf-8')
      );
      for (const [br, bData] of Object.entries(detailsMap)) {
        for (const c of bData.custodians || []) {
          const n = normStaffName(c.name);
          if (!n) continue;
          displayNames.set(n, c.name);
          if (br && br !== 'Other') staffBranch.set(n, br);
          staffRole.set(n, c.role);
        }
      }
    } catch {
      // ignore
    }
  }

  // 2. Load Supabase roster & sales rows
  const admin = createAdminClient();
  const sStep = 1000;
  let sFrom = 0;
  while (true) {
    const { data } = await admin
      .from('shs_staff_roster')
      .select('staff_name, branch, role')
      .range(sFrom, sFrom + sStep - 1);
    if (!data || data.length === 0) break;
    for (const row of data) {
      const n = normStaffName(row.staff_name);
      if (!n) continue;
      if (!displayNames.has(n)) displayNames.set(n, row.staff_name.trim());
      if (row.branch && row.branch.trim() !== 'Other' && !staffBranch.has(n)) {
        staffBranch.set(n, row.branch.trim());
      }
      const rUpper = String(row.role || '').toUpperCase();
      if (!staffRole.has(n)) {
        if (rUpper.includes('SCR')) staffRole.set(n, 'SCR');
        else if (rUpper.includes('TSE')) staffRole.set(n, 'TSE');
        else staffRole.set(n, 'DSA');
      }
    }
    if (data.length < sStep) break;
    sFrom += sStep;
  }

  // 3. Parse transfers_detail_cache.json (local historical cache if present)
  const validOrders: any[] = [];
  const seenAllots = new Set<string>();
  if (fs.existsSync(CACHE_FILE)) {
    try {
      const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
      for (const [allotNo, order] of Object.entries(cache) as any) {
        const st = String(order.allot_status || '').trim();
        if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
        const allotTime = String(order.allot_time || '').trim();
        const dateOnly = allotTime.slice(0, 10);
        const cleanNo = String(order.allot_no || allotNo).trim();
        seenAllots.add(cleanNo);
        for (const eq of order.paygo_products || []) {
          const sn = String(eq.sn || '').trim();
          const sku = String(eq.sku || '').trim().toUpperCase();
          if (sn && sku) snToSkuMap.set(sn, sku);
        }
        for (const pt of order.parts_products || []) {
          const sku = String(pt.sku || '').trim().toUpperCase();
          if (sku) knownPartSkus.add(sku);
        }
        validOrders.push({
          ...order,
          allot_no: cleanNo,
          allot_time: allotTime,
          dateOnly,
        });
      }
    } catch (e) {
      console.error('Error reading transfers cache in getOrBuildLedgerIndex:', e);
    }
  }

  // 3b. Merge cloud-synced transfers from Supabase (shs_transfers + shs_transfer_items)
  // On local dev this brings in all orders synced after the JSON cache; on Vercel it is the primary source.
  try {
    const cloudCutoff = seenAllots.size > 0 ? '2026-11-20T00:00:00Z' : '2026-09-29T00:00:00Z';
    const cloudTransfers: any[] = [];
    for (let tFrom = 0; ; tFrom += sStep) {
      const { data: tRows } = await admin
        .from('shs_transfers')
        .select('allot_no, allot_time, allot_status, sender, receiver, from_branch, to_branch')
        .gte('allot_time', cloudCutoff)
        .range(tFrom, tFrom + sStep - 1);
      if (!tRows || tRows.length === 0) break;
      for (const tr of tRows) {
        const cleanNo = String(tr.allot_no || '').trim();
        if (!cleanNo || seenAllots.has(cleanNo)) continue;
        const st = String(tr.allot_status || '').trim();
        if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
        cloudTransfers.push(tr);
      }
      if (tRows.length < sStep) break;
    }

    if (cloudTransfers.length > 0) {
      const missingNos = cloudTransfers.map((t) => String(t.allot_no).trim());
      const itemsByAllot = new Map<string, { paygo: any[]; parts: any[] }>();

      for (let i = 0; i < missingNos.length; i += 100) {
        const chunk = missingNos.slice(i, i + 100);
        const { data: itemRows } = await admin
          .from('shs_transfer_items')
          .select('allot_no, is_serialized, serial_number, paygo_no, sku, quantity, status')
          .in('allot_no', chunk);

        for (const it of itemRows || []) {
          const aNo = String(it.allot_no || '').trim();
          let bucket = itemsByAllot.get(aNo);
          if (!bucket) {
            bucket = { paygo: [], parts: [] };
            itemsByAllot.set(aNo, bucket);
          }
          const sku = String(it.sku || '').trim().toUpperCase();
          if (it.is_serialized && it.serial_number) {
            const sn = String(it.serial_number).trim();
            if (sn && sku) snToSkuMap.set(sn, sku);
            bucket.paygo.push({
              sn,
              paygo_no: it.paygo_no || '',
              sku: it.sku || '',
              quantity: Number(it.quantity || 1),
              status: it.status || '',
            });
          } else if (sku) {
            knownPartSkus.add(sku);
            bucket.parts.push({
              sku: it.sku || '',
              quantity: Number(it.quantity || 0),
            });
          }
        }
      }

      for (const tr of cloudTransfers) {
        const cleanNo = String(tr.allot_no).trim();
        seenAllots.add(cleanNo);
        const allotTime = String(tr.allot_time || '')
          .replace('T', ' ')
          .replace(/(\.\d+)?(\+00:00|Z)$/, '')
          .trim();
        const dateOnly = allotTime.slice(0, 10);
        const bucket = itemsByAllot.get(cleanNo) || { paygo: [], parts: [] };

        validOrders.push({
          allot_no: cleanNo,
          allot_time: allotTime,
          allot_status: tr.allot_status || '',
          sender: tr.sender || '',
          receiver: tr.receiver || '',
          dateOnly,
          paygo_products: bucket.paygo,
          parts_products: bucket.parts,
        });
      }
    }
  } catch (e) {
    console.error('Error merging cloud shs_transfers in getOrBuildLedgerIndex:', e);
  }

  validOrders.sort((a, b) => {
    if (a.allot_time !== b.allot_time) return a.allot_time.localeCompare(b.allot_time);
    return a.allot_no.localeCompare(b.allot_no);
  });

  // 4. Fetch verified paid sales
  const paidSales: LedgerIndexCache['paidSales'] = [];
  let saleFrom = 0;
  while (true) {
    const { data: sales } = await admin
      .from('shs_sales')
      .select(
        'order_no, order_date, branch, dsa_name, commission_name, sn, product_name, product_detail, order_status, amount_paid'
      )
      .range(saleFrom, saleFrom + sStep - 1);
    if (!sales || sales.length === 0) break;
    for (const s of sales) {
      const isPaid =
        Number(s.amount_paid || 0) > 0 &&
        !String(s.order_status || '').toLowerCase().includes('pending');
      if (!isPaid) continue;

      const rawAgent = String(s.commission_name || s.dsa_name || 'DSA Agent').trim();
      const agentNorm = normStaffName(rawAgent);
      const branch =
        (s.branch && s.branch.trim() !== 'Other' ? s.branch.trim() : '') ||
        (agentNorm ? staffBranch.get(agentNorm) : '') ||
        'Other';

      if (agentNorm && branch !== 'Other' && !staffBranch.has(agentNorm)) {
        staffBranch.set(agentNorm, branch);
      }

      const rawDate = String(s.order_date || '').trim();
      let dateOnly = rawDate.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
        const parsed = new Date(rawDate);
        if (!Number.isNaN(parsed.getTime())) {
          dateOnly = parsed.toISOString().slice(0, 10);
        }
      }

      paidSales.push({
        order_no: String(s.order_no || '').trim(),
        order_date: rawDate,
        dateOnly,
        branch,
        agentNorm,
        agentDisplay: displayNames.get(agentNorm) || rawAgent,
        sn: String(s.sn || '').trim(),
        product_name: String(s.product_name || '').trim(),
        product_detail: String(s.product_detail || '').trim(),
      });
    }
    if (sales.length < sStep) break;
    saleFrom += sStep;
  }

  paidSales.sort((a, b) => {
    if (a.order_date !== b.order_date) return a.order_date.localeCompare(b.order_date);
    return a.order_no.localeCompare(b.order_no);
  });

  cachedLedgerIndex = {
    timestamp: Date.now(),
    staffBranch,
    staffRole,
    displayNames,
    validOrders,
    paidSales,
    snToSkuMap,
    knownPartSkus,
  };

  return cachedLedgerIndex;
}

// ── 1. Comprehensive Branch Outbounds & Logistics Records ───
export async function getBranchOutboundsLogAction(): Promise<{
  recordedOutbounds: BranchOutboundRecord[];
  pendingOrIssueOutbounds: BranchOutboundRecord[];
  branchLastSent: BranchLastOutboundSummary[];
}> {
  try {
    const idx = await getOrBuildLedgerIndex();
    const admin = createAdminClient();

    const { data: psmiTxns } = await admin
      .from('transactions')
      .select('id, notes, created_at')
      .eq('type', 'OUTBOUND');

    const txnNotes = (psmiTxns || []).map((t) => String(t.notes || ''));

    const allHqOutbounds: BranchOutboundRecord[] = [];
    const branchSummaryMap = new Map<string, BranchLastOutboundSummary>();

    // Walk validOrders in reverse (newest first)
    for (let i = idx.validOrders.length - 1; i >= 0; i--) {
      const o = idx.validOrders[i];
      const senderRaw = String(o.sender || '').trim();
      const receiverRaw = String(o.receiver || '').trim();
      if (!isHqName(senderRaw) || isHqName(receiverRaw)) continue;

      const rNorm = normStaffName(receiverRaw);
      const toBranch = idx.staffBranch.get(rNorm) || 'Other';
      const allotNo = String(o.allot_no || '').trim();
      const allotTime = String(o.allot_time || '').trim();
      const formattedDate = formatDdMmYyyy(allotTime);

      const unitsList = (o.paygo_products || []).filter((eq: any) => {
        const st = String(eq.status || '').trim();
        return st !== 'Reject Inventory Entry' && st !== 'Draft';
      });
      const unitsCount = unitsList.length;

      let partsCount = 0;
      const skuCounts = new Map<string, number>();
      for (const eq of unitsList) {
        const sku = String(eq.sku || '').trim().toUpperCase();
        if (sku) skuCounts.set(sku, (skuCounts.get(sku) || 0) + 1);
      }
      for (const pt of o.parts_products || []) {
        const q = Number(pt.quantity) || 0;
        const sku = String(pt.sku || '').trim().toUpperCase();
        if (q > 0) {
          partsCount += q;
          if (sku) skuCounts.set(sku, (skuCounts.get(sku) || 0) + q);
        }
      }

      const skuSummary = Array.from(skuCounts.entries())
        .slice(0, 3)
        .map(([sku, q]) => `${sku} (×${q})`)
        .join(', ');

      const isPostCutoff = allotTime >= '2026-09-29';
      const alreadyDispatched = txnNotes.some((n) => n.includes(allotNo));
      const isUnmappedBranch = !toBranch || toBranch === 'Other';
      const isEmptyOrder = unitsCount === 0 && partsCount === 0;
      const hasIssue = isUnmappedBranch || isEmptyOrder;

      let issueReason: string | null = null;
      if (isUnmappedBranch) {
        issueReason = `Recipient "${receiverRaw}" is not mapped to a branch in the staff roster`;
      } else if (isEmptyOrder) {
        issueReason = 'Allotment order contains 0 units and 0 accessories';
      }

      let status: BranchOutboundRecord['status'] = 'RECORDED_HISTORICAL';
      if (hasIssue && isPostCutoff) {
        status = 'ISSUE_NEEDS_REVIEW';
      } else if (alreadyDispatched) {
        status = 'RECORDED_SYNCED';
      } else if (isPostCutoff) {
        status = 'PENDING_PROCESS';
      } else {
        status = 'RECORDED_HISTORICAL';
      }

      const rec: BranchOutboundRecord = {
        allot_no: allotNo,
        allot_time: allotTime,
        formatted_date: formattedDate,
        sender: senderRaw || 'Central Warehouse',
        receiver: receiverRaw,
        to_branch: toBranch,
        units_count: unitsCount,
        parts_count: partsCount,
        sku_summary: skuSummary || 'Standard SHS Shipment',
        is_post_cutoff: isPostCutoff,
        alreadyDispatched,
        hasIssue,
        issueReason,
        status,
      };

      allHqOutbounds.push(rec);

      if (toBranch && toBranch !== 'Other') {
        const existing = branchSummaryMap.get(toBranch);
        if (!existing) {
          branchSummaryMap.set(toBranch, {
            branch: toBranch,
            last_allot_no: allotNo,
            last_allot_time: allotTime,
            last_formatted_date: formattedDate,
            last_receiver: receiverRaw,
            last_units: unitsCount,
            last_parts: partsCount,
            total_shipments: 1,
            total_units_sent: unitsCount,
            total_parts_sent: partsCount,
          });
        } else {
          existing.total_shipments += 1;
          existing.total_units_sent += unitsCount;
          existing.total_parts_sent += partsCount;
        }
      }
    }

    // Recorded outbounds: all valid HQ -> Branch shipments (excluding empty/broken orders)
    const recordedOutbounds = allHqOutbounds.filter((o) => !o.hasIssue);

    // Pending or Issue outbounds (at the bottom so admins can process or resolve them)
    const pendingOrIssueOutbounds = allHqOutbounds.filter(
      (o) => (o.is_post_cutoff && !o.alreadyDispatched) || (o.hasIssue && o.is_post_cutoff)
    );

    const branchLastSent = Array.from(branchSummaryMap.values()).sort((a, b) =>
      b.last_allot_time.localeCompare(a.last_allot_time)
    );

    return {
      recordedOutbounds,
      pendingOrIssueOutbounds,
      branchLastSent,
    };
  } catch (err) {
    console.error('Error building branch outbounds log:', err);
    return {
      recordedOutbounds: [],
      pendingOrIssueOutbounds: [],
      branchLastSent: [],
    };
  }
}

// ── 1b. Fetch Full Transfer Details (SNs & Accessories) by Allotment No ──
export async function getAllotmentTransferDetailsAction(
  allotNo: string
): Promise<AllotmentTransferDetailModalData | null> {
  try {
    const cleanAllot = String(allotNo || '').trim();
    if (!cleanAllot) return null;

    const idx = await getOrBuildLedgerIndex();
    const matched = idx.validOrders.find(
      (o) => String(o.allot_no || '').trim().toLowerCase() === cleanAllot.toLowerCase()
    );

    if (!matched) return null;

    const senderRaw = String(matched.sender || 'Central Warehouse').trim();
    const receiverRaw = String(matched.receiver || '').trim();
    const rNorm = normStaffName(receiverRaw);
    const toBranch = idx.staffBranch.get(rNorm) || 'Other';
    const allotTime = String(matched.allot_time || '').trim();
    const orderStatus = String(matched.allot_status || 'Inbound Completed').trim();

    const devices = (matched.paygo_products || [])
      .filter((eq: any) => {
        const st = String(eq.status || '').trim();
        return st !== 'Reject Inventory Entry' && st !== 'Draft';
      })
      .map((eq: any) => {
        const sku = String(eq.sku || '').trim().toUpperCase();
        return {
          sn: String(eq.sn || '').trim(),
          paygo_no: String(eq.paygo_no || '').trim() || null,
          sku,
          label: getSkuLabel(sku),
          status: String(eq.status || orderStatus).trim(),
        };
      })
      .filter((d: any) => Boolean(d.sn));

    const accCounter = new Map<string, number>();
    for (const pt of matched.parts_products || []) {
      const sku = String(pt.sku || '').trim().toUpperCase();
      const qty = Number(pt.quantity) || 0;
      if (!sku || qty <= 0) continue;
      accCounter.set(sku, (accCounter.get(sku) || 0) + qty);
    }

    const accessories: SkuBreakdownItem[] = Array.from(accCounter.entries()).map(
      ([sku, quantity]) => ({
        sku,
        label: getSkuLabel(sku),
        quantity,
      })
    );

    const accessoriesCount = accessories.reduce((acc, a) => acc + a.quantity, 0);

    return {
      allot_no: String(matched.allot_no || cleanAllot).trim(),
      allot_time: allotTime,
      formatted_date: formatDdMmYyyy(allotTime),
      sender: senderRaw,
      receiver: receiverRaw,
      to_branch: toBranch,
      status: orderStatus,
      units_count: devices.length,
      accessories_count: accessoriesCount,
      devices,
      accessories,
    };
  } catch (err) {
    console.error('Error fetching allotment transfer details:', err);
    return null;
  }
}

// ── 1c. Fetch Full Sale Order Details by Order No (for Spreadsheet Header Click) ──
export async function getSaleOrderDetailModalAction(
  orderNo: string
): Promise<SaleOrderDetailModalData | null> {
  try {
    const cleanOrd = String(orderNo || '').trim();
    if (!cleanOrd) return null;

    const idx = await getOrBuildLedgerIndex();
    const admin = createAdminClient();

    const { data: row } = await admin
      .from('shs_sales')
      .select('*')
      .ilike('order_no', cleanOrd)
      .maybeSingle();

    const cachedSale = idx.paidSales.find(
      (s) => s.order_no.toLowerCase() === cleanOrd.toLowerCase()
    );

    if (!row && !cachedSale) return null;

    const sn = String(row?.sn || cachedSale?.sn || '').trim() || null;
    const productName = String(row?.product_name || cachedSale?.product_name || '').trim();
    const productDetail = String(row?.product_detail || cachedSale?.product_detail || '').trim();
    const orderDate = String(row?.order_date || cachedSale?.order_date || '').trim();

    const decomposedMap = new Map<
      string,
      { label: string; category: 'SHS' | 'ACCESSORY'; quantity: number }
    >();

    let foundMainUnit = false;
    if (sn && idx.snToSkuMap.has(sn)) {
      const mSku = idx.snToSkuMap.get(sn)!;
      decomposedMap.set(mSku, {
        label: getSkuLabel(mSku),
        category: 'SHS',
        quantity: 1,
      });
      foundMainUnit = true;
    }

    if (productDetail) {
      for (const itemStr of productDetail.split(',')) {
        const [rawSku, rawQty] = itemStr.split('*');
        const sku = String(rawSku || '').trim().toUpperCase();
        const qty = Number(rawQty) || 1;
        if (!sku) continue;
        const cat = isAccessorySku(sku, idx.knownPartSkus) ? 'ACCESSORY' : 'SHS';
        if (cat === 'SHS' && foundMainUnit) continue;
        if (cat === 'SHS') foundMainUnit = true;
        const prev = decomposedMap.get(sku);
        decomposedMap.set(sku, {
          label: getSkuLabel(sku),
          category: cat,
          quantity: (prev?.quantity || 0) + qty,
        });
      }
    }

    const decomposed_items = Array.from(decomposedMap.entries()).map(([sku, val]) => ({
      sku,
      label: val.label,
      category: val.category,
      quantity: val.quantity,
    }));

    return {
      order_no: String(row?.order_no || cachedSale?.order_no || cleanOrd),
      order_date: orderDate,
      formatted_date: formatDdMmYyyy(orderDate),
      customer_name: String(row?.customer_name || 'Verified Customer').trim(),
      dsa_name: String(
        row?.commission_name || row?.dsa_name || cachedSale?.agentDisplay || 'DSA Agent'
      ).trim(),
      branch: String(row?.branch || cachedSale?.branch || '').trim(),
      sn,
      product_name: productName || 'Bluetti SHS Combo Bundle',
      product_detail: productDetail,
      order_status: String(row?.order_status || 'Verified Paid Sale').trim(),
      decomposed_items,
    };
  } catch (err) {
    console.error('Error fetching sale order details:', err);
    return null;
  }
}

// ── 2. Stock Audit: Daily / Weekly Movement Spreadsheet ─────
export async function getStockAuditMovementSheetAction(params: {
  branch?: string;
  mode?: 'DAILY' | 'WEEKLY';
  targetDate?: string;
}): Promise<StockMovementSheetData> {
  const idx = await getOrBuildLedgerIndex();
  const targetBranch = (params.branch || 'Maraba').trim();
  const isAllBranches = targetBranch.toUpperCase() === 'ALL';
  const mode = params.mode || 'DAILY';

  const matchesBranch = (br?: string | null) => {
    if (isAllBranches) return Boolean(br && br !== 'Other' && br !== 'HQ');
    return String(br || '').trim().toLowerCase() === targetBranch.toLowerCase();
  };

  // Collect all active dates and per-date activity counts for this branch across transfers and paid sales
  const dateActivityMap = new Map<string, { transfersCount: number; salesCount: number }>();
  const bumpDate = (d: string, kind: 'TRANSFER' | 'SALE') => {
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    if (!dateActivityMap.has(d)) {
      dateActivityMap.set(d, { transfersCount: 0, salesCount: 0 });
    }
    const entry = dateActivityMap.get(d)!;
    if (kind === 'TRANSFER') entry.transfersCount += 1;
    else entry.salesCount += 1;
  };

  for (const o of idx.validOrders) {
    const sNorm = normStaffName(o.sender);
    const rNorm = normStaffName(o.receiver);
    const sBranch = isHqName(o.sender) ? 'HQ' : idx.staffBranch.get(sNorm);
    const rBranch = isHqName(o.receiver) ? 'HQ' : idx.staffBranch.get(rNorm);
    if ((matchesBranch(sBranch) || matchesBranch(rBranch)) && o.dateOnly) {
      bumpDate(o.dateOnly, 'TRANSFER');
    }
  }
  for (const s of idx.paidSales) {
    if (matchesBranch(s.branch) && s.dateOnly) {
      bumpDate(s.dateOnly, 'SALE');
    }
  }

  const availableDates = Array.from(dateActivityMap.keys()).sort((a, b) =>
    b.localeCompare(a)
  );

  const dateActivities: DateActivityItem[] = availableDates.slice(0, 60).map((d) => {
    const counts = dateActivityMap.get(d)!;
    return {
      date: d,
      transfersCount: counts.transfersCount,
      salesCount: counts.salesCount,
      totalEvents: counts.transfersCount + counts.salesCount,
    };
  });

  const chosenDate =
    params.targetDate && /^\d{4}-\d{2}-\d{2}$/.test(params.targetDate)
      ? params.targetDate
      : availableDates[0] || '2026-11-06';

  let startDate = chosenDate;
  let endDate = chosenDate;

  if (mode === 'WEEKLY') {
    const dObj = new Date(`${chosenDate}T00:00:00Z`);
    if (!Number.isNaN(dObj.getTime())) {
      const startObj = new Date(dObj.getTime() - 6 * 86400 * 1000);
      startDate = startObj.toISOString().slice(0, 10);
      endDate = chosenDate;
    }
  }

  // Track SKU balances per role: SCR, TSE, DSA
  interface RoleBalance {
    scr: number;
    tse: number;
    dsa: number;
  }

  const openingBalances = new Map<string, RoleBalance>();
  const runningBalances = new Map<string, RoleBalance>();
  const allSkus = new Set<string>();

  const getBal = (map: Map<string, RoleBalance>, sku: string): RoleBalance => {
    if (!map.has(sku)) {
      map.set(sku, { scr: 0, tse: 0, dsa: 0 });
    }
    return map.get(sku)!;
  };

  // Extract SKUs from a sale row (main SHS SKU from SN or product_name + combo accessories from product_detail)
  const extractSaleSkus = (sale: LedgerIndexCache['paidSales'][0]): Map<string, number> => {
    const skuMap = new Map<string, number>();
    let foundMainUnit = false;

    if (sale.sn && idx.snToSkuMap.has(sale.sn)) {
      const mainSku = idx.snToSkuMap.get(sale.sn)!;
      skuMap.set(mainSku, (skuMap.get(mainSku) || 0) + 1);
      foundMainUnit = true;
    }

    if (sale.product_detail) {
      const parts = sale.product_detail.split(',');
      for (const itemStr of parts) {
        const [rawSku, rawQty] = itemStr.split('*');
        const sku = String(rawSku || '').trim().toUpperCase();
        const qty = Number(rawQty) || 1;
        if (!sku) continue;
        if (!isAccessorySku(sku, idx.knownPartSkus)) {
          if (!foundMainUnit) {
            skuMap.set(sku, (skuMap.get(sku) || 0) + qty);
            foundMainUnit = true;
          }
        } else {
          skuMap.set(sku, (skuMap.get(sku) || 0) + qty);
        }
      }
    }

    if (!foundMainUnit) {
      // Infer main SHS SKU from product_name or default to P-E60-UN-YL-BL-010-P0
      const pName = sale.product_name.toUpperCase();
      let inferred = 'P-E60-UN-YL-BL-010-P0';
      if (pName.includes('E40')) inferred = 'P-E40-UN-YL-BL-010-P0';
      else if (pName.includes('P80')) inferred = 'P-P80-UK-GN-BL-020-P0';
      else if (pName.includes('P100')) inferred = 'P-P100-UN-YL-BL-010-P0';
      else if (pName.includes('P150')) inferred = 'P-P150-UK-GN-BL-010-P0';
      else if (pName.includes('P200')) inferred = 'P-P200-UN-YL-BL-010-P0';
      else if (pName.includes('P350')) inferred = 'P-P350-UN-YL-BL-010-P0';
      else if (pName.includes('EP500')) inferred = 'P-EP500P-UK-WH-BL-010-P0';
      skuMap.set(inferred, (skuMap.get(inferred) || 0) + 1);
    }

    return skuMap;
  };

  // Build unified chronological timeline of branch events (transfers + sales)
  interface RawTimelineEvent {
    sortKey: string;
    dateOnly: string;
    kind: 'TRANSFER' | 'SALE';
    order?: any;
    sale?: LedgerIndexCache['paidSales'][0];
  }

  const timeline: RawTimelineEvent[] = [];

  for (const o of idx.validOrders) {
    const sNorm = normStaffName(o.sender);
    const rNorm = normStaffName(o.receiver);
    const sBranch = isHqName(o.sender) ? 'HQ' : idx.staffBranch.get(sNorm);
    const rBranch = isHqName(o.receiver) ? 'HQ' : idx.staffBranch.get(rNorm);
    if (!matchesBranch(sBranch) && !matchesBranch(rBranch)) continue;
    if (!o.dateOnly || o.dateOnly > endDate) continue;
    timeline.push({
      sortKey: `${o.allot_time || o.dateOnly}_0_${o.allot_no}`,
      dateOnly: o.dateOnly,
      kind: 'TRANSFER',
      order: o,
    });
  }

  for (const s of idx.paidSales) {
    if (!matchesBranch(s.branch)) continue;
    if (!s.dateOnly || s.dateOnly > endDate) continue;
    timeline.push({
      sortKey: `${s.order_date || s.dateOnly}_1_${s.order_no}`,
      dateOnly: s.dateOnly,
      kind: 'SALE',
      sale: s,
    });
  }

  timeline.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  const columns: StockMovementColumn[] = [];
  const columnQuantitiesBySku = new Map<string, Map<string, number>>(); // sku -> (colId -> signedDeltaOrQty)

  let snapshotTaken = false;
  const takeOpeningSnapshot = () => {
    if (snapshotTaken) return;
    snapshotTaken = true;
    for (const [sku, bal] of runningBalances.entries()) {
      // Clamp pre-period negative drift at 0 so opening balance reflects physical reality
      const scr = Math.max(0, bal.scr);
      const tse = Math.max(0, bal.tse);
      const dsa = Math.max(0, bal.dsa);
      runningBalances.set(sku, { scr, tse, dsa });
      openingBalances.set(sku, { scr, tse, dsa });
    }
  };

  for (const ev of timeline) {
    const isWithinWindow = ev.dateOnly >= startDate && ev.dateOnly <= endDate;
    if (isWithinWindow && !snapshotTaken) {
      takeOpeningSnapshot();
    }

    if (ev.kind === 'TRANSFER') {
      const o = ev.order!;
      const rawS = String(o.sender || '').trim();
      const rawR = String(o.receiver || '').trim();
      const sNorm = normStaffName(rawS);
      const rNorm = normStaffName(rawR);
      const sIsHq = isHqName(rawS);
      const rIsHq = isHqName(rawR);
      const sBranch = sIsHq ? 'HQ' : idx.staffBranch.get(sNorm);
      const rBranch = rIsHq ? 'HQ' : idx.staffBranch.get(rNorm);
      const sInBranch = matchesBranch(sBranch);
      const rInBranch = matchesBranch(rBranch);

      const sRole = sIsHq ? 'HQ' : idx.staffRole.get(sNorm) || 'SCR';
      const rRole = rIsHq ? 'HQ' : idx.staffRole.get(rNorm) || 'DSA';

      // Aggregate quantities by SKU in this transfer
      const skuMap = new Map<string, number>();
      for (const eq of o.paygo_products || []) {
        const st = String(eq.status || '').trim();
        if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
        const sku = String(eq.sku || '').trim().toUpperCase();
        if (sku) {
          skuMap.set(sku, (skuMap.get(sku) || 0) + 1);
          allSkus.add(sku);
        }
      }
      for (const pt of o.parts_products || []) {
        const sku = String(pt.sku || '').trim().toUpperCase();
        const qty = Number(pt.quantity) || 0;
        if (sku && qty > 0) {
          skuMap.set(sku, (skuMap.get(sku) || 0) + qty);
          allSkus.add(sku);
        }
      }

      if (skuMap.size === 0) continue;

      // Apply role balance changes
      for (const [sku, qty] of skuMap.entries()) {
        const bal = getBal(runningBalances, sku);
        if (sInBranch) {
          if (sRole === 'SCR') bal.scr -= qty;
          else if (sRole === 'TSE') bal.tse -= qty;
          else bal.dsa -= qty;
        }
        if (rInBranch) {
          if (rRole === 'SCR') bal.scr += qty;
          else if (rRole === 'TSE') bal.tse += qty;
          else bal.dsa += qty;
        }
      }

      if (isWithinWindow) {
        let colType: MovementEventType = 'SENT_TO_DSA';
        let headerLabel = `Sent to DSA; ${rawR}`;
        let subLabel = `${o.allot_no} • ${formatDdMmYyyy(o.dateOnly)}`;

        if (sIsHq && rInBranch) {
          colType = 'HQ_INBOUND';
          headerLabel = `HQ Inbound; ${o.allot_no}`;
          subLabel = `To ${rRole}: ${rawR} • ${formatDdMmYyyy(o.dateOnly)}`;
        } else if (sInBranch && rInBranch) {
          if (rRole === 'DSA') {
            colType = 'SENT_TO_DSA';
            headerLabel = `Sent to DSA; ${rawR}`;
            subLabel = `From ${sRole}: ${rawS} (${o.allot_no})`;
          } else if (rRole === 'TSE') {
            colType = 'SENT_TO_TSE';
            headerLabel = `Sent to TSE; ${rawR}`;
            subLabel = `From ${sRole}: ${rawS} (${o.allot_no})`;
          } else {
            colType = 'RETURNED_TO_SCR';
            headerLabel = `Returned to SCR; ${rawS}`;
            subLabel = `To SCR: ${rawR} (${o.allot_no})`;
          }
        } else if (sInBranch && !rInBranch) {
          colType = 'INTERNAL_TRANSFER';
          headerLabel = `Transferred Out; ${rawR}`;
          subLabel = `${o.allot_no} • ${formatDdMmYyyy(o.dateOnly)}`;
        } else {
          colType = 'HQ_INBOUND';
          headerLabel = `Inbound; ${rawS}`;
          subLabel = `To ${rRole}: ${rawR} (${o.allot_no})`;
        }

        const colId = `TR_${o.allot_no}`;
        const quantitiesObj: Record<string, number> = {};
        for (const [sku, q] of skuMap.entries()) {
          quantitiesObj[sku] = q;
          if (!columnQuantitiesBySku.has(sku)) columnQuantitiesBySku.set(sku, new Map());
          columnQuantitiesBySku.get(sku)!.set(colId, q);
        }

        columns.push({
          id: colId,
          timestamp: o.allot_time || o.dateOnly,
          dateOnly: o.dateOnly,
          type: colType,
          headerLabel,
          subLabel,
          referenceNo: o.allot_no,
          counterparty: rawR || rawS,
          quantitiesBySku: quantitiesObj,
        });
      }
    } else if (ev.kind === 'SALE') {
      const s = ev.sale!;
      const skuMap = extractSaleSkus(s);
      if (skuMap.size === 0) continue;

      for (const [sku, qty] of skuMap.entries()) {
        allSkus.add(sku);
        const bal = getBal(runningBalances, sku);
        // Sale deducts from DSA field custody first, then TSE, then SCR if needed
        if (bal.dsa >= qty) {
          bal.dsa -= qty;
        } else {
          const rem1 = qty - Math.max(0, bal.dsa);
          bal.dsa = 0;
          if (bal.tse >= rem1) {
            bal.tse -= rem1;
          } else {
            const rem2 = rem1 - Math.max(0, bal.tse);
            bal.tse = 0;
            bal.scr = Math.max(0, bal.scr - rem2);
          }
        }
      }

      if (isWithinWindow) {
        const colId = `SALE_${s.order_no}`;
        const quantitiesObj: Record<string, number> = {};
        for (const [sku, q] of skuMap.entries()) {
          quantitiesObj[sku] = q;
          if (!columnQuantitiesBySku.has(sku)) columnQuantitiesBySku.set(sku, new Map());
          columnQuantitiesBySku.get(sku)!.set(colId, q);
        }

        columns.push({
          id: colId,
          timestamp: s.order_date || s.dateOnly,
          dateOnly: s.dateOnly,
          type: 'SALE',
          headerLabel: `Sold_${s.order_no}`,
          subLabel: `DSA: ${s.agentDisplay} • ${formatDdMmYyyy(s.dateOnly)}`,
          referenceNo: s.order_no,
          counterparty: s.agentDisplay,
          quantitiesBySku: quantitiesObj,
        });
      }
    }
  }

  if (!snapshotTaken) {
    takeOpeningSnapshot();
  }

  // Build rows for all SKUs that have non-zero opening, closing, or movement in the window
  const rows: StockMovementRow[] = [];
  for (const sku of allSkus) {
    const open = openingBalances.get(sku) || { scr: 0, tse: 0, dsa: 0 };
    const close = runningBalances.get(sku) || { scr: 0, tse: 0, dsa: 0 };
    const scrOpen = Math.max(0, open.scr);
    const tseOpen = Math.max(0, open.tse);
    const dsaOpen = Math.max(0, open.dsa);
    const fieldOpen = tseOpen + dsaOpen;
    const branchOpen = scrOpen + fieldOpen;

    const scrClose = Math.max(0, close.scr);
    const tseClose = Math.max(0, close.tse);
    const dsaClose = Math.max(0, close.dsa);
    const fieldClose = tseClose + dsaClose;
    const branchClose = scrClose + fieldClose;

    const evMap = columnQuantitiesBySku.get(sku);
    const eventQuantities: Record<string, number> = {};
    let hasMovementInWindow = false;
    if (evMap) {
      for (const [colId, q] of evMap.entries()) {
        eventQuantities[colId] = q;
        if (q > 0) hasMovementInWindow = true;
      }
    }

    if (branchOpen === 0 && branchClose === 0 && !hasMovementInWindow) continue;

    rows.push({
      sku,
      label: getSkuLabel(sku),
      category: isAccessorySku(sku, idx.knownPartSkus) ? 'ACCESSORY' : 'SHS',
      hasMovementInWindow,
      branch_opening_total: branchOpen,
      scr_opening: scrOpen,
      tse_opening: tseOpen,
      dsa_opening: dsaOpen,
      field_opening: fieldOpen,
      eventQuantities,
      scr_closing: scrClose,
      tse_closing: tseClose,
      dsa_closing: dsaClose,
      field_closing: fieldClose,
      branch_closing_total: branchClose,
    });
  }

  // Sort rows: items that moved in window first, then SHS units before Accessories, then by closing balance desc
  rows.sort((a, b) => {
    if (a.category !== b.category) return a.category === 'SHS' ? -1 : 1;
    if (a.hasMovementInWindow !== b.hasMovementInWindow) {
      return a.hasMovementInWindow ? -1 : 1;
    }
    if (b.branch_closing_total !== a.branch_closing_total) {
      return b.branch_closing_total - a.branch_closing_total;
    }
    return b.branch_opening_total - a.branch_opening_total;
  });

  const shsRows = rows.filter((r) => r.category === 'SHS');
  const accRows = rows.filter((r) => r.category === 'ACCESSORY');

  const sumBy = (list: StockMovementRow[], fn: (r: StockMovementRow) => number) =>
    list.reduce((acc, r) => acc + fn(r), 0);

  return {
    branch: targetBranch,
    mode,
    startDate,
    endDate,
    availableDates: availableDates.slice(0, 90),
    dateActivities,
    columns,
    rows,
    totals: {
      branch_opening_shs: sumBy(shsRows, (r) => r.branch_opening_total),
      scr_opening_shs: sumBy(shsRows, (r) => r.scr_opening),
      field_opening_shs: sumBy(shsRows, (r) => r.field_opening),
      scr_closing_shs: sumBy(shsRows, (r) => r.scr_closing),
      tse_closing_shs: sumBy(shsRows, (r) => r.tse_closing),
      dsa_closing_shs: sumBy(shsRows, (r) => r.dsa_closing),
      field_closing_shs: sumBy(shsRows, (r) => r.field_closing),
      branch_closing_shs: sumBy(shsRows, (r) => r.branch_closing_total),
      branch_opening_acc: sumBy(accRows, (r) => r.branch_opening_total),
      scr_opening_acc: sumBy(accRows, (r) => r.scr_opening),
      field_opening_acc: sumBy(accRows, (r) => r.field_opening),
      scr_closing_acc: sumBy(accRows, (r) => r.scr_closing),
      field_closing_acc: sumBy(accRows, (r) => r.field_closing),
      branch_closing_acc: sumBy(accRows, (r) => r.branch_closing_total),
    },
  };
}

// ── 3. Dedicated SHS Analytics Data Engine ───────────────────
export async function getShsAnalyticsDataAction(
  selectedBranch = 'ALL'
): Promise<ShsAnalyticsData> {
  const summaries = await getBranchSummaries();
  const idx = await getOrBuildLedgerIndex();

  const branches = summaries.map((s) => s.branch);
  const cleanSelected = (selectedBranch || 'ALL').trim();
  const isAll = cleanSelected.toUpperCase() === 'ALL';

  const matchesBranch = (br?: string | null) => {
    if (isAll) return Boolean(br && br !== 'Other' && br !== 'HQ');
    return String(br || '').trim().toLowerCase() === cleanSelected.toLowerCase();
  };

  const filteredSummaries = isAll
    ? summaries
    : summaries.filter((s) => s.branch.toLowerCase() === cleanSelected.toLowerCase());

  const totalBranchStock = filteredSummaries.reduce((a, s) => a + s.total_units, 0);
  const scrStock = filteredSummaries.reduce((a, s) => a + s.scr_holding, 0);
  const tseStock = filteredSummaries.reduce((a, s) => a + s.tse_holding, 0);
  const dsaStock = filteredSummaries.reduce((a, s) => a + s.dsa_holding, 0);
  const accessoriesStock = filteredSummaries.reduce((a, s) => a + s.accessories_count, 0);
  const totalVerifiedSales = filteredSummaries.reduce((a, s) => a + s.total_sales, 0);
  const salesLast30d = filteredSummaries.reduce((a, s) => a + s.sales_rate_30d, 0);

  const totalFieldExposed = dsaStock + totalVerifiedSales;
  const fieldConversionRate =
    totalFieldExposed > 0 ? Math.round((totalVerifiedSales / totalFieldExposed) * 100) : 0;

  // Chart 1: Custody Split Breakdown
  let custodySplitChart: ShsAnalyticsData['custodySplitChart'] = [];
  if (isAll) {
    custodySplitChart = summaries.slice(0, 12).map((s) => ({
      name: s.branch,
      scr: s.scr_holding,
      tse: s.tse_holding,
      dsa: s.dsa_holding,
      accessories: s.accessories_count,
      total: s.total_units,
    }));
  } else {
    const bDetails = await getBranchCustodyDetailsAction(cleanSelected);
    if (bDetails) {
      custodySplitChart = bDetails.custodians.slice(0, 12).map((c) => ({
        name: c.name,
        scr: c.role === 'SCR' ? c.units : 0,
        tse: c.role === 'TSE' ? c.units : 0,
        dsa: c.role === 'DSA' ? c.units : 0,
        accessories: c.accessories_count,
        total: c.units,
      }));
    }
  }

  // Chart 2: Weekly Velocity Trend (HQ Inbound vs Dispatched to DSA vs Verified Sales)
  const weekBuckets = new Map<
    string,
    { hqInboundUnits: number; dispatchedToDsaUnits: number; verifiedSalesCount: number }
  >();

  const toWeekKey = (dateOnly: string): string => {
    const d = new Date(`${dateOnly}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return dateOnly.slice(0, 7);
    const day = d.getUTCDay();
    const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff));
    return monday.toISOString().slice(0, 10);
  };

  for (const o of idx.validOrders) {
    if (!o.dateOnly) continue;
    const sNorm = normStaffName(o.sender);
    const rNorm = normStaffName(o.receiver);
    const sIsHq = isHqName(o.sender);
    const rIsHq = isHqName(o.receiver);
    const sBranch = sIsHq ? 'HQ' : idx.staffBranch.get(sNorm);
    const rBranch = rIsHq ? 'HQ' : idx.staffBranch.get(rNorm);
    if (!matchesBranch(sBranch) && !matchesBranch(rBranch)) continue;

    const uCount = (o.paygo_products || []).filter((eq: any) => {
      const st = String(eq.status || '').trim();
      return st !== 'Reject Inventory Entry' && st !== 'Draft';
    }).length;
    if (uCount === 0) continue;

    const wk = toWeekKey(o.dateOnly);
    if (!weekBuckets.has(wk)) {
      weekBuckets.set(wk, { hqInboundUnits: 0, dispatchedToDsaUnits: 0, verifiedSalesCount: 0 });
    }
    const bucket = weekBuckets.get(wk)!;

    if (sIsHq && matchesBranch(rBranch)) {
      bucket.hqInboundUnits += uCount;
    } else if (matchesBranch(sBranch) && matchesBranch(rBranch)) {
      const rRole = idx.staffRole.get(rNorm) || 'DSA';
      if (rRole === 'DSA' || rRole === 'TSE') {
        bucket.dispatchedToDsaUnits += uCount;
      }
    }
  }

  for (const s of idx.paidSales) {
    if (!s.dateOnly || !matchesBranch(s.branch)) continue;
    const wk = toWeekKey(s.dateOnly);
    if (!weekBuckets.has(wk)) {
      weekBuckets.set(wk, { hqInboundUnits: 0, dispatchedToDsaUnits: 0, verifiedSalesCount: 0 });
    }
    weekBuckets.get(wk)!.verifiedSalesCount += 1;
  }

  const sortedWeeks = Array.from(weekBuckets.entries())
    .filter(([k]) => /^\d{4}-\d{2}-\d{2}$/.test(k))
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-10);

  const velocityTrendChart: ShsAnalyticsData['velocityTrendChart'] = sortedWeeks.map(
    ([period, vals]) => ({
      period,
      label: formatDdMmYyyy(period),
      hqInboundUnits: vals.hqInboundUnits,
      dispatchedToDsaUnits: vals.dispatchedToDsaUnits,
      verifiedSalesCount: vals.verifiedSalesCount,
    })
  );

  // Chart 3: SKU & Accessory Distribution (Live Supabase Ledger -> fallback to static JSON)
  const detailsPath = path.join(process.cwd(), 'src/lib/shs/branch_custody_details.json');
  const skuStats = new Map<
    string,
    { scrHeld: number; fieldHeld: number; soldCount: number; category: 'SHS' | 'ACCESSORY' }
  >();

  let detailsMap: Record<string, BranchCustodyInspectorData> | null = null;
  try {
    const live = await buildLiveBranchLedgerSnapshot();
    if (live.hasLiveData) {
      detailsMap = live.detailsByBranch;
    }
  } catch {
    // ignore
  }
  if (!detailsMap && fs.existsSync(detailsPath)) {
    try {
      detailsMap = JSON.parse(fs.readFileSync(detailsPath, 'utf-8'));
    } catch {
      detailsMap = null;
    }
  }

  let scrAccessories = 0;
  let tseAccessories = 0;
  let dsaAccessories = 0;

  if (detailsMap) {
    for (const [br, bData] of Object.entries(detailsMap)) {
      if (!matchesBranch(br)) continue;
      for (const c of bData.custodians || []) {
        for (const d of c.devices || []) {
          if (!skuStats.has(d.sku)) {
            skuStats.set(d.sku, { scrHeld: 0, fieldHeld: 0, soldCount: 0, category: 'SHS' });
          }
          const st = skuStats.get(d.sku)!;
          if (c.role === 'SCR') st.scrHeld += 1;
          else st.fieldHeld += 1;
        }
        for (const a of c.accessories || []) {
          if (!skuStats.has(a.sku)) {
            skuStats.set(a.sku, {
              scrHeld: 0,
              fieldHeld: 0,
              soldCount: 0,
              category: 'ACCESSORY',
            });
          }
          const st = skuStats.get(a.sku)!;
          if (c.role === 'SCR') {
            st.scrHeld += a.quantity;
            scrAccessories += a.quantity;
          } else if (c.role === 'TSE') {
            st.fieldHeld += a.quantity;
            tseAccessories += a.quantity;
          } else {
            st.fieldHeld += a.quantity;
            dsaAccessories += a.quantity;
          }
        }
      }
    }
  }

  let soldAccessoriesTotal = 0;
  for (const s of idx.paidSales) {
    if (!matchesBranch(s.branch)) continue;
    let countedMainUnit = false;
    if (s.sn && idx.snToSkuMap.has(s.sn)) {
      const mSku = idx.snToSkuMap.get(s.sn)!;
      if (!skuStats.has(mSku)) {
        skuStats.set(mSku, { scrHeld: 0, fieldHeld: 0, soldCount: 0, category: 'SHS' });
      }
      skuStats.get(mSku)!.soldCount += 1;
      countedMainUnit = true;
    }
    if (s.product_detail) {
      for (const itemStr of s.product_detail.split(',')) {
        const [rawSku, rawQty] = itemStr.split('*');
        const sku = String(rawSku || '').trim().toUpperCase();
        const qty = Number(rawQty) || 1;
        if (!sku) continue;
        const cat = isAccessorySku(sku, idx.knownPartSkus) ? 'ACCESSORY' : 'SHS';
        if (!skuStats.has(sku)) {
          skuStats.set(sku, { scrHeld: 0, fieldHeld: 0, soldCount: 0, category: cat });
        }
        if (cat === 'ACCESSORY') {
          skuStats.get(sku)!.soldCount += qty;
          soldAccessoriesTotal += qty;
        } else if (!countedMainUnit) {
          skuStats.get(sku)!.soldCount += qty;
          countedMainUnit = true;
        }
      }
    }
  }

  const allSkuRows = Array.from(skuStats.entries())
    .map(([sku, st]) => ({
      sku,
      label: getSkuLabel(sku),
      category: st.category,
      scrHeld: st.scrHeld,
      fieldHeld: st.fieldHeld,
      soldCount: st.soldCount,
      totalVolume: st.scrHeld + st.fieldHeld + st.soldCount,
    }))
    .sort((a, b) => b.totalVolume - a.totalVolume);

  const topShs = allSkuRows.filter((r) => r.category === 'SHS').slice(0, 12);
  const topAcc = allSkuRows.filter((r) => r.category === 'ACCESSORY').slice(0, 12);
  const skuDistributionChart: ShsAnalyticsData['skuDistributionChart'] = [...topShs, ...topAcc]
    .sort((a, b) => b.totalVolume - a.totalVolume);

  // Chart 4: DSA Field Conversion & Stock-to-Sales Ratio
  let dsaConversionChart: ShsAnalyticsData['dsaConversionChart'] = [];
  if (isAll) {
    dsaConversionChart = summaries
      .map((s) => {
        const fieldUnits = s.dsa_holding + s.tse_holding;
        const denom = fieldUnits + s.total_sales;
        return {
          name: `${s.branch} Branch`,
          role: 'BRANCH',
          branch: s.branch,
          unsoldUnits: fieldUnits,
          accessoriesHeld: s.accessories_count,
          verifiedSales: s.total_sales,
          conversionRate: denom > 0 ? Math.round((s.total_sales / denom) * 100) : 0,
        };
      })
      .sort((a, b) => b.unsoldUnits - a.unsoldUnits)
      .slice(0, 12);
  } else {
    const bDetails = await getBranchCustodyDetailsAction(cleanSelected);
    const salesByAgent = new Map<string, number>();
    for (const s of idx.paidSales) {
      if (matchesBranch(s.branch) && s.agentNorm) {
        salesByAgent.set(s.agentNorm, (salesByAgent.get(s.agentNorm) || 0) + 1);
      }
    }
    if (bDetails) {
      dsaConversionChart = bDetails.custodians
        .filter((c) => c.role !== 'SCR' || bDetails.custodians.length <= 3)
        .map((c) => {
          const n = normStaffName(c.name);
          const vSales = Math.max(c.deducted_sales_count || 0, salesByAgent.get(n) || 0);
          const denom = c.units + vSales;
          return {
            name: c.name,
            role: c.role,
            branch: cleanSelected,
            unsoldUnits: c.units,
            accessoriesHeld: c.accessories_count,
            verifiedSales: vSales,
            conversionRate: denom > 0 ? Math.round((vSales / denom) * 100) : 0,
          };
        })
        .sort((a, b) => b.unsoldUnits - a.unsoldUnits)
        .slice(0, 12);
    }
  }

  // Chart 5: Custody Flow Pipeline Funnel (real live role custody + real sold accessories)
  const totalHqDispatchedUnits = totalBranchStock + totalVerifiedSales;
  const totalRealAccessories = scrAccessories + tseAccessories + dsaAccessories;
  const effectiveAccessoriesHeld = totalRealAccessories > 0 ? totalRealAccessories : accessoriesStock;
  const custodyFunnel: ShsAnalyticsData['custodyFunnel'] = [
    {
      stage: 'Dispatched to Branch',
      units: totalHqDispatchedUnits,
      accessories: effectiveAccessoriesHeld + soldAccessoriesTotal,
      description: 'Active branch stock plus verified paid sales',
    },
    {
      stage: 'SCR Store Custody',
      units: scrStock,
      accessories: scrAccessories,
      description: 'Held in branch store & SCR custody',
    },
    {
      stage: 'TSE Supervisors',
      units: tseStock,
      accessories: tseAccessories,
      description: 'Assigned to TSE team leads for distribution',
    },
    {
      stage: 'DSA Field Custody',
      units: dsaStock,
      accessories: dsaAccessories,
      description: 'Checked out to DSA field agents, unsold',
    },
    {
      stage: 'Customer Sales',
      units: totalVerifiedSales,
      accessories: soldAccessoriesTotal,
      description: 'Verified paid orders deducted from stock',
    },
  ];

  return {
    selectedBranch: cleanSelected,
    branches,
    kpis: {
      totalBranchStock,
      scrStock,
      tseStock,
      dsaStock,
      accessoriesStock,
      totalVerifiedSales,
      salesLast30d,
      fieldConversionRate,
    },
    custodySplitChart,
    velocityTrendChart,
    skuDistributionChart,
    dsaConversionChart,
    custodyFunnel,
  };
}

