// ============================================================
// PSMI System — Verification Document Storage Helper (Server-Only)
// ============================================================
// Validates allowed file types (JPG, PNG, WEBP, PDF) & size,
// extracts relative bucket paths from legacy public URLs or raw
// paths, and generates short-lived signed URLs so private storage
// works seamlessly for both existing and new uploads.
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';

export const VERIFICATION_BUCKET = 'verification-docs';
export const MAX_VERIFICATION_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf']);

export function validateVerificationFile(file: {
  name?: string;
  type?: string;
  size?: number;
}): { ok: true; contentType: string } | { ok: false; error: string } {
  const name = (file.name || '').trim();
  const extMatch = name.toLowerCase().match(/\.[a-z0-9]+$/);
  const ext = extMatch ? extMatch[0] : '';
  const mime = (file.type || '').trim().toLowerCase();

  if (typeof file.size === 'number' && file.size > MAX_VERIFICATION_FILE_BYTES) {
    return { ok: false, error: `${name || 'File'} exceeds the 10 MB upload limit.` };
  }

  const validMime = mime ? ALLOWED_MIME_TYPES.has(mime) : false;
  const validExt = ext ? ALLOWED_EXTENSIONS.has(ext) : false;

  if (!validMime && !validExt) {
    return {
      ok: false,
      error: `${name || 'File'} is not an allowed format. Only JPG, PNG, WEBP, and PDF files are accepted.`,
    };
  }

  // If MIME is provided and explicitly disallowed (e.g. text/html masquerading as .jpg), reject it
  if (mime && !validMime && mime !== 'application/octet-stream') {
    return {
      ok: false,
      error: `${name || 'File'} has disallowed content type (${mime}). Only JPG, PNG, WEBP, and PDF files are accepted.`,
    };
  }

  const resolvedMime =
    validMime
      ? mime === 'image/jpg'
        ? 'image/jpeg'
        : mime
      : ext === '.pdf'
        ? 'application/pdf'
        : ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : 'image/jpeg';

  return { ok: true, contentType: resolvedMime };
}

export function extractVerificationStoragePath(storageUrlOrPath: string): string | null {
  const raw = (storageUrlOrPath || '').trim();
  if (!raw) return null;

  if (!raw.startsWith('http://') && !raw.startsWith('https://')) {
    return raw.replace(/^\/+/, '');
  }

  try {
    const url = new URL(raw);
    const prefixes = [
      `/storage/v1/object/public/${VERIFICATION_BUCKET}/`,
      `/storage/v1/object/sign/${VERIFICATION_BUCKET}/`,
      `/storage/v1/object/authenticated/${VERIFICATION_BUCKET}/`,
    ];
    for (const prefix of prefixes) {
      const idx = url.pathname.indexOf(prefix);
      if (idx !== -1) {
        return decodeURIComponent(url.pathname.substring(idx + prefix.length));
      }
    }
  } catch {
    return null;
  }

  return null;
}

export async function signVerificationDocUrl(
  storageUrlOrPath: string,
  expiresInSeconds = 3600
): Promise<string> {
  const path = extractVerificationStoragePath(storageUrlOrPath);
  if (!path) return storageUrlOrPath;

  try {
    const admin = createAdminClient();
    const { data, error } = await admin.storage
      .from(VERIFICATION_BUCKET)
      .createSignedUrl(path, expiresInSeconds);
    if (!error && data?.signedUrl) {
      return data.signedUrl;
    }
  } catch {
    // Fallback gracefully to stored value if signing is unavailable
  }

  return storageUrlOrPath;
}
