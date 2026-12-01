// ============================================================
// PSMI System — Shared SHS Branch Alias & Date-Aware Merger
// ============================================================

export const BRANCH_MERGE_CUTOFF_DATE = '2026-11-15';

const BASE_SHS_BRANCH_MERGER_MAP: Record<string, string> = {
  kogi: 'AYINGBA',
  ayingba: 'AYINGBA',
  anyigba: 'AYINGBA',
  kaduna: 'SABO',
  sabo: 'SABO',
  oyo: 'IBADAN',
  olodo: 'IBADAN',
  saki: 'IBADAN',
  ibadan: 'IBADAN',
  benue: 'MAKURDI',
  makurdi: 'MAKURDI',
  markudi: 'MAKURDI',
  abuja: 'Maraba',
  maraba: 'Maraba',
  mararaba: 'Maraba',
  nasarawa: 'Lafia',
  lafia: 'Lafia',
  laffia: 'Lafia',
  abeokuta: 'ABEOKUTA',
  badagry: 'BADAGRY',
  ekiti: 'EKITI',
  benin: 'BENIN',
  ilorin: 'ILORIN',
};

const PSMI_LOCATION_ALIAS_MAP: Record<string, string> = {
  ayingba: 'Ayingba',
  sabo: 'Sabo',
  ibadan: 'Ibadan',
  makurdi: 'Makurdi',
  maraba: 'Maraba',
  mararaba: 'Maraba',
  lafia: 'Lafia',
  abeokuta: 'Abeokuta',
  badagry: 'Badagry',
  ekiti: 'Ekiti',
  benin: 'Benin',
  ilorin: 'Ilorin',
  otukpo: 'Otukpo',
  kafanchan: 'Kafanchan',
  kafancha: 'Kafanchan',
  'ijebu-ode': 'Ijebu Ode',
  'ijebu ode': 'Ijebu Ode',
  auchi: 'Auchi Okpella',
  'auchi okpella': 'Auchi Okpella',
  sango: 'Sango Ota',
  'sango ota': 'Sango Ota',
  shagamu: 'Sagamu',
  sagamu: 'Sagamu',
  oshogbo: 'Osogbo',
  osogbo: 'Osogbo',
  ogbomosho: 'Ogbomoso',
  ogbomoso: 'Ogbomoso',
  'ondo-town': 'Ondo Town',
  'ondo town': 'Ondo Town',
  'abule-egba': 'Abule-Egba',
  'abule egba': 'Abule-Egba',
};

/**
 * Extracts a YYYY-MM-DD prefix from an ISO or CRM timestamp string, or returns null.
 */
function extractDatePrefix(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const match = String(dateStr).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/**
 * Normalizes a branch name for SHS snapshots & ledgers.
 * Otukpo -> MAKURDI and Kafanchan -> SABO only apply on/after 2026-11-15.
 */
export function normalizeShsBranchName(
  raw?: string | null,
  orderDateStr?: string | null
): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed === 'Other' || trimmed === 'N/A') return 'Other';

  const lower = trimmed.toLowerCase();
  const datePrefix = extractDatePrefix(orderDateStr);
  const isPostMerge = !datePrefix || datePrefix >= BRANCH_MERGE_CUTOFF_DATE;

  if (lower === 'otukpo' || lower === 'otupko') {
    return isPostMerge ? 'MAKURDI' : 'Otukpo';
  }
  if (lower === 'kafanchan' || lower === 'kafancha') {
    return isPostMerge ? 'SABO' : 'Kafanchan';
  }

  return BASE_SHS_BRANCH_MERGER_MAP[lower] || trimmed;
}

/**
 * Resolves any CRM/Excel/SHS branch string to the canonical Supabase `locations.name`.
 */
export function resolvePsmiLocationName(
  raw?: string | null,
  orderDateStr?: string | null
): string | null {
  const shsCanonical = normalizeShsBranchName(raw, orderDateStr);
  if (!shsCanonical || shsCanonical === 'Other') return null;

  const lower = shsCanonical.toLowerCase().trim();
  return PSMI_LOCATION_ALIAS_MAP[lower] || shsCanonical;
}
