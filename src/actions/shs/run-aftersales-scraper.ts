'use server';

// ============================================================
// PSMI System — Automated After-Sales CRM Background Scraper Server Action
// ============================================================

import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { syncScrapedCacheToSnapshotsAction } from './run-scraper';

export interface AftersalesScraperStatus {
  isRunning: boolean;
  stage: 'IDLE' | 'AUTHENTICATING' | 'AUTHENTICATED' | 'SCRAPING' | 'PAUSED' | 'COMPLETED' | 'ERROR';
  progress: number;
  total: number;
  percent: number;
  message: string;
  error?: string | null;
  updatedAt?: string;
}

const AFTERSALES_DIR = path.resolve(process.cwd(), '../AfterSales_Verifier');
const STATUS_FILE = path.join(AFTERSALES_DIR, 'aftersales_status.json');
const STOP_SIGNAL_FILE = path.join(AFTERSALES_DIR, 'stop_aftersales.signal');
const CACHE_FILE = path.join(AFTERSALES_DIR, 'cache/aftersales_cache.json');
const WORKER_SCRIPT = path.join(AFTERSALES_DIR, 'auto_aftersales_worker.py');

export async function getAftersalesScraperStatusAction(): Promise<AftersalesScraperStatus> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'getAftersalesScraperStatusAction',
    resourceTable: 'shs_aftersales_records',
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
        message: 'No after-sales scraper run currently active.',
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
      message: 'Failed to read after-sales scraper status file.',
      error: err?.message,
    };
  }
}

export async function stopAftersalesScraperAction(): Promise<{ success: boolean; message: string }> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'stopAftersalesScraperAction',
    resourceTable: 'shs_aftersales_records',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  try {
    fs.writeFileSync(STOP_SIGNAL_FILE, 'STOP');

    if (fs.existsSync(STATUS_FILE)) {
      try {
        const current: AftersalesScraperStatus = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'));
        const updated: AftersalesScraperStatus = {
          ...current,
          isRunning: false,
          stage: 'PAUSED',
          message: `After-sales scraper paused safely (${current.progress.toLocaleString()} records cached). You can resume anytime.`,
          updatedAt: new Date().toISOString(),
        };
        fs.writeFileSync(STATUS_FILE, JSON.stringify(updated, null, 2));
      } catch {
        // ignore
      }
    }

    return {
      success: true,
      message: 'After-sales scraper paused safely. You can resume anytime.',
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Failed to signal pause: ${err.message}`,
    };
  }
}

export async function startAftersalesScraperAction(): Promise<{
  success: boolean;
  message: string;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'startAftersalesScraperAction',
    resourceTable: 'shs_aftersales_records',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, message: auth.error };

  try {
    if (fs.existsSync(STOP_SIGNAL_FILE)) {
      try {
        fs.unlinkSync(STOP_SIGNAL_FILE);
      } catch {
        // ignore
      }
    }

    let alreadyCached = 0;
    if (fs.existsSync(CACHE_FILE)) {
      try {
        const cacheObj = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
        alreadyCached = Object.keys(cacheObj).length;
      } catch {
        alreadyCached = 0;
      }
    }

    const initialStatus: AftersalesScraperStatus = {
      isRunning: true,
      stage: 'AUTHENTICATING',
      progress: alreadyCached,
      total: Math.max(100, alreadyCached),
      percent: alreadyCached > 0 ? 50 : 0,
      message:
        alreadyCached > 0
          ? `Resuming After-Sales scraper from ${alreadyCached.toLocaleString()} cached records...`
          : 'Starting automated Playwright worker for CRM After-Sales replacements...',
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(STATUS_FILE, JSON.stringify(initialStatus, null, 2));

    const child = spawn(
      'python',
      ['-u', WORKER_SCRIPT, '--page-size', '100'],
      {
        cwd: AFTERSALES_DIR,
        detached: true,
        stdio: 'ignore',
      }
    );
    child.unref();

    return {
      success: true,
      message: 'After-sales scraper launched in the background. Follow real-time progress below.',
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Failed to start after-sales scraper: ${err.message}`,
    };
  }
}

export async function syncAftersalesCacheToDatabaseAction(): Promise<{
  success: boolean;
  inserted: number;
  message: string;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'syncAftersalesCacheToDatabaseAction',
    resourceTable: 'shs_aftersales_records',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, inserted: 0, message: auth.error };

  try {
    if (!fs.existsSync(CACHE_FILE)) {
      return { success: false, inserted: 0, message: 'No cached aftersales file found.' };
    }

    const cache: Record<string, any> = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
    const records = Object.values(cache);

    if (records.length === 0) {
      return { success: true, inserted: 0, message: 'No records to synchronize.' };
    }

    const admin = createAdminClient();

    const dedupMap = new Map<string, any>();
    for (const r of records) {
      const orderNo = String(r['After-Sales Order Number'] || '').trim();
      // Skip malformed HTML parse rows (must be a real order number, not a timestamp or SKU label)
      if (!orderNo || orderNo.includes('(') || /^\d{4}-\d{2}-\d{2}/.test(orderNo)) continue;

      const rawDate = String(r['Application Date'] || '').trim();
      const parsedDate =
        rawDate && rawDate !== 'N/A' && !Number.isNaN(Date.parse(rawDate))
          ? new Date(rawDate).toISOString()
          : null;

      dedupMap.set(orderNo.slice(0, 64), {
        aftersales_order_no: orderNo.slice(0, 64),
        sales_order_no: String(r['Sales Order'] || '').trim().slice(0, 64) || null,
        application_date: parsedDate,
        branch: r['Branch'] && r['Branch'] !== 'N/A' ? String(r['Branch']).trim() : null,
        customer_name: r['Customer Name'] && r['Customer Name'] !== 'N/A' ? String(r['Customer Name']).trim() : null,
        dsa_name: r['Sales Representative'] && r['Sales Representative'] !== 'N/A' ? String(r['Sales Representative']).trim() : null,
        business_manager: r['Business Manager'] && r['Business Manager'] !== 'N/A' ? String(r['Business Manager']).trim() : null,
        product_name: r['After-Sales Product'] && r['After-Sales Product'] !== 'N/A' ? String(r['After-Sales Product']).trim() : null,
        device_sku: r['Device SKU'] && r['Device SKU'] !== 'N/A' && r['Device SKU'] !== '--' ? String(r['Device SKU']).trim().slice(0, 128) : null,
        old_serial_number: r['Old Serial Number'] && r['Old Serial Number'] !== 'N/A' && r['Old Serial Number'] !== '--' ? String(r['Old Serial Number']).trim().slice(0, 128) : null,
        new_serial_number: r['New Serial Number'] && r['New Serial Number'] !== 'N/A' && r['New Serial Number'] !== '--' ? String(r['New Serial Number']).trim().slice(0, 128) : null,
        work_order_type: r['Work Order Type'] || 'Replacement Instead of Repair',
        audit_status: r['Audit Status'] ? String(r['Audit Status']).trim() : null,
        replacement_status: r['Replacement Status'] ? String(r['Replacement Status']).trim() : null,
        is_processed_in_inventory: true,
        updated_at: new Date().toISOString(),
      });
    }

    const dbRows = Array.from(dedupMap.values());

    // Batch upsert into public.shs_aftersales_records by aftersales_order_no
    const batchSize = 100;
    let totalUpserted = 0;

    for (let i = 0; i < dbRows.length; i += batchSize) {
      const chunk = dbRows.slice(i, i + batchSize);
      const { error } = await admin
        .from('shs_aftersales_records')
        .upsert(chunk, { onConflict: 'aftersales_order_no' });

      if (error) {
        console.error('Error upserting aftersales chunk, falling back to single-row upsert:', error);
        for (const row of chunk) {
          const { error: rowErr } = await admin
            .from('shs_aftersales_records')
            .upsert(row, { onConflict: 'aftersales_order_no' });
          if (!rowErr) {
            totalUpserted += 1;
          } else {
            console.error(`Failed aftersales row ${row.aftersales_order_no}:`, rowErr);
          }
        }
      } else {
        totalUpserted += chunk.length;
      }
    }

    // Trigger double-entry physical snapshot rebuild with new aftersales deductions
    await syncScrapedCacheToSnapshotsAction();

    return {
      success: true,
      inserted: totalUpserted,
      message: `Successfully synchronized ${totalUpserted} aftersales records to database and recalculated branch physical stock!`,
    };
  } catch (err: any) {
    return {
      success: false,
      inserted: 0,
      message: `Error syncing aftersales cache: ${err.message}`,
    };
  }
}

