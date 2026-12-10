'use server';

// ============================================================
// PSMI System — SHS Stock Integrity & Analytics Engine
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { getScrAssignedBranch, logAuditEvent, requireAccess } from '@/lib/auth/require-access';
import { normalizeShsBranchName, resolvePsmiLocationName } from '@/lib/shs/branch-aliases';
import { canonicalizeGroundZeroBranch, isAccessorySku } from '@/lib/shs/ground-zero-engine';
import {
  buildLiveBranchLedgerSnapshot,
  buildLiveStockAuditSheet,
  clearLiveLedgerSnapshotCache,
  fetchAllParallel,
  getCachedAnalyticsAggregates,
  getCachedHqOutboundsLog,
  invalidateShsCloudSnapshots,
} from '@/lib/shs/live-ledger-engine';
import type {
  BranchStockSummary,
  BranchCustodyInspectorData,
  ExcludedShsStockSummary,
  StaffCustodyHistoryData,
  StaffTransactionRecord,
  StaffSaleHistoryItem,
  SkuBreakdownItem,
  StockMovementSheetData,
  SaleOrderDetailModalData,
  BranchOutboundRecord,
  BranchLastOutboundSummary,
  AllotmentTransferDetailModalData,
  ShsAnalyticsData,
} from '@/lib/types/shs';
import { syncScrapedCacheToSnapshotsAction } from '@/actions/shs/run-scraper';
import fs from 'fs';
import path from 'path';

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

export async function getExcludedShsStockAction(): Promise<ExcludedShsStockSummary> {
  const empty: ExcludedShsStockSummary = {
    total_excluded_units: 0,
    total_excluded_accessories: 0,
    closed_branches: [],
    inactive_staff: [],
  };

  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'getExcludedShsStock',
    resourceTable: 'shs_snapshots',
  });
  if (!auth.ok) return empty;

  try {
    const live = await buildLiveBranchLedgerSnapshot();
    const excluded = live.excludedStock || empty;

    const scrBranch = await getScrAssignedBranch();
    if (scrBranch) {
      if (!scrBranch.locationName) return empty;
      const targetCanon = (
        resolvePsmiLocationName(scrBranch.locationName) || scrBranch.locationName
      )
        .trim()
        .toLowerCase();
      const filteredStaff = excluded.inactive_staff.filter((s) => {
        const b = (resolvePsmiLocationName(s.branch) || s.branch).trim().toLowerCase();
        return b === targetCanon;
      });
      return {
        total_excluded_units: filteredStaff.reduce((sum, s) => sum + s.units, 0),
        total_excluded_accessories: filteredStaff.reduce((sum, s) => sum + s.accessories, 0),
        closed_branches: [],
        inactive_staff: filteredStaff,
      };
    }

    return excluded;
  } catch (err) {
    console.error('getExcludedShsStockAction error:', err);
    return empty;
  }
}

export async function getBranchSummaries(): Promise<BranchStockSummary[]> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'getBranchSummaries',
    resourceTable: 'shs_snapshots',
  });
  if (!auth.ok) return [];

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
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'getBranchCustodyDetailsAction',
    resourceTable: 'shs_snapshots',
    resourceId: branchName,
  });
  if (!auth.ok) return null;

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
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER', 'SCR'],
    actionName: 'getStaffCustodyHistoryAction',
    resourceTable: 'shs_transfers',
    resourceId: `${branchName}:${staffName}`,
  });
  if (!auth.ok) return null;

  try {
    const targetNorm = normStaffName(staffName);
    if (!targetNorm) return null;

    const branchDetails = await getBranchCustodyDetailsAction(branchName);
    if (auth.user.role === 'SCR' && !branchDetails) {
      return null;
    }
    const custodianMatch = branchDetails?.custodians.find(
      (c) => normStaffName(c.name) === targetNorm
    );

    const transactions: StaffTransactionRecord[] = [];
    let totalInboundUnits = 0;
    let totalOutboundUnits = 0;
    let totalInboundAccessories = 0;
    let totalOutboundAccessories = 0;

    // Load transfer history live from Supabase (paginated safely, zero local filesystem dependency)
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
            .limit(200),
          admin
            .from('shs_transfers')
            .select('allot_no, allot_time, sender, receiver, allot_status')
            .ilike('sender', safeName)
            .order('allot_time', { ascending: false })
            .limit(200),
        ]);

        const combined = new Map<string, any>();
        for (const t of [...(inboundTr || []), ...(outboundTr || [])]) {
          const st = String(t.allot_status || '').trim();
          if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
          if (!combined.has(t.allot_no)) combined.set(t.allot_no, t);
        }

        const allotNos = Array.from(combined.keys());
        if (allotNos.length > 0) {
          const itemsByAllot = new Map<string, any[]>();
          const itemChunks: string[][] = [];
          for (let i = 0; i < allotNos.length; i += 25) {
            itemChunks.push(allotNos.slice(i, i + 25));
          }
          for (let i = 0; i < itemChunks.length; i += 5) {
            const group = itemChunks.slice(i, i + 5);
            const results = await Promise.all(
              group.map((chunk) =>
                fetchAllParallel(
                  (from, to) =>
                    admin
                      .from('shs_transfer_items')
                      .select('allot_no, serial_number, paygo_no, sku, is_serialized, quantity, status')
                      .in('allot_no', chunk)
                      .range(from, to),
                  2,
                  1000
                )
              )
            );
            for (const items of results) {
              for (const it of items) {
                const st = String(it.status || '').trim();
                if (st === 'Reject Inventory Entry' || st === 'Draft') continue;
                const arr = itemsByAllot.get(it.allot_no) || [];
                arr.push(it);
                itemsByAllot.set(it.allot_no, arr);
              }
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
    } catch (trErr) {
      console.error('Error loading live staff transfer history:', trErr);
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
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'searchDeviceJourney',
    resourceTable: 'shs_transfer_items',
    resourceId: serialNumber,
  });
  if (!auth.ok) {
    return {
      serialNumber: serialNumber.trim(),
      isPaidSale: false,
      isPendingPayment: false,
      transfers: [],
      sale: null,
    };
  }

  const admin = createAdminClient();
  const cleanSn = serialNumber.trim();
  const safeSn = cleanSn.replace(/[,%()\\]/g, '');

  const [{ data: items }, { data: sale }] = await Promise.all([
    admin
      .from('shs_transfer_items')
      .select('*, shs_transfers(*)')
      .or(`serial_number.ilike.${safeSn},paygo_no.ilike.${safeSn}`),
    admin
      .from('shs_sales')
      .select('*')
      .ilike('sn', cleanSn)
      .maybeSingle(),
  ]);

  const transfersList: Array<{
    allotNo: string;
    allotTime: string;
    sender: string;
    receiver: string;
    fromBranch?: string | null;
    toBranch?: string | null;
    status: string;
    sku: string;
  }> = (items || [])
    .map((i: any) => ({
      allotNo: i.allot_no,
      allotTime: i.shs_transfers?.allot_time || '',
      sender: i.shs_transfers?.sender || '',
      receiver: i.shs_transfers?.receiver || '',
      fromBranch: i.shs_transfers?.from_branch,
      toBranch: i.shs_transfers?.to_branch,
      status: i.shs_transfers?.allot_status || i.status || '',
      sku: i.sku || '',
    }))
    .sort((a, b) => String(a.allotTime || '').localeCompare(String(b.allotTime || '')));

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
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getPostCutoffLagosOutbounds',
    resourceTable: 'shs_transfers',
  });
  if (!auth.ok) return [];

  try {
    const log = await getCachedHqOutboundsLog();
    const combined = [...log.recordedOutbounds, ...log.pendingOrIssueOutbounds].filter(
      (o) => o.is_post_cutoff
    );
    const seen = new Set<string>();
    return combined
      .filter((o) => {
        if (seen.has(o.allot_no)) return false;
        seen.add(o.allot_no);
        return true;
      })
      .map((o) => ({
        allot_no: o.allot_no,
        allot_time: o.allot_time,
        sender: o.sender,
        receiver: o.receiver,
        to_branch: o.to_branch || null,
        units_count: o.units_count,
        parts_count: o.parts_count,
        alreadyDispatched: o.alreadyDispatched,
        status: o.alreadyDispatched ? 'ALREADY_DISPATCHED' : 'UNVERIFIED / PENDING_REVIEW',
      }));
  } catch (err) {
    console.error('Error loading live post-cutoff HQ outbounds:', err);
    return [];
  }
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

export async function invalidateShsLedgerCache(): Promise<void> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'invalidateShsLedgerCache',
    resourceTable: 'shs_snapshots',
    logSuccess: true,
  });
  if (!auth.ok) return;

  await invalidateShsCloudSnapshots();
  clearLiveLedgerSnapshotCache();
}

// ── 1. Comprehensive Branch Outbounds & Logistics Records ───
export async function getBranchOutboundsLogAction(): Promise<{
  recordedOutbounds: BranchOutboundRecord[];
  pendingOrIssueOutbounds: BranchOutboundRecord[];
  branchLastSent: BranchLastOutboundSummary[];
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getBranchOutboundsLogAction',
    resourceTable: 'shs_transfers',
  });
  if (!auth.ok) {
    return {
      recordedOutbounds: [],
      pendingOrIssueOutbounds: [],
      branchLastSent: [],
    };
  }

  try {
    return await getCachedHqOutboundsLog();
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
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getAllotmentTransferDetailsAction',
    resourceTable: 'shs_transfers',
    resourceId: allotNo,
  });
  if (!auth.ok) return null;

  try {
    const cleanAllot = String(allotNo || '').trim();
    if (!cleanAllot) return null;

    const admin = createAdminClient();
    const [{ data: tr }, { data: items }] = await Promise.all([
      admin
        .from('shs_transfers')
        .select('allot_no, allot_time, allot_status, sender, receiver, to_branch')
        .ilike('allot_no', cleanAllot)
        .maybeSingle(),
      admin
        .from('shs_transfer_items')
        .select('serial_number, paygo_no, sku, is_serialized, quantity, status')
        .ilike('allot_no', cleanAllot)
        .limit(1000),
    ]);

    if (!tr) return null;

    const senderRaw = String(tr.sender || 'Central Warehouse').trim();
    const receiverRaw = String(tr.receiver || '').trim();
    const toCanon = canonicalizeGroundZeroBranch(tr.to_branch, tr.allot_time);
    const toBranch = !toCanon.isUnclaimed ? toCanon.branch : String(tr.to_branch || 'Other').trim();
    const allotTime = String(tr.allot_time || '').trim();
    const orderStatus = String(tr.allot_status || 'Inbound Completed').trim();

    const validItems = (items || []).filter((it: any) => {
      const st = String(it.status || '').trim();
      return st !== 'Reject Inventory Entry' && st !== 'Draft';
    });

    const devices = validItems
      .filter((it: any) => it.is_serialized !== false && Boolean(it.serial_number))
      .map((it: any) => {
        const sku = String(it.sku || '').trim().toUpperCase();
        return {
          sn: String(it.serial_number || '').trim(),
          paygo_no: String(it.paygo_no || '').trim() || null,
          sku,
          label: getSkuLabel(sku),
          status: String(it.status || orderStatus).trim(),
        };
      });

    const accCounter = new Map<string, number>();
    for (const it of validItems) {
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

    const accessoriesCount = accessories.reduce((acc, a) => acc + a.quantity, 0);

    return {
      allot_no: String(tr.allot_no || cleanAllot).trim(),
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
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getSaleOrderDetailModalAction',
    resourceTable: 'shs_sales',
    resourceId: orderNo,
  });
  if (!auth.ok) return null;

  try {
    const cleanOrd = String(orderNo || '').trim();
    if (!cleanOrd) return null;

    const admin = createAdminClient();
    const { data: row } = await admin
      .from('shs_sales')
      .select('*')
      .ilike('order_no', cleanOrd)
      .maybeSingle();

    if (!row) return null;

    const sn = String(row.sn || '').trim() || null;
    const productName = String(row.product_name || '').trim();
    const productDetail = String(row.product_detail || '').trim();
    const orderDate = String(row.order_date || '').trim();

    const decomposedMap = new Map<
      string,
      { label: string; category: 'SHS' | 'ACCESSORY'; quantity: number }
    >();

    if (productDetail) {
      for (const itemStr of productDetail.split(',')) {
        const [rawSku, rawQty] = itemStr.split('*');
        const sku = String(rawSku || '').trim().toUpperCase();
        const qty = Number(rawQty) || 1;
        if (!sku) continue;
        const cat = isAccessorySku(sku) ? 'ACCESSORY' : 'SHS';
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
      order_no: String(row.order_no || cleanOrd),
      order_date: orderDate,
      formatted_date: formatDdMmYyyy(orderDate),
      customer_name: String(row.customer_name || 'Verified Customer').trim(),
      dsa_name: String(row.commission_name || row.dsa_name || 'DSA Agent').trim(),
      branch: String(row.branch || '').trim(),
      sn,
      product_name: productName || 'Bluetti SHS Combo Bundle',
      product_detail: productDetail,
      order_status: String(row.order_status || 'Verified Paid Sale').trim(),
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
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getStockAuditMovementSheetAction',
    resourceTable: 'shs_snapshots',
    resourceId: params.branch || 'ALL',
  });
  if (!auth.ok) {
    return {
      branch: params.branch || 'ALL',
      mode: params.mode || 'DAILY',
      startDate: params.targetDate || '',
      endDate: params.targetDate || '',
      availableDates: [],
      dateActivities: [],
      columns: [],
      rows: [],
      totals: {
        branch_opening_shs: 0,
        scr_opening_shs: 0,
        field_opening_shs: 0,
        scr_closing_shs: 0,
        tse_closing_shs: 0,
        dsa_closing_shs: 0,
        field_closing_shs: 0,
        branch_closing_shs: 0,
        branch_opening_acc: 0,
        scr_opening_acc: 0,
        field_opening_acc: 0,
        scr_closing_acc: 0,
        field_closing_acc: 0,
        branch_closing_acc: 0,
      },
    };
  }

  return buildLiveStockAuditSheet(params);
}

// ── 3. Dedicated SHS Analytics Data Engine (100% Live + Cached) ──
export async function getShsAnalyticsDataAction(
  selectedBranch = 'ALL'
): Promise<ShsAnalyticsData> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getShsAnalyticsDataAction',
    resourceTable: 'shs_snapshots',
    resourceId: selectedBranch,
  });
  if (!auth.ok) {
    return {
      selectedBranch,
      branches: [],
      kpis: {
        totalBranchStock: 0,
        scrStock: 0,
        tseStock: 0,
        dsaStock: 0,
        accessoriesStock: 0,
        totalVerifiedSales: 0,
        salesLast30d: 0,
        fieldConversionRate: 0,
      },
      custodySplitChart: [],
      velocityTrendChart: [],
      skuDistributionChart: [],
      dsaConversionChart: [],
      custodyFunnel: [],
    };
  }

  const [summaries, liveSnapshot, agg] = await Promise.all([
    getBranchSummaries(),
    buildLiveBranchLedgerSnapshot(),
    getCachedAnalyticsAggregates(),
  ]);

  const branches = summaries.map((s) => s.branch);
  const cleanSelected = (selectedBranch || 'ALL').trim();
  const isAll = cleanSelected.toUpperCase() === 'ALL';
  const canonSelected = isAll
    ? 'ALL'
    : canonicalizeGroundZeroBranch(cleanSelected).branch.toLowerCase();

  const matchesBranch = (br?: string | null) => {
    if (isAll) return Boolean(br && br !== 'Other' && br !== 'HQ');
    const c = canonicalizeGroundZeroBranch(br).branch.toLowerCase();
    return c === canonSelected || String(br || '').trim().toLowerCase() === cleanSelected.toLowerCase();
  };

  const filteredSummaries = isAll
    ? summaries
    : summaries.filter((s) => matchesBranch(s.branch));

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
  let selectedBranchDetails: BranchCustodyInspectorData | null = null;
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
    selectedBranchDetails = await getBranchCustodyDetailsAction(cleanSelected);
    if (selectedBranchDetails) {
      custodySplitChart = selectedBranchDetails.custodians.slice(0, 12).map((c) => ({
        name: c.name,
        scr: c.role === 'SCR' ? c.units : 0,
        tse: c.role === 'TSE' ? c.units : 0,
        dsa: c.role === 'DSA' ? c.units : 0,
        accessories: c.accessories_count,
        total: c.units,
      }));
    }
  }

  // Chart 2: Weekly Velocity Trend (from compact cached aggregates — last 10 weeks)
  const weekBuckets = new Map<
    string,
    { hqInboundUnits: number; dispatchedToDsaUnits: number; verifiedSalesCount: number }
  >();

  for (const w of agg.weeklyByBranch) {
    if (!matchesBranch(w.branch)) continue;
    let bucket = weekBuckets.get(w.week);
    if (!bucket) {
      bucket = { hqInboundUnits: 0, dispatchedToDsaUnits: 0, verifiedSalesCount: 0 };
      weekBuckets.set(w.week, bucket);
    }
    bucket.hqInboundUnits += w.hqInboundUnits;
    bucket.dispatchedToDsaUnits += w.dispatchedToDsaUnits;
    bucket.verifiedSalesCount += w.verifiedSalesCount;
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

  // Chart 3: SKU & Accessory Distribution (100% Live Supabase Ledger + Cached Sold Counts)
  const skuStats = new Map<
    string,
    { scrHeld: number; fieldHeld: number; soldCount: number; category: 'SHS' | 'ACCESSORY' }
  >();

  const detailsMap = liveSnapshot.hasLiveData ? liveSnapshot.detailsByBranch : null;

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
  for (const row of agg.soldSkuByBranch) {
    if (!matchesBranch(row.branch)) continue;
    if (!skuStats.has(row.sku)) {
      skuStats.set(row.sku, { scrHeld: 0, fieldHeld: 0, soldCount: 0, category: row.category });
    }
    skuStats.get(row.sku)!.soldCount += row.soldCount;
    if (row.category === 'ACCESSORY') {
      soldAccessoriesTotal += row.soldCount;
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
    const salesByAgent = new Map<string, number>();
    for (const a of agg.salesByBranchAgent) {
      if (matchesBranch(a.branch)) {
        salesByAgent.set(a.agentNorm, (salesByAgent.get(a.agentNorm) || 0) + a.count);
      }
    }
    if (selectedBranchDetails) {
      dsaConversionChart = selectedBranchDetails.custodians
        .filter((c) => c.role !== 'SCR' || selectedBranchDetails!.custodians.length <= 3)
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

