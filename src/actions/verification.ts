'use server';

// ============================================================
// PSMI System — Verification Server Actions
// ============================================================
// Handles upload of verification documents (waybill, payment
// receipt, payment screenshot) and the verification gate.
// All endpoints enforce requireAccess() and strict file validation.
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import {
  VERIFICATION_BUCKET,
  validateVerificationFile,
  extractVerificationStoragePath,
  signVerificationDocUrl,
} from '@/lib/storage/verification-docs';
import { VerificationDocument } from '@/lib/types/database';

export type DocumentType = 'WAYBILL' | 'PAYMENT_RECEIPT' | 'PAYMENT_SCREENSHOT';

const VALID_DOC_TYPES = new Set<DocumentType>([
  'WAYBILL',
  'PAYMENT_RECEIPT',
  'PAYMENT_SCREENSHOT',
]);

const REQUIRED_DOCS: DocumentType[] = [
  'WAYBILL',
  'PAYMENT_RECEIPT',
  'PAYMENT_SCREENSHOT',
];

export async function uploadVerificationDoc(data: {
  transaction_id: string;
  document_type: DocumentType;
  file: File;
}): Promise<{ data: VerificationDocument | null; error: string | null }> {
  const result = await uploadMultipleVerificationDocs({
    transaction_id: data.transaction_id,
    document_type: data.document_type,
    files: [data.file],
  });

  if (result.errors.length > 0 && result.data.length === 0) {
    return { data: null, error: result.errors[0] };
  }

  return { data: result.data[0] || null, error: null };
}

export async function uploadMultipleVerificationDocs(payload: FormData | {
  transaction_id: string;
  document_type: DocumentType;
  files: File[];
}): Promise<{ data: VerificationDocument[]; errors: string[] }> {
  let transactionId: string;
  let documentType: DocumentType;
  let files: File[];

  if (payload instanceof FormData) {
    transactionId = String(payload.get('transaction_id') || '').trim();
    documentType = String(payload.get('document_type') || '').trim() as DocumentType;
    files = payload.getAll('files') as File[];
  } else {
    transactionId = String(payload.transaction_id || '').trim();
    documentType = payload.document_type;
    files = payload.files || [];
  }

  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF'],
    actionName: 'uploadMultipleVerificationDocs',
    resourceTable: 'verification_documents',
    resourceId: transactionId || 'unknown',
    logSuccess: true,
  });
  if (!auth.ok) {
    return { data: [], errors: [auth.error] };
  }

  if (!transactionId || !VALID_DOC_TYPES.has(documentType) || !files || files.length === 0) {
    return { data: [], errors: ['No files or invalid parameters received for upload.'] };
  }

  const supabase = createAdminClient();
  const uploadedDocs: VerificationDocument[] = [];
  const errors: string[] = [];

  for (const file of files) {
    try {
      const check = validateVerificationFile({
        name: file?.name,
        type: file?.type,
        size: file?.size,
      });
      if (!check.ok) {
        errors.push(check.error);
        continue;
      }

      // Sanitize filename and create unique storage path scoped to transaction
      const originalName = file.name || 'document';
      const sanitizedName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
      const safeTxnId = transactionId.replace(/[^a-zA-Z0-9_-]/g, '');
      const filePath = `${safeTxnId}/${documentType}-${Date.now()}-${sanitizedName}`;

      let fileBuffer: Buffer;
      if (typeof file.arrayBuffer === 'function') {
        const arrayBuffer = await file.arrayBuffer();
        fileBuffer = Buffer.from(arrayBuffer);
      } else {
        fileBuffer = Buffer.from(file as any);
      }

      if (fileBuffer.byteLength > 10 * 1024 * 1024) {
        errors.push(`${originalName} exceeds the 10 MB upload limit.`);
        continue;
      }

      const { error: uploadError } = await supabase.storage
        .from(VERIFICATION_BUCKET)
        .upload(filePath, fileBuffer, {
          contentType: check.contentType,
          upsert: true,
        });

      if (uploadError) {
        errors.push(`Failed to upload ${originalName}: ${uploadError.message}`);
        continue;
      }

      // Store canonical path/URL and immediately sign for UI display
      const { data: doc, error: insertError } = await supabase
        .from('verification_documents')
        .insert({
          transaction_id: transactionId,
          document_type: documentType,
          storage_url: filePath,
        })
        .select()
        .single();

      if (insertError) {
        errors.push(`Failed to save record for ${originalName}: ${insertError.message}`);
      } else if (doc) {
        const signedUrl = await signVerificationDocUrl(doc.storage_url);
        uploadedDocs.push({ ...doc, storage_url: signedUrl });
      }
    } catch (err: any) {
      errors.push(`Failed processing ${(file && file.name) || 'file'}: ${err.message}`);
    }
  }

  return { data: uploadedDocs, errors };
}

export async function deleteVerificationDoc(
  docId: string,
  storageUrl?: string
): Promise<{ error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'deleteVerificationDoc',
    resourceTable: 'verification_documents',
    resourceId: docId,
    logSuccess: true,
  });
  if (!auth.ok) return { error: auth.error };

  const supabase = createAdminClient();

  // Look up authoritative storage_url from DB rather than trusting client-supplied URL
  const { data: existingDoc } = await supabase
    .from('verification_documents')
    .select('id, storage_url')
    .eq('id', docId)
    .maybeSingle();

  const targetUrl = existingDoc?.storage_url || storageUrl || '';
  const storagePath = extractVerificationStoragePath(targetUrl);
  if (storagePath) {
    try {
      await supabase.storage.from(VERIFICATION_BUCKET).remove([storagePath]);
    } catch (e) {
      console.error('Failed to remove storage file:', e);
    }
  }

  const { error: deleteError } = await supabase
    .from('verification_documents')
    .delete()
    .eq('id', docId);

  if (deleteError) {
    return { error: deleteError.message };
  }

  return { error: null };
}

export async function checkVerificationComplete(
  transactionId: string
): Promise<{
  complete: boolean;
  uploaded: DocumentType[];
  missing: DocumentType[];
}> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'checkVerificationComplete',
    resourceTable: 'verification_documents',
    resourceId: transactionId,
  });
  if (!auth.ok) {
    return { complete: false, uploaded: [], missing: REQUIRED_DOCS };
  }

  const supabase = createAdminClient();

  const { data: docs } = await supabase
    .from('verification_documents')
    .select('document_type')
    .eq('transaction_id', transactionId);

  const uploaded = Array.from(
    new Set((docs || []).map((d) => d.document_type as DocumentType))
  );
  const missing = REQUIRED_DOCS.filter((t) => !uploaded.includes(t));

  return {
    complete: missing.length === 0,
    uploaded,
    missing,
  };
}

export async function getVerificationDocs(
  transactionId: string
): Promise<{ data: VerificationDocument[]; error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER', 'BRANCH_STAFF', 'VIEWER'],
    actionName: 'getVerificationDocs',
    resourceTable: 'verification_documents',
    resourceId: transactionId,
  });
  if (!auth.ok) return { data: [], error: auth.error };

  const supabase = createAdminClient();

  const { data, error } = await supabase
    .from('verification_documents')
    .select('*')
    .eq('transaction_id', transactionId)
    .order('uploaded_at', { ascending: true });

  if (error) {
    return { data: [], error: error.message };
  }

  const signedDocs = await Promise.all(
    (data || []).map(async (doc) => ({
      ...doc,
      storage_url: await signVerificationDocUrl(doc.storage_url),
    }))
  );

  return { data: signedDocs, error: null };
}

export async function markTransactionVerified(data: {
  transaction_id: string;
  user_id?: string;
}): Promise<{ error: string | null }> {
  const auth = await requireAccess({
    roles: ['ADMIN', 'WAREHOUSE_MANAGER'],
    actionName: 'markTransactionVerified',
    resourceTable: 'transactions',
    resourceId: data.transaction_id,
    logSuccess: true,
  });
  if (!auth.ok) return { error: auth.error };

  const supabase = createAdminClient();

  // Check verification completeness
  const { complete, missing } = await checkVerificationComplete(
    data.transaction_id
  );

  if (!complete) {
    return {
      error: `Missing verification documents: ${missing.join(', ')}`,
    };
  }

  // Mark transaction as verified
  const { error: txnError } = await supabase
    .from('transactions')
    .update({ verified: true })
    .eq('id', data.transaction_id);

  if (txnError) {
    return { error: txnError.message };
  }

  // Get all serial numbers from this transaction
  const { data: items } = await supabase
    .from('transaction_items')
    .select('serial_number')
    .eq('transaction_id', data.transaction_id);

  if (items && items.length > 0) {
    const serialNumbers = items.map((i) => i.serial_number);

    // Update all units to SOLD
    const { error: updateError } = await supabase
      .from('inventory_units')
      .update({ status: 'SOLD' })
      .in('serial_number', serialNumbers);

    if (updateError) {
      console.error('Failed to mark units as SOLD:', updateError.message);
    }
  }

  return { error: null };
}
