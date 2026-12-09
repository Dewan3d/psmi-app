'use server';

// ============================================================
// PSMI System — Automated CRM Background Scraper Server Action
// ============================================================

import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { normalizeShsBranchName } from '@/lib/shs/branch-aliases';
import type {
  BranchCustodyInspectorData,
  BranchCustodianDetail,
  CustodianDeviceItem,
  SkuBreakdownItem,
} from '@/lib/types/shs';

export interface ScraperStatus {
  isRunning: boolean;
  stage: 'IDLE' | 'AUTHENTICATING' | 'AUTHENTICATED' | 'SCRAPING' | 'PAUSED' | 'COMPLETED' | 'ERROR';
  progress: number;
  total: number;
  percent: number;
  message: string;
  error?: string | null;
  updatedAt?: string;
}

const FISR_DIR = path.resolve(process.cwd(), '../FISR');
const STATUS_FILE = path.join(FISR_DIR, 'scraper_status.json');
const STOP_SIGNAL_FILE = path.join(FISR_DIR, 'stop_scraper.signal');
const QUEUE_FILE = path.join(FISR_DIR, 'allot_queue.json');
const CACHE_FILE = path.join(FISR_DIR, 'cache/transfers_detail_cache.json');
const WORKER_SCRIPT = path.join(FISR_DIR, 'auto_scraper_worker.py');

const SKU_LABELS: Record<string, string> = {
  'P-E40-UN-YL-BL-010-P0': 'Bluetti E40 Solar Home System',
  'P-E60-UN-YL-BL-010-P0': 'Bluetti E60 Solar Home System',
  'P-E60-UN-YL-BL-020-P0': 'Bluetti E60 Solar Home System (v2)',
  'P-E60-UN-YL-BL-040-P0': 'Bluetti E60 Solar Home System (v4)',
  'P-E60-NA-RW-BL-010': 'Bluetti E60 Solar Home System (NA)',
  'P-P80-UK-GN-BL-020-P0': 'Bluetti P80 PayGo System',
  'P-P100-UN-YL-BL-010-P0': 'Bluetti P100 PayGo System',
  'P-P100-UN-YL-BL-020-P0': 'Bluetti P100 PayGo System (v2)',
  'P-P150-UK-GN-BL-010-P0': 'Bluetti P150 PayGo System',
  'P-P200-UN-YL-BL-010-P0': 'Bluetti P200 PayGo System',
  'P-P200-UN-YL-BL-020-P0': 'Bluetti P200 PayGo System (v2)',
  'P-P260-UK-YL-BL-010-P0': 'Bluetti P260 PayGo System',
  'P-P350-UN-YL-BL-010-P0': 'Bluetti P350 PayGo System',
  'P-P350-UN-YL-BL-020-P0': 'Bluetti P350 PayGo System (v2)',
  'P-P510-UK-GN-BL-020-P0': 'Bluetti P510 PayGo System',
  'P-AC180-UK-GY-BL-010-P0': 'Bluetti AC180 Power Station',
  'P-AC200MAX-UK-GY-BL-010-P0': 'Bluetti AC200MAX Power Station',
  'P-AC500-UK-GY-BL-010-P0': 'Bluetti AC500 Power Station',
  'P-EP500P-UK-WH-BL-010-P0': 'Bluetti EP500Pro Power Station',
  'P-ASTAR1-UK-YL-BL-020': 'Bluetti ASTAR1 Solar System',
  'A-FN-BL-0224': 'Bluetti DC Standing Fan',
  'A-DCFAN-SA': 'DC Solar Standing Fan',
  'A-LCD-SA': 'Solar LCD Television',
  'A-LCD-UN-32IN-0199': '32" Solar LCD Television',
  'A-LCD-UN-43IN-0343': '43" Solar LCD Television',
  'A-RADIO-SA': 'Solar Radio Receiver',
  'A-FREEZER-UN-0215': 'Solar DC Chest Freezer',
  'P-PV50G-SA-BK-BL-010': '50W Solar Panel (PV50G)',
  'P-PV55-EU-BK-BL-010': '55W Solar Panel (PV55)',
  'P-PV75G-SA-BK-BL-010': '75W Solar Panel (PV75G)',
  'P-PV75-EU-BK-BL-010': '75W Solar Panel (PV75)',
  'P-PV100G-UN-WH-10': '100W Solar Panel (PV100G)',
  'P-PV110-EU-BK-BL-010': '110W Solar Panel (PV110)',
  'P-PV125G-SA-BK-BL-010': '125W Solar Panel (PV125G)',
  'P-B300S-UN-GY-BL-010-P0': 'B300S Expansion Battery',
};

function getSkuLabel(sku: string): string {
  const clean = String(sku || '').trim().toUpperCase();
  if (SKU_LABELS[clean]) return SKU_LABELS[clean];
  if (clean.startsWith('P-PV')) return `Solar Panel (${clean})`;
  if (clean.startsWith('A-FN') || clean.includes('FAN')) return `Solar DC Fan (${clean})`;
  if (clean.startsWith('A-LCD')) return `Solar LCD TV (${clean})`;
  if (clean.startsWith('P-B300')) return `Expansion Battery (${clean})`;
  return clean || 'Standard SHS Component';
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

export async function stopScraperAction(): Promise<{ success: boolean; message: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'stopScraperAction',
    resourceTable: 'shs_transfers',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  try {
    fs.writeFileSync(STOP_SIGNAL_FILE, 'STOP');

    if (fs.existsSync(STATUS_FILE)) {
      try {
        const current: ScraperStatus = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'));
        const updated: ScraperStatus = {
          ...current,
          isRunning: false,
          stage: 'PAUSED',
          message: `Scraper paused safely (${current.progress.toLocaleString()} of ${current.total.toLocaleString()} orders cached). You can resume anytime.`,
          updatedAt: new Date().toISOString(),
        };
        fs.writeFileSync(STATUS_FILE, JSON.stringify(updated, null, 2));
      } catch {
        // ignore
      }
    }

    return {
      success: true,
      message: 'Scraper paused safely. You can click Resume Scraper anytime to continue.',
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Failed to signal scraper pause: ${err.message}`,
    };
  }
}

export async function getScraperStatusAction(): Promise<ScraperStatus> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'getScraperStatusAction',
    resourceTable: 'shs_transfers',
  });
  if (!auth.ok) {
    return {
      isRunning: false,
      stage: 'ERROR',
      progress: 0,
      total: 0,
      percent: 0,
      message: auth.error,
      error: auth.error,
    };
  }

  try {
    if (!fs.existsSync(STATUS_FILE)) {
      return {
        isRunning: false,
        stage: 'IDLE',
        progress: 0,
        total: 0,
        percent: 0,
        message: 'No scraper run currently active.',
      };
    }
    const raw = fs.readFileSync(STATUS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (err: any) {
    return {
      isRunning: false,
      stage: 'ERROR',
      progress: 0,
      total: 0,
      percent: 0,
      message: 'Failed to read scraper status file.',
      error: err?.message,
    };
  }
}

function normName(s?: string | null): string {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function isHqWarehouse(name?: string | null): boolean {
  const n = normName(name);
  return (
    n === 'central warehouse' ||
    n === 'lagos hq' ||
    n.includes('central warehouse') ||
    n.includes('lagos hq')
  );
}

function normalizeBranchName(raw?: string | null, orderDateStr?: string | null): string {
  return normalizeShsBranchName(raw, orderDateStr);
}

export async function syncScrapedCacheToSnapshotsAction(): Promise<{
  success: boolean;
  cachedOrders: number;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'syncScrapedCacheToSnapshotsAction',
    resourceTable: 'shs_snapshots',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, cachedOrders: 0 };

  try {
    if (!fs.existsSync(CACHE_FILE)) {
      return { success: false, cachedOrders: 0 };
    }

    const admin = createAdminClient();
    const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));

    // 1. Fetch all staff roster rows (paginated)
    const staffRows: Array<{ staff_name: string; branch: string; role: string }> = [];
    let sFrom = 0;
    const sStep = 1000;
    while (true) {
      const { data } = await admin
        .from('shs_staff_roster')
        .select('staff_name, branch, role')
        .range(sFrom, sFrom + sStep - 1);
      if (!data || data.length === 0) break;
      staffRows.push(...data);
      if (data.length < sStep) break;
      sFrom += sStep;
    }

    // 2. Fetch all sales rows (paginated)
    const salesRows: Array<{
      order_no: string;
      order_date: string;
      branch: string;
      customer_name: string | null;
      dsa_name: string | null;
      commission_name: string | null;
      sn: string | null;
      product_detail: string | null;
      order_status: string | null;
      amount_paid: number | null;
    }> = [];
    let saleFrom = 0;
    while (true) {
      const { data: sales } = await admin
        .from('shs_sales')
        .select(
          'order_no, order_date, branch, customer_name, dsa_name, commission_name, sn, product_detail, order_status, amount_paid'
        )
        .range(saleFrom, saleFrom + sStep - 1);
      if (!sales || sales.length === 0) break;
      salesRows.push(...sales);
      if (sales.length < sStep) break;
      saleFrom += sStep;
    }

    // 2b. Fetch all aftersales replacement records (paginated)
    const aftersalesRows: Array<{
      aftersales_order_no: string;
      sales_order_no: string | null;
      application_date: string | null;
      branch: string | null;
      customer_name: string | null;
      dsa_name: string | null;
      business_manager: string | null;
      product_name: string | null;
      device_sku: string | null;
      old_serial_number: string | null;
      new_serial_number: string | null;
      work_order_type: string | null;
      audit_status: string | null;
      replacement_status: string | null;
    }> = [];
    try {
      let asFrom = 0;
      while (true) {
        const { data: asData } = await admin
          .from('shs_aftersales_records')
          .select('*')
          .range(asFrom, asFrom + sStep - 1);
        if (!asData || asData.length === 0) break;
        aftersalesRows.push(...asData);
        if (asData.length < sStep) break;
        asFrom += sStep;
      }
    } catch {
      // Table may not have rows yet
    }

    // Step 1.2: Supplement aftersalesRows with local aftersales_cache.json so all 328 Approved/Replaced swaps are always included
    const AFTERSALES_CACHE_FILE = path.resolve(process.cwd(), '../AfterSales_Verifier/cache/aftersales_cache.json');
    if (fs.existsSync(AFTERSALES_CACHE_FILE)) {
      try {
        const asCache = JSON.parse(fs.readFileSync(AFTERSALES_CACHE_FILE, 'utf-8'));
        const existingOrderNos = new Set(aftersalesRows.map((r) => String(r.aftersales_order_no || '').trim()));
        for (const r of Object.values(asCache) as any[]) {
          const orderNo = String(r['After-Sales Order Number'] || '').trim();
          if (!orderNo || orderNo.includes('(') || /^\d{4}-\d{2}-\d{2}/.test(orderNo)) continue;
          if (!existingOrderNos.has(orderNo)) {
            aftersalesRows.push({
              aftersales_order_no: orderNo,
              sales_order_no: String(r['Sales Order'] || '').trim() || null,
              application_date: r['Application Date'] && r['Application Date'] !== 'N/A' ? r['Application Date'] : null,
              branch: r['Branch'] && r['Branch'] !== 'N/A' ? String(r['Branch']).trim() : null,
              customer_name: r['Customer Name'] && r['Customer Name'] !== 'N/A' ? String(r['Customer Name']).trim() : null,
              dsa_name: r['Sales Representative'] && r['Sales Representative'] !== 'N/A' ? String(r['Sales Representative']).trim() : null,
              business_manager: r['Business Manager'] && r['Business Manager'] !== 'N/A' ? String(r['Business Manager']).trim() : null,
              product_name: r['After-Sales Product'] && r['After-Sales Product'] !== 'N/A' ? String(r['After-Sales Product']).trim() : null,
              device_sku: r['Device SKU'] && r['Device SKU'] !== 'N/A' && r['Device SKU'] !== '--' ? String(r['Device SKU']).trim() : null,
              old_serial_number: r['Old Serial Number'] && r['Old Serial Number'] !== 'N/A' && r['Old Serial Number'] !== '--' ? String(r['Old Serial Number']).trim() : null,
              new_serial_number: r['New Serial Number'] && r['New Serial Number'] !== 'N/A' && r['New Serial Number'] !== '--' ? String(r['New Serial Number']).trim() : null,
              work_order_type: r['Work Order Type'] || 'Replacement Instead of Repair',
              audit_status: r['Audit Status'] ? String(r['Audit Status']).trim() : null,
              replacement_status: r['Replacement Status'] ? String(r['Replacement Status']).trim() : null,
            });
            existingOrderNos.add(orderNo);
          }
        }
      } catch (err) {
        console.warn('Failed reading local aftersales cache fallback:', err);
      }
    }

    // 3. Build Staff -> Branch & Explicit Role Maps
    // Composite key mapping: normStaffKey(name, branch) or lowercase name
    const staffBranch = new Map<string, string>();
    const explicitRole = new Map<string, string>();
    const displayNames = new Map<string, string>();

    for (const s of staffRows) {
      const n = normName(s.staff_name);
      if (!n) continue;
      displayNames.set(n, s.staff_name.trim());
      const b = normalizeBranchName(s.branch);
      if (b && b !== 'Other') {
        staffBranch.set(n, b);
        staffBranch.set(`${n}:::${normName(b)}`, b);
      }
      if (s.role) {
        explicitRole.set(n, s.role.toUpperCase().trim());
        if (b !== 'Other') explicitRole.set(`${n}:::${normName(b)}`, s.role.toUpperCase().trim());
      }
    }

    for (const s of salesRows) {
      const b = normalizeBranchName(s.branch, s.order_date);
      if (!b || b === 'Other') continue;
      for (const rawAgent of [s.commission_name, s.dsa_name]) {
        const n = normName(rawAgent);
        if (n && n !== 'direct / branch sale' && !staffBranch.has(n)) {
          staffBranch.set(n, b);
          staffBranch.set(`${n}:::${normName(b)}`, b);
          if (rawAgent) displayNames.set(n, rawAgent.trim());
        }
      }
    }

    // Transit location aliases (normalized via Step 1.4 merger map)
    const KNOWN_TRANSIT_LOCATIONS: Record<string, string> = {
      'badagry': 'BADAGRY',
      'abeokuta': 'ABEOKUTA',
      'ekiti': 'EKITI',
      'ilorin': 'ILORIN',
      'ibadan': 'IBADAN',
      'nasarawa': 'Lafia',
      'benin': 'BENIN',
      'oyo': 'IBADAN',
      'olodo': 'IBADAN',
      'saki': 'IBADAN',
      'otukpo': 'MAKURDI',
      'benue': 'MAKURDI',
      'kaduna': 'SABO',
      'kafanchan': 'SABO',
      'abuja': 'Maraba',
      'kogi': 'AYINGBA',
    };
    for (const [locKey, locBranch] of Object.entries(KNOWN_TRANSIT_LOCATIONS)) {
      if (!staffBranch.has(locKey)) {
        staffBranch.set(locKey, locBranch);
        displayNames.set(locKey, `${locBranch} Location Pool`);
      }
    }

    // 4. Filter valid completed/active transfer orders and sort chronologically (oldest -> newest)
    const validOrders: any[] = [];
    for (const [allotNo, order] of Object.entries(cache) as any) {
      const status = String(order.allot_status || '').trim();
      if (status === 'Reject Inventory Entry' || status === 'Draft') continue;
      validOrders.push({
        ...order,
        allot_no: order.allot_no || allotNo,
      });
    }

    validOrders.sort((a, b) => {
      const tA = String(a.allot_time || '');
      const tB = String(b.allot_time || '');
      if (tA !== tB) return tA.localeCompare(tB);
      return String(a.allot_no || '').localeCompare(String(b.allot_no || ''));
    });

    // 5. Multi-pass transfer-partner branch inference for unmapped custodians
    for (let pass = 0; pass < 3; pass++) {
      const partnerVotes = new Map<string, Map<string, number>>();
      const addVote = (person: string, branch: string) => {
        if (!partnerVotes.has(person)) partnerVotes.set(person, new Map());
        const m = partnerVotes.get(person)!;
        m.set(branch, (m.get(branch) || 0) + 1);
      };

      for (const o of validOrders) {
        const s = normName(o.sender);
        const r = normName(o.receiver);
        if (!s || !r || isHqWarehouse(s) || isHqWarehouse(r)) continue;
        const sb = staffBranch.get(s);
        const rb = staffBranch.get(r);
        if (sb && !rb) addVote(r, sb);
        if (rb && !sb) addVote(s, rb);
      }

      for (const [person, votes] of partnerVotes.entries()) {
        if (!staffBranch.has(person)) {
          let bestBranch = '';
          let bestCount = 0;
          for (const [br, cnt] of votes.entries()) {
            if (cnt > bestCount) {
              bestCount = cnt;
              bestBranch = br;
            }
          }
          if (bestBranch) {
            staffBranch.set(person, bestBranch);
          }
        }
      }
    }

    // 6. Classify custodian roles (SCR / TSE / DSA)
    const hqInbounds = new Map<string, number>();
    const staffOutbounds = new Map<string, number>();
    const knownPartSkus = new Set<string>();

    for (const o of validOrders) {
      const rawS = String(o.sender || '').trim();
      const rawR = String(o.receiver || '').trim();
      const s = normName(rawS);
      const r = normName(rawR);
      if (s && !displayNames.has(s)) displayNames.set(s, rawS);
      if (r && !displayNames.has(r)) displayNames.set(r, rawR);

      if (isHqWarehouse(s) && r && !isHqWarehouse(r)) {
        hqInbounds.set(r, (hqInbounds.get(r) || 0) + 1);
      } else if (s && !isHqWarehouse(s) && r && !isHqWarehouse(r)) {
        staffOutbounds.set(s, (staffOutbounds.get(s) || 0) + 1);
      }

      for (const pt of o.parts_products || []) {
        if (pt?.sku) knownPartSkus.add(String(pt.sku).trim().toUpperCase());
      }
    }

    const branchPrimaryScr = new Map<string, string>();
    const branchCandidates = new Map<string, string[]>();
    for (const [person, br] of staffBranch.entries()) {
      if ((hqInbounds.get(person) || 0) > 0) {
        if (!branchCandidates.has(br)) branchCandidates.set(br, []);
        branchCandidates.get(br)!.push(person);
      }
    }
    for (const [br, candidates] of branchCandidates.entries()) {
      candidates.sort((a, b) => {
        const scoreA = (hqInbounds.get(a) || 0) * 1000 + (staffOutbounds.get(a) || 0);
        const scoreB = (hqInbounds.get(b) || 0) * 1000 + (staffOutbounds.get(b) || 0);
        return scoreB - scoreA;
      });
      if (candidates[0]) branchPrimaryScr.set(br, candidates[0]);
    }

    const resolveRole = (personNorm: string): 'SCR' | 'TSE' | 'DSA' | 'TRANSIT' => {
      if (KNOWN_TRANSIT_LOCATIONS[personNorm]) return 'TRANSIT';
      const exp = explicitRole.get(personNorm) || '';
      if (exp.includes('SCR')) return 'SCR';
      const br = staffBranch.get(personNorm);
      if (br && branchPrimaryScr.get(br) === personNorm) return 'SCR';
      if (exp.includes('TSE')) return 'TSE';
      if ((staffOutbounds.get(personNorm) || 0) >= 10) return 'TSE';
      return 'DSA';
    };

    // 7. Replay Chronological Double-Entry Custodial Ledger
    // - Serialized units tracked by unique SN -> { holderNorm, sn, paygo_no, sku, allot_no, received_date }
    // - Non-serialized parts tracked per custodian & per SKU (-sender, +receiver)
    interface HeldSnRecord {
      holderNorm: string;
      sn: string;
      paygo_no: string;
      sku: string;
      allot_no: string;
      received_date: string;
    }

    const snHolder = new Map<string, HeldSnRecord>();
    const custodianParts = new Map<string, Map<string, number>>();
    const adjustCustodianPart = (personNorm: string, sku: string, delta: number) => {
      if (!personNorm || !sku) return;
      if (!custodianParts.has(personNorm)) custodianParts.set(personNorm, new Map());
      const m = custodianParts.get(personNorm)!;
      m.set(sku, (m.get(sku) || 0) + delta);
    };

    const postCutoffHqOrders: Array<{
      allot_no: string;
      allot_time: string;
      sender: string;
      receiver: string;
      to_branch: string;
      units_count: number;
      parts_count: number;
    }> = [];

    for (const o of validOrders) {
      const rawS = String(o.sender || '').trim();
      const rawR = String(o.receiver || '').trim();
      const s = normName(rawS);
      const r = normName(rawR);
      const sIsHq = isHqWarehouse(s);
      const rIsHq = isHqWarehouse(r);
      const rBranch = rIsHq ? 'HQ' : staffBranch.get(r) || 'Other';

      const allotTimeStr = String(o.allot_time || '').trim();
      if (sIsHq && !rIsHq && allotTimeStr >= '2026-09-29') {
        const uCount = (o.paygo_products || []).length;
        const pCount = (o.parts_products || []).reduce(
          (acc: number, p: any) => acc + (Number(p.quantity) || 0),
          0
        );
        postCutoffHqOrders.push({
          allot_no: o.allot_no,
          allot_time: allotTimeStr,
          sender: rawS || 'Lagos HQ',
          receiver: rawR,
          to_branch: rBranch,
          units_count: uCount,
          parts_count: pCount,
        });
      }

      for (const eq of o.paygo_products || []) {
        const eqStatus = String(eq.status || '').trim();
        if (eqStatus === 'Reject Inventory Entry' || eqStatus === 'Draft') continue;
        const sn = String(eq.sn || '').trim();
        if (!sn) continue;
        if (rIsHq) {
          snHolder.delete(sn);
        } else if (r) {
          snHolder.set(sn, {
            holderNorm: r,
            sn,
            paygo_no: String(eq.paygo_no || '').trim(),
            sku: String(eq.sku || '').trim().toUpperCase(),
            allot_no: String(o.allot_no || '').trim(),
            received_date: allotTimeStr,
          });
        }
      }

      for (const pt of o.parts_products || []) {
        const qty = Number(pt.quantity) || 0;
        const sku = String(pt.sku || '').trim().toUpperCase();
        if (qty <= 0 || !sku) continue;
        if (!sIsHq && s) {
          adjustCustodianPart(s, sku, -qty);
        }
        if (!rIsHq && r) {
          adjustCustodianPart(r, sku, qty);
        }
      }
    }

    // Clamp any transient negative custodian part balances from pre-cutoff transfers before applying sales
    // by consolidating net parts at the branch level per custodian
    // 8. Process Verified Customer Sales & Deduct Sold SNs + Combo Accessories
    const salesByBranch: Record<string, { total: number; last30: number }> = {};
    let maxSaleTime = 0;
    for (const s of salesRows) {
      const t = new Date(s.order_date).getTime();
      if (!Number.isNaN(t) && t > maxSaleTime) maxSaleTime = t;
    }
    const refNow = maxSaleTime > 0 ? maxSaleTime : Date.now();
    const thirtyDaysAgo = refNow - 30 * 86400 * 1000;

    const unmatchedSalesByAgent = new Map<string, number>();
    const unmatchedSalesByBranch: Record<string, number> = {};
    const soldPartsByAgent = new Map<string, Map<string, number>>();
    const soldPartsByBranch = new Map<string, Map<string, number>>();

    const addSoldPart = (
      map: Map<string, Map<string, number>>,
      key: string,
      sku: string,
      qty: number
    ) => {
      if (!map.has(key)) map.set(key, new Map());
      const m = map.get(key)!;
      m.set(sku, (m.get(sku) || 0) + qty);
    };

    // Step 1.3: Smart Octopus Matching for Refunded Orders
    // Build lookup indexes over active (paid, non-pending, non-refunded) orders
    // so refunded orders can be checked for: (1) Customer rebooking, (2) Same SN, (3) Accessory combo delta.
    const activeBySn = new Map<string, typeof salesRows>();
    const activeByCustomer = new Map<string, typeof salesRows>();
    for (const s of salesRows) {
      const statusLower = String(s.order_status || '').toLowerCase();
      const isActivePaid =
        Number(s.amount_paid || 0) > 0 &&
        !statusLower.includes('pending') &&
        !statusLower.includes('refund');
      if (!isActivePaid) continue;

      const snKey = String(s.sn || '').trim();
      if (snKey) {
        if (!activeBySn.has(snKey)) activeBySn.set(snKey, []);
        activeBySn.get(snKey)!.push(s);
      }
      const custKey = normName(s.customer_name);
      if (custKey) {
        if (!activeByCustomer.has(custKey)) activeByCustomer.set(custKey, []);
        activeByCustomer.get(custKey)!.push(s);
      }
    }

    let refundedMatchedRebook = 0;
    let refundedTrueReturn = 0;

    for (const s of salesRows) {
      const statusLower = String(s.order_status || '').toLowerCase();
      const isPaid =
        Number(s.amount_paid || 0) > 0 &&
        !statusLower.includes('pending');
      if (!isPaid) continue;

      // Smart Octopus Check for Refunded orders:
      // - If matched to an active rebooked order (by SN or Customer), the active rebooked order already
      //   deducts the physical SN once and deducts the exact final accessory combo (including any added/changed parts).
      // - If NOT matched to any active order, it was genuinely refunded/returned to branch stock.
      if (statusLower.includes('refund')) {
        const cleanRefSn = String(s.sn || '').trim();
        const custNorm = normName(s.customer_name);
        const rebookMatch =
          (cleanRefSn && activeBySn.get(cleanRefSn)?.[0]) ||
          (custNorm && activeByCustomer.get(custNorm)?.[0]) ||
          null;
        if (rebookMatch) {
          refundedMatchedRebook += 1;
        } else {
          refundedTrueReturn += 1;
        }
        continue;
      }

      const agentNorm = normName(s.commission_name || s.dsa_name);
      const rawSalesBranch = normalizeBranchName(s.branch, s.order_date);
      const branch =
        (rawSalesBranch !== 'Other' ? rawSalesBranch : '') ||
        (agentNorm && staffBranch.get(agentNorm)) ||
        'Other';

      if (!salesByBranch[branch]) salesByBranch[branch] = { total: 0, last30: 0 };
      salesByBranch[branch].total += 1;

      const orderTime = new Date(s.order_date).getTime();
      if (!Number.isNaN(orderTime) && orderTime >= thirtyDaysAgo) {
        salesByBranch[branch].last30 += 1;
      }

      const cleanSn = String(s.sn || '').trim();
      if (cleanSn && snHolder.has(cleanSn)) {
        snHolder.delete(cleanSn);
      } else {
        if (agentNorm && agentNorm !== 'direct / branch sale') {
          unmatchedSalesByAgent.set(agentNorm, (unmatchedSalesByAgent.get(agentNorm) || 0) + 1);
        } else {
          unmatchedSalesByBranch[branch] = (unmatchedSalesByBranch[branch] || 0) + 1;
        }
      }

      // Decompose ProductDetail combo bundle
      const detailStr = String(s.product_detail || '').trim();
      let deductedPartsForSale = 0;
      if (detailStr) {
        const parts = detailStr.split(',');
        for (const itemStr of parts) {
          const [rawSku, rawQty] = itemStr.split('*');
          const sku = String(rawSku || '').trim().toUpperCase();
          const qty = Number(rawQty) || 1;
          if (!sku) continue;
          const isAccessoryOrPanel =
            knownPartSkus.has(sku) ||
            sku.startsWith('A-') ||
            sku.startsWith('P-PV') ||
            sku.startsWith('P-B300');
          if (isAccessoryOrPanel) {
            if (agentNorm && agentNorm !== 'direct / branch sale') {
              addSoldPart(soldPartsByAgent, agentNorm, sku, qty);
            } else {
              addSoldPart(soldPartsByBranch, branch, sku, qty);
            }
            deductedPartsForSale += qty;
          }
        }
      }
    }

    // 8b. Process Verified Aftersales Swaps & Replacements
    // Rules:
    // - Replacement unit (New Serial Number or accessory) must be deducted from the selling DSA's active inventory.
    // - Defective unit (Old Serial Number) is logged separately into the Defective Log and NOT returned to active SCR/TSE commercial stock.
    const defectiveDevicesByBranch = new Map<
      string,
      Array<{
        old_sn: string;
        new_sn: string | null;
        aftersales_order_no: string;
        sales_order_no: string | null;
        sku: string;
        label: string;
        branch: string;
        dsa_name: string;
        customer_name: string | null;
        swap_date: string;
      }>
    >();

    for (const asRec of aftersalesRows) {
      const auditStatus = String(asRec.audit_status || '').trim().toLowerCase();
      const replStatus = String(asRec.replacement_status || '').trim().toLowerCase();
      if (auditStatus !== 'approved' || replStatus !== 'replaced') {
        continue;
      }

      const newSn = String(asRec.new_serial_number || '').trim();
      const oldSn = String(asRec.old_serial_number || '').trim();
      const dsaNorm = normName(asRec.dsa_name);
      const rawAsBranch = normalizeBranchName(asRec.branch, asRec.application_date);
      const branch =
        (rawAsBranch !== 'Other' ? rawAsBranch : '') ||
        (dsaNorm ? staffBranch.get(dsaNorm) : '') ||
        'Other';

      // 1. Debit the fresh replacement unit from active stock
      if (newSn && newSn !== '--' && newSn !== 'N/A') {
        if (snHolder.has(newSn)) {
          snHolder.delete(newSn);
        } else if (dsaNorm) {
          unmatchedSalesByAgent.set(dsaNorm, (unmatchedSalesByAgent.get(dsaNorm) || 0) + 1);
        } else if (branch && branch !== 'Other') {
          unmatchedSalesByBranch[branch] = (unmatchedSalesByBranch[branch] || 0) + 1;
        }
      }

      // If replacement is an accessory part (e.g. fan or panel)
      const sku = String(asRec.device_sku || '').trim().toUpperCase();
      if (sku && sku !== '--' && sku !== 'N/A' && isAccessorySku(sku, knownPartSkus)) {
        if (dsaNorm) {
          addSoldPart(soldPartsByAgent, dsaNorm, sku, 1);
        } else if (branch && branch !== 'Other') {
          addSoldPart(soldPartsByBranch, branch, sku, 1);
        }
      }

      // 2. Log defective unit separately into the defective registry (NOT returned to commercial stock)
      if (oldSn && oldSn !== '--' && oldSn !== 'N/A') {
        if (!defectiveDevicesByBranch.has(branch)) {
          defectiveDevicesByBranch.set(branch, []);
        }
        defectiveDevicesByBranch.get(branch)!.push({
          old_sn: oldSn,
          new_sn: newSn || null,
          aftersales_order_no: asRec.aftersales_order_no,
          sales_order_no: asRec.sales_order_no || null,
          sku: sku || 'DEFECTIVE-SHS',
          label: getSkuLabel(sku) || 'Defective Swapped Unit',
          branch,
          dsa_name: asRec.dsa_name || 'DSA Agent',
          customer_name: asRec.customer_name || null,
          swap_date: asRec.application_date || '',
        });
      }
    }

    // 9. Group remaining unsold SN devices by custodian
    const custodianDevicesMap = new Map<string, CustodianDeviceItem[]>();
    for (const [, rec] of snHolder.entries()) {
      if (!custodianDevicesMap.has(rec.holderNorm)) {
        custodianDevicesMap.set(rec.holderNorm, []);
      }
      custodianDevicesMap.get(rec.holderNorm)!.push({
        sn: rec.sn,
        paygo_no: rec.paygo_no || null,
        sku: rec.sku,
        label: getSkuLabel(rec.sku),
        allot_no: rec.allot_no,
        received_date: rec.received_date,
      });
    }

    // Sort each custodian's devices oldest-first for FIFO unmatched sale deduction
    const custodianRawCount = new Map<string, number>();
    const custodianDeductedCount = new Map<string, number>();

    for (const [personNorm, devList] of custodianDevicesMap.entries()) {
      devList.sort((a, b) => a.received_date.localeCompare(b.received_date));
      custodianRawCount.set(personNorm, devList.length);
      custodianDeductedCount.set(personNorm, 0);
    }

    // Apply agent-level unmatched sales deductions FIFO
    for (const [agentNorm, count] of unmatchedSalesByAgent.entries()) {
      const devList = custodianDevicesMap.get(agentNorm) || [];
      const deduct = Math.min(devList.length, count);
      if (deduct > 0) {
        devList.splice(0, deduct);
        custodianDeductedCount.set(
          agentNorm,
          (custodianDeductedCount.get(agentNorm) || 0) + deduct
        );
      }
      const remainder = count - deduct;
      if (remainder > 0) {
        const br = staffBranch.get(agentNorm) || 'Other';
        unmatchedSalesByBranch[br] = (unmatchedSalesByBranch[br] || 0) + remainder;
      }
    }

    // Apply agent-level sold part deductions
    const PV75_SKU = 'P-PV75-EU-BK-BL-010';
    const PV75G_SKU = 'P-PV75G-SA-BK-BL-010';

    for (const [agentNorm, skuMap] of soldPartsByAgent.entries()) {
      const cMap = custodianParts.get(agentNorm);
      const br = staffBranch.get(agentNorm) || 'Other';
      for (const [sku, qty] of skuMap.entries()) {
        const current = Math.max(0, cMap?.get(sku) || 0);
        const deduct = Math.min(current, qty);
        if (cMap && deduct > 0) {
          cMap.set(sku, current - deduct);
        }
        let rem = qty - deduct;

        // Step 1.1: If PV75 ran out on this custodian, fall back to PV75G (substitute panel)
        if (rem > 0 && cMap && (sku === PV75_SKU || sku === 'P-PV75')) {
          const curG = Math.max(0, cMap.get(PV75G_SKU) || 0);
          const deductG = Math.min(curG, rem);
          if (deductG > 0) {
            cMap.set(PV75G_SKU, curG - deductG);
            rem -= deductG;
          }
        }

        if (rem > 0) {
          addSoldPart(soldPartsByBranch, br, sku, rem);
        }
      }
    }

    // Collect all unique custodians across devices and parts per branch
    const allCustodianNorms = new Set<string>([
      ...custodianDevicesMap.keys(),
      ...custodianParts.keys(),
    ]);

    const branchCustodianRecords = new Map<
      string,
      Array<{
        norm: string;
        display: string;
        role: 'SCR' | 'TSE' | 'DSA' | 'TRANSIT';
        devices: CustodianDeviceItem[];
        raw_inbound_units: number;
        deducted_sales_count: number;
        partsMap: Map<string, number>;
      }>
    >();

    for (const personNorm of allCustodianNorms) {
      const br = staffBranch.get(personNorm) || 'Other';
      if (!branchCustodianRecords.has(br)) branchCustodianRecords.set(br, []);
      const devList = custodianDevicesMap.get(personNorm) || [];
      const pMap = new Map<string, number>();
      const rawParts = custodianParts.get(personNorm);
      if (rawParts) {
        for (const [sku, q] of rawParts.entries()) {
          if (q > 0) pMap.set(sku, q);
        }
      }
      branchCustodianRecords.get(br)!.push({
        norm: personNorm,
        display: displayNames.get(personNorm) || personNorm,
        role: resolveRole(personNorm),
        devices: devList,
        raw_inbound_units: custodianRawCount.get(personNorm) || devList.length,
        deducted_sales_count: custodianDeductedCount.get(personNorm) || 0,
        partsMap: pMap,
      });
    }

    const branchHolding: Record<string, number> = {};
    const branchParts: Record<string, number> = {};
    const branchStaffHolding: Record<string, Record<string, number>> = {};
    const branchStaffRoles: Record<string, Record<string, 'SCR' | 'TSE' | 'DSA'>> = {};
    const branchRoleHolding: Record<string, { scr: number; tse: number; dsa: number }> = {};
    const branchInspectorMap: Record<string, BranchCustodyInspectorData> = {};

    const roleOrder: Array<'DSA' | 'TSE' | 'SCR'> = ['DSA', 'TSE', 'SCR'];

    for (const [br, list] of branchCustodianRecords.entries()) {
      // 1. Deduct remaining branch-level unmatched sales FIFO across DSA -> TSE -> SCR
      let remToDeduct = unmatchedSalesByBranch[br] || 0;
      for (const targetRole of roleOrder) {
        if (remToDeduct <= 0) break;
        for (const item of list) {
          if (item.role !== targetRole || item.devices.length === 0) continue;
          const d = Math.min(item.devices.length, remToDeduct);
          if (d > 0) {
            item.devices.splice(0, d);
            item.deducted_sales_count += d;
            remToDeduct -= d;
          }
          if (remToDeduct <= 0) break;
        }
      }

      // 2. Deduct remaining branch-level sold accessories strictly per exact SKU across DSA -> TSE -> SCR
      // (With Step 1.1: PV75 fallback to PV75G if PV75 is depleted across the branch)
      const brSoldParts = soldPartsByBranch.get(br);
      if (brSoldParts) {
        for (const [sku, qtyToDeduct] of brSoldParts.entries()) {
          let remPart = qtyToDeduct;
          for (const targetRole of roleOrder) {
            if (remPart <= 0) break;
            for (const item of list) {
              if (item.role !== targetRole) continue;
              const cur = item.partsMap.get(sku) || 0;
              if (cur <= 0) continue;
              const d = Math.min(cur, remPart);
              item.partsMap.set(sku, cur - d);
              remPart -= d;
              if (remPart <= 0) break;
            }
          }

          // Step 1.1: If PV75 is depleted at branch level, absorb remainder into PV75G across DSA -> TSE -> SCR
          if (remPart > 0 && (sku === PV75_SKU || sku === 'P-PV75')) {
            for (const targetRole of roleOrder) {
              if (remPart <= 0) break;
              for (const item of list) {
                if (item.role !== targetRole) continue;
                const curG = item.partsMap.get(PV75G_SKU) || 0;
                if (curG <= 0) continue;
                const d = Math.min(curG, remPart);
                item.partsMap.set(PV75G_SKU, curG - d);
                remPart -= d;
                if (remPart <= 0) break;
              }
            }
          }
        }
      }

      let scr = 0;
      let tse = 0;
      let dsa = 0;
      let transit = 0;
      let totalBranchAccessories = 0;
      branchStaffHolding[br] = {};
      branchStaffRoles[br] = {};

      const unitsSkuCounter = new Map<string, number>();
      const partsSkuCounter = new Map<string, number>();
      const custodianDetails: BranchCustodianDetail[] = [];

      for (const item of list) {
        // Sort remaining active devices newest-first for inspection
        item.devices.sort((a, b) => b.received_date.localeCompare(a.received_date));
        const uCount = item.devices.length;

        const accList: SkuBreakdownItem[] = [];
        let accCount = 0;
        for (const [sku, q] of item.partsMap.entries()) {
          if (q > 0) {
            accList.push({ sku, label: getSkuLabel(sku), quantity: q });
            accCount += q;
            partsSkuCounter.set(sku, (partsSkuCounter.get(sku) || 0) + q);
          }
        }
        accList.sort((a, b) => b.quantity - a.quantity);

        for (const dev of item.devices) {
          unitsSkuCounter.set(dev.sku, (unitsSkuCounter.get(dev.sku) || 0) + 1);
        }

        if (uCount > 0) {
          branchStaffHolding[br][item.display] = uCount;
          branchStaffRoles[br][item.display] = item.role as any;
          if (item.role === 'SCR') scr += uCount;
          else if (item.role === 'TSE') tse += uCount;
          else if (item.role === 'TRANSIT') transit += uCount;
          else dsa += uCount;
        }

        totalBranchAccessories += accCount;

        if (uCount > 0 || accCount > 0) {
          custodianDetails.push({
            name: item.display,
            role: item.role,
            units: uCount,
            raw_inbound_units: item.raw_inbound_units,
            deducted_sales_count: item.deducted_sales_count,
            accessories_count: accCount,
            devices: item.devices,
            accessories: accList,
          });
        }
      }

      // Sort custodians: SCR first, then TSE, then DSA, then TRANSIT, then by units desc, then accessories desc
      const roleRank = { SCR: 0, TSE: 1, DSA: 2, TRANSIT: 3 };
      custodianDetails.sort((a, b) => {
        if (roleRank[a.role] !== roleRank[b.role]) return roleRank[a.role] - roleRank[b.role];
        if (b.units !== a.units) return b.units - a.units;
        return b.accessories_count - a.accessories_count;
      });

      const unitsBySku: SkuBreakdownItem[] = Array.from(unitsSkuCounter.entries())
        .map(([sku, quantity]) => ({ sku, label: getSkuLabel(sku), quantity }))
        .sort((a, b) => b.quantity - a.quantity);

      const accessoriesBySku: SkuBreakdownItem[] = Array.from(partsSkuCounter.entries())
        .map(([sku, quantity]) => ({ sku, label: getSkuLabel(sku), quantity }))
        .sort((a, b) => b.quantity - a.quantity);

      const netBranchUnits = scr + tse + dsa + transit;
      branchHolding[br] = netBranchUnits;
      branchRoleHolding[br] = { scr, tse, dsa, transit } as any;
      branchParts[br] = totalBranchAccessories;

      const defectiveList = defectiveDevicesByBranch.get(br) || [];

      branchInspectorMap[br] = {
        branch: br,
        total_units: netBranchUnits,
        scr_holding: scr,
        tse_holding: tse,
        dsa_holding: dsa,
        transit_holding: transit,
        defective_count: defectiveList.length,
        defective_devices: defectiveList,
        accessories_count: totalBranchAccessories,
        total_sales: salesByBranch[br]?.total || 0,
        custodians: custodianDetails,
        units_by_sku: unitsBySku,
        accessories_by_sku: accessoriesBySku,
      };
    }

    for (const br of Object.keys(salesByBranch)) {
      if (!(br in branchHolding)) {
        branchHolding[br] = 0;
        branchRoleHolding[br] = { scr: 0, tse: 0, dsa: 0 };
        branchParts[br] = 0;
        const defectiveList = defectiveDevicesByBranch.get(br) || [];
        branchInspectorMap[br] = {
          branch: br,
          total_units: 0,
          scr_holding: 0,
          tse_holding: 0,
          dsa_holding: 0,
          transit_holding: 0,
          defective_count: defectiveList.length,
          defective_devices: defectiveList,
          accessories_count: 0,
          total_sales: salesByBranch[br]?.total || 0,
          custodians: [],
          units_by_sku: [],
          accessories_by_sku: [],
        };
      }
    }

    const snapshot = {
      ledger_version: 3,
      branch_holding: branchHolding,
      branch_role_holding: branchRoleHolding,
      branch_parts: branchParts,
      branch_staff_holding: branchStaffHolding,
      branch_staff_roles: branchStaffRoles,
      sales_by_branch: salesByBranch,
      last_synced_at: new Date().toISOString(),
    };

    const snapshotPath = path.join(process.cwd(), 'src/lib/shs/reconciled_stock_data.json');
    fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2));

    const detailsPath = path.join(process.cwd(), 'src/lib/shs/branch_custody_details.json');
    fs.writeFileSync(detailsPath, JSON.stringify(branchInspectorMap));

    postCutoffHqOrders.sort((a, b) => b.allot_time.localeCompare(a.allot_time));
    const postCutoffPath = path.join(process.cwd(), 'src/lib/shs/post_cutoff_orders.json');
    fs.writeFileSync(postCutoffPath, JSON.stringify(postCutoffHqOrders, null, 2));

    return { success: true, cachedOrders: Object.keys(cache).length };
  } catch (err) {
    console.error('Failed to sync scraped cache to snapshots:', err);
    return { success: false, cachedOrders: 0 };
  }
}

export async function startBackgroundScraperAction(): Promise<{
  success: boolean;
  message: string;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'startBackgroundScraperAction',
    resourceTable: 'shs_transfers',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  try {
    const admin = createAdminClient();

    if (fs.existsSync(STOP_SIGNAL_FILE)) {
      try {
        fs.unlinkSync(STOP_SIGNAL_FILE);
      } catch {
        // ignore
      }
    }

    const allAllots: string[] = [];
    let from = 0;
    const step = 1000;

    while (true) {
      const { data, error: fetchErr } = await admin
        .from('shs_transfers')
        .select('allot_no')
        .order('allot_time', { ascending: false })
        .range(from, from + step - 1);

      if (fetchErr) {
        return { success: false, message: `Database error: ${fetchErr.message}` };
      }
      if (!data || data.length === 0) break;

      for (const r of data) {
        if (r.allot_no) allAllots.push(r.allot_no);
      }
      if (data.length < step) break;
      from += step;
    }

    if (allAllots.length === 0) {
      return {
        success: false,
        message:
          'No transfer orders found in the database. Please upload your transfer ledger first.',
      };
    }

    const allotList = Array.from(new Set(allAllots));

    let alreadyCached = 0;
    if (fs.existsSync(CACHE_FILE)) {
      try {
        const cacheObj = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
        alreadyCached = allotList.filter((a) => a in cacheObj).length;
      } catch {
        alreadyCached = 0;
      }
    }

    fs.writeFileSync(QUEUE_FILE, JSON.stringify(allotList));

    const initialPercent =
      allotList.length > 0 ? Number(((alreadyCached / allotList.length) * 100).toFixed(1)) : 0;
    const initialStatus: ScraperStatus = {
      isRunning: true,
      stage: 'AUTHENTICATING',
      progress: alreadyCached,
      total: allotList.length,
      percent: initialPercent,
      message:
        alreadyCached > 0
          ? `Resuming from ${alreadyCached.toLocaleString()} cached orders (${(
              allotList.length - alreadyCached
            ).toLocaleString()} remaining). Authenticating with Bluetti CRM...`
          : `Starting automated Playwright worker for ${allotList.length.toLocaleString()} transfer orders...`,
    };
    fs.writeFileSync(STATUS_FILE, JSON.stringify(initialStatus, null, 2));

    const child = spawn(
      'python',
      ['-u', WORKER_SCRIPT, QUEUE_FILE, STATUS_FILE, CACHE_FILE],
      {
        cwd: FISR_DIR,
        detached: true,
        stdio: 'ignore',
      }
    );
    child.unref();

    return {
      success: true,
      message:
        alreadyCached > 0
          ? `Scraper resumed at ${alreadyCached.toLocaleString()} / ${allotList.length.toLocaleString()} orders (${initialPercent}%).`
          : `Scraper worker launched for ${allotList.length.toLocaleString()} orders. Follow live progress in the status modal.`,
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Failed to launch scraper: ${err.message}`,
    };
  }
}
