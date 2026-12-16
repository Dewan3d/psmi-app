// ============================================================
// PSMI System — Phase 1: Ground Zero Baseline Engine
// ============================================================
// Parses BRANCH SUMARRY 2 (latest date block), normalizes
// canonical branches & SKUs, and identifies serialized vs
// accessory SKUs and Unclaimed non-branch pools.
// ============================================================

import * as XLSX from 'xlsx';
import { resolvePsmiLocationName } from '@/lib/shs/branch-aliases';

const UNCLAIMED_BRANCH_KEYS = new Set([
  'other',
  'clint-test',
  'clint-test1',
  'epe',
  'novel',
  '222',
  'n/a',
  'unknown',
  '',
]);

export function canonicalizeSku(raw: string | null | undefined): string {
  let s = String(raw || '').trim().toUpperCase();
  if (!s) return '';
  // Fix common Excel typo where trailing -P0 was typed with letter O (-PO)
  s = s.replace(/-PO$/, '-P0');
  // Normalize known Excel shorthand SKUs
  if (s === 'PV55-EU-BK-BL-010') return 'P-PV55-EU-BK-BL-010';
  if (s === 'P-EB240-UK-BU-BL010') return 'P-EB240-UK-BU-BL-010';
  return s;
}

export function isAccessorySku(rawSku: string | null | undefined): boolean {
  const s = canonicalizeSku(rawSku);
  if (!s) return true;
  if (s.startsWith('A-') || s.startsWith('A/')) return true;
  if (s.startsWith('P-PV') || s.startsWith('PV')) return true;
  if (
    s.includes('PANEL') ||
    s.includes('FAN') ||
    s.includes('LCD') ||
    s.includes('TV') ||
    s.includes('FREEZER') ||
    s.includes('WATERPUR') ||
    s.includes('RADIO') ||
    s.includes('(CASE)') ||
    s.includes('LEDL') ||
    s.includes('LINE-')
  ) {
    return true;
  }
  return false;
}

/**
 * Identifies non-PAYGO retail Power Stations sold via normal payment transactions
 * (manually recorded in PSMI `/sales` rather than Bluetti PAYGO CRM).
 * Excludes PAYGO variants ending in `-P0`.
 */
export function isNonPaygoPowerStationSku(rawSku: string | null | undefined): boolean {
  const s = canonicalizeSku(rawSku);
  if (!s || isAccessorySku(s)) return false;
  if (s.endsWith('-P0')) return false;
  return (
    s.includes('EB3A') ||
    s.includes('AC70P') ||
    s.includes('AC300') ||
    s.includes('B300') ||
    s.includes('AC500') ||
    s.includes('AC200') ||
    s.includes('EB240') ||
    s.includes('EL100V2') ||
    s.includes('PR200V2') ||
    s.includes('PB200') ||
    s.includes('P-B500') ||
    s.includes('EP500')
  );
}

/**
 * Returns true if a SKU belongs to an eligible HQ -> Branch outbound item
 * for automatic PSMI `/outbound` processing:
 *  - All variants of New SHS: P80, P150, P260, P510, ASTAR (M170)
 *  - All accessories (solar panels, fans, TVs, freezers, radios, etc.)
 * Excludes:
 *  - AC180 (handled manually in PSMI `/outbound` together with exact PV225W panel counts;
 *    SHS sales, DSA/TSE/SCR custody, wallets, and Ground Zero still track AC180 normally!)
 *  - Legacy-only SHS units (P-100, P-200, P-350, E-60, E-40, AC200MAX, etc.).
 */
export function isEligibleHqOutboundSku(rawSku: string | null | undefined): boolean {
  const s = canonicalizeSku(rawSku);
  if (!s) return false;
  if (isAccessorySku(s)) return true;
  return (
    s.includes('P80') ||
    s.includes('P150') ||
    s.includes('P260') ||
    s.includes('P510') ||
    s.includes('ASTAR')
  );
}

/**
 * Returns true if an HQ transfer contains AT LEAST ONE eligible SKU
 * (so mixed orders like P80 + E-60 or accessories-only orders pass through,
 * while legacy-only orders like a single P-200 / P-100 / E-60 are filtered out).
 */
export function isEligibleHqOutboundTransfer(skus: Iterable<string | null | undefined>): boolean {
  for (const raw of skus) {
    if (isEligibleHqOutboundSku(raw)) return true;
  }
  return false;
}

export function canonicalizeGroundZeroBranch(
  rawBranch: string | null | undefined,
  dateStr?: string | null
): { branch: string; isUnclaimed: boolean } {
  const trimmed = String(rawBranch || '').trim();
  const lower = trimmed.toLowerCase();
  if (
    UNCLAIMED_BRANCH_KEYS.has(lower) ||
    lower.includes('clint-test') ||
    lower.includes('novel') ||
    lower === 'epe'
  ) {
    return { branch: 'Unclaimed', isUnclaimed: true };
  }

  // Strip trailing "AS AT DD/MM/YY" if present
  const stripped = trimmed.replace(/\s+as\s+at\s+.*$/i, '').trim();
  if (!stripped || UNCLAIMED_BRANCH_KEYS.has(stripped.toLowerCase())) {
    return { branch: 'Unclaimed', isUnclaimed: true };
  }

  const resolved = resolvePsmiLocationName(stripped, dateStr || '2026-11-27');
  if (!resolved || resolved === 'Other') {
    return { branch: 'Unclaimed', isUnclaimed: true };
  }

  // Normalize casing consistently (Title Case per word/hyphen so SULEJA === Suleja, ABULE-EGBA === Abule-Egba)
  const clean = resolved
    .trim()
    .toLowerCase()
    .replace(/(^|[\s-])([a-z])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`);
  if (UNCLAIMED_BRANCH_KEYS.has(clean.toLowerCase())) {
    return { branch: 'Unclaimed', isUnclaimed: true };
  }
  return { branch: clean, isUnclaimed: false };
}

export interface ParsedBaselineItem {
  branch: string;
  sku: string;
  isSerialized: boolean;
  physicalQty: number;
}

export interface ParsedBaselineSheet {
  sheetName: string;
  snapshotDateLabel: string;
  branchCount: number;
  skuCount: number;
  items: ParsedBaselineItem[];
}

/**
 * Parses `BRANCH SUMARRY 2` (or active sheet) from an uploaded Excel ArrayBuffer.
 * Automatically picks the rightmost / latest `"<BRANCH> AS AT <DATE>"` block.
 */
export function parseBranchSummaryExcel(buffer: ArrayBuffer): ParsedBaselineSheet {
  const wb = XLSX.read(buffer, { type: 'array' });
  const targetSheetName =
    wb.SheetNames.find((n) => n.toUpperCase().includes('BRANCH SUMARRY 2')) ||
    wb.SheetNames.find((n) => n.toUpperCase().includes('BRANCH SUMMARY')) ||
    wb.SheetNames[0];

  const ws = wb.Sheets[targetSheetName];
  const grid: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
  if (!grid || grid.length < 2) {
    throw new Error(`Sheet "${targetSheetName}" is empty or missing header rows.`);
  }

  const headerRow = grid[0] || [];

  // Identify date blocks separated by "TOTAL" columns (or grouped by "AS AT <date>")
  type ColDef = { colIdx: number; branch: string; dateLabel: string };
  const blocks: Array<{ dateLabel: string; cols: ColDef[] }> = [];
  let currentCols: ColDef[] = [];
  let currentDateLabel = '';

  for (let c = 2; c < headerRow.length; c++) {
    const rawHeader = String(headerRow[c] ?? '').trim();
    if (!rawHeader) continue;

    if (rawHeader.toUpperCase() === 'TOTAL') {
      if (currentCols.length > 0) {
        blocks.push({ dateLabel: currentDateLabel || 'Latest', cols: currentCols });
        currentCols = [];
        currentDateLabel = '';
      }
      continue;
    }

    const asAtMatch = rawHeader.match(/^(.+?)\s+AS\s+AT\s+(.+)$/i);
    const rawBranchName = asAtMatch ? asAtMatch[1].trim() : rawHeader;
    const dateLabel = asAtMatch ? asAtMatch[2].trim() : currentDateLabel;
    if (dateLabel) currentDateLabel = dateLabel;

    const { branch, isUnclaimed } = canonicalizeGroundZeroBranch(rawBranchName);
    if (!isUnclaimed) {
      currentCols.push({ colIdx: c, branch, dateLabel: dateLabel || 'Latest' });
    }
  }
  if (currentCols.length > 0) {
    blocks.push({ dateLabel: currentDateLabel || 'Latest', cols: currentCols });
  }

  if (blocks.length === 0) {
    throw new Error(
      `No branch columns found in row 1 of "${targetSheetName}". Expected headers like "IBADAN AS AT 27/11/26".`
    );
  }

  // Pick the rightmost (latest) snapshot block
  const latestBlock = blocks[blocks.length - 1];

  // Aggregate physical quantities by (canonicalBranch, canonicalSku)
  const agg = new Map<string, ParsedBaselineItem>();
  const seenBranches = new Set<string>();
  const seenSkus = new Set<string>();

  for (let r = 1; r < grid.length; r++) {
    const row = grid[r];
    if (!row) continue;
    const rawSku = String(row[1] ?? '').trim();
    if (!rawSku || rawSku.toUpperCase() === 'TOTAL' || rawSku.toUpperCase() === 'SKU') {
      continue;
    }

    const sku = canonicalizeSku(rawSku);
    if (!sku) continue;
    const serialized = !isAccessorySku(sku);

    for (const col of latestBlock.cols) {
      const rawVal = row[col.colIdx];
      const num = Number(rawVal);
      if (!Number.isFinite(num) || num <= 0) continue;

      const qty = Math.round(num);
      const key = `${col.branch}:::${sku}`;
      const prev = agg.get(key);
      if (prev) {
        prev.physicalQty += qty;
      } else {
        agg.set(key, {
          branch: col.branch,
          sku,
          isSerialized: serialized,
          physicalQty: qty,
        });
      }
      seenBranches.add(col.branch);
      seenSkus.add(sku);
    }
  }

  return {
    sheetName: targetSheetName,
    snapshotDateLabel: latestBlock.dateLabel,
    branchCount: seenBranches.size,
    skuCount: seenSkus.size,
    items: Array.from(agg.values()),
  };
}
