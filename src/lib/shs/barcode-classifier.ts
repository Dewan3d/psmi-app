// ============================================================
// PSMI System — Bluetti Serial vs. PayGo Barcode Classifier
// ============================================================
// Ported from scan_web_app/src/utils/barcodeClassifier.js.
// Prevents accidental 7-11 digit PayGo barcodes on Bluetti boxes
// from polluting 15-18 char device Serial Number scans.
// ============================================================

/**
 * Checks if a scanned code is a numeric PayGo number (7 to 11 digits).
 * e.g. "689274413", "10256487", "277431516"
 */
export function isPaygoBarcode(text: string | null | undefined): boolean {
  if (!text) return false;
  const clean = text.trim();
  return /^\d{7,11}$/.test(clean);
}

/**
 * Checks if a scanned code is a Bluetti device Serial Number.
 * e.g. "P-2002024031500033", "P5102548412005482", "P1502548310929446"
 */
export function isSerialBarcode(text: string | null | undefined): boolean {
  if (!text) return false;
  const clean = text.trim();

  // Pattern 1: Letter + hyphen + 10+ alphanumerics (e.g. P-2002024031500033, E-602024...)
  if (/^[a-zA-Z]-[a-zA-Z0-9]{10,}$/i.test(clean)) return true;

  // Pattern 2: Letter + 11+ alphanumerics (e.g. P5102548412005482, P1502548310929446)
  if (/^[a-zA-Z][a-zA-Z0-9]{11,}$/i.test(clean)) return true;

  // Pattern 3: General serial (12+ chars containing at least one non-digit)
  if (clean.length >= 12 && !/^\d+$/.test(clean)) return true;

  return false;
}

export function classifyBarcode(text: string | null | undefined): 'serial' | 'paygo' | 'unknown' {
  if (isPaygoBarcode(text)) return 'paygo';
  if (isSerialBarcode(text)) return 'serial';
  return 'unknown';
}
