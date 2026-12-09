'use server';

// ============================================================
// PSMI System — SHS Upload & Scraper Server Actions
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { fetchCrmOrderDetail } from '@/lib/shs/crm-client';
import * as XLSX from 'xlsx';
import { revalidatePath } from 'next/cache';

const CUTOFF_DATE = new Date('2026-09-29T00:00:00Z');
const MAIN_WAREHOUSE_SENDER = 'Lagos HQ';

// ── 1. Upload & Ingest DSA Roster ────────────────────────────
export async function uploadShsRosterAction(formData: FormData): Promise<{
  success: boolean;
  insertedCount: number;
  error?: string;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'uploadShsRosterAction',
    resourceTable: 'shs_staff_roster',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, insertedCount: 0, error: auth.error };

  try {
    const file = formData.get('file') as File;
    if (!file) return { success: false, insertedCount: 0, error: 'No file provided' };

    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const sheetName = wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<any>(ws);

    if (!rows || rows.length === 0) {
      return { success: false, insertedCount: 0, error: 'Uploaded sheet is empty' };
    }

    const rosterRows = rows
      .map((r) => {
        const branch = String(r['Branch'] || r['branch'] || '').trim();
        const staff_name = String(r['DSA Name'] || r['Staff Name'] || r['Name'] || '').trim();
        const rawRole = String(r['Role'] || r['role'] || 'DSA').trim().toUpperCase();
        const telephone = r['telephone'] || r['Phone'] ? String(r['telephone'] || r['Phone']).trim() : null;

        let role: 'SCR' | 'TSE' | 'DSA' | 'SCR;DSA' | 'MANAGER' = 'DSA';
        if (rawRole.includes('SCR') && rawRole.includes('DSA')) role = 'SCR;DSA';
        else if (rawRole.includes('SCR')) role = 'SCR';
        else if (rawRole.includes('TSE')) role = 'TSE';
        else if (rawRole.includes('MANAGER')) role = 'MANAGER';

        return {
          branch,
          staff_name,
          role,
          telephone,
          is_active: true,
          updated_at: new Date().toISOString(),
        };
      })
      .filter((r) => Boolean(r.branch && r.staff_name));

    if (rosterRows.length === 0) {
      return { success: false, insertedCount: 0, error: 'No valid staff rows found. Ensure columns include "Branch" and "DSA Name"' };
    }

    // Deduplicate roster in memory by (staff_name + branch)
    const uniqueMap = new Map<string, typeof rosterRows[0]>();
    for (const r of rosterRows) {
      const normKey = `${r.staff_name.toLowerCase().trim()}:::${r.branch.toLowerCase().trim()}`;
      uniqueMap.set(normKey, {
        ...r,
        staff_name: r.staff_name.trim(),
        branch: r.branch.trim(),
      });
    }
    const deduplicatedRows = Array.from(uniqueMap.values());

    const admin = createAdminClient();

    // Query existing staff records to map (LOWER(TRIM(staff_name)), LOWER(TRIM(branch))) to existing DB primary key
    const existingStaffMap = new Map<string, { id: string; staff_name: string; branch: string }>();
    let fetchFrom = 0;
    const fetchStep = 1000;
    while (true) {
      const { data: existing, error: fetchErr } = await admin
        .from('shs_staff_roster')
        .select('id, staff_name, branch')
        .range(fetchFrom, fetchFrom + fetchStep - 1);

      if (fetchErr) {
        console.error('Error fetching existing staff roster:', fetchErr);
        break;
      }
      if (!existing || existing.length === 0) break;

      for (const row of existing) {
        const k = `${row.staff_name.toLowerCase().trim()}:::${(row.branch || '').toLowerCase().trim()}`;
        existingStaffMap.set(k, { id: row.id, staff_name: row.staff_name, branch: row.branch });
      }

      if (existing.length < fetchStep) break;
      fetchFrom += fetchStep;
    }

    // Split rows into existing (to update by ID) and brand new (to insert)
    const rowsToUpdate: (typeof deduplicatedRows[0] & { id: string })[] = [];
    const rowsToInsert: typeof deduplicatedRows[0][] = [];

    for (const r of deduplicatedRows) {
      const normKey = `${r.staff_name.toLowerCase().trim()}:::${r.branch.toLowerCase().trim()}`;
      const match = existingStaffMap.get(normKey);
      if (match) {
        rowsToUpdate.push({
          ...r,
          id: match.id,
          staff_name: match.staff_name, // keep original casing in DB
          branch: match.branch,
        });
      } else {
        rowsToInsert.push(r);
      }
    }

    const CHUNK_SIZE = 250;
    let totalUpserted = 0;

    // 1. Update existing staff records by primary key id
    for (let i = 0; i < rowsToUpdate.length; i += CHUNK_SIZE) {
      const chunk = rowsToUpdate.slice(i, i + CHUNK_SIZE);
      const { error } = await admin
        .from('shs_staff_roster')
        .upsert(chunk, { onConflict: 'id' });

      if (error) {
        console.error('Roster update error chunk:', error);
        return { success: false, insertedCount: 0, error: `Database error updating existing staff: ${error.message}` };
      }
      totalUpserted += chunk.length;
    }

    // 2. Insert brand new staff records (letting DB generate gen_random_uuid() for id)
    for (let i = 0; i < rowsToInsert.length; i += CHUNK_SIZE) {
      const chunk = rowsToInsert.slice(i, i + CHUNK_SIZE);
      const { error } = await admin
        .from('shs_staff_roster')
        .insert(chunk);

      if (error) {
        console.error('Roster insert error chunk:', error);
        return { success: false, insertedCount: 0, error: `Database error inserting new staff: ${error.message}` };
      }
      totalUpserted += chunk.length;
    }

    revalidatePath('/shs');
    return { success: true, insertedCount: totalUpserted };
  } catch (err: any) {
    return { success: false, insertedCount: 0, error: err.message || 'Failed to parse roster file' };
  }
}

// ── 2. Upload & Ingest Sales Ledger ──────────────────────────
export async function uploadShsSalesAction(formData: FormData): Promise<{
  success: boolean;
  insertedCount: number;
  error?: string;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'uploadShsSalesAction',
    resourceTable: 'shs_sales',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, insertedCount: 0, error: auth.error };

  try {
    const file = formData.get('file') as File;
    if (!file) return { success: false, insertedCount: 0, error: 'No file provided' };

    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<any>(ws);

    if (!rows || rows.length === 0) {
      return { success: false, insertedCount: 0, error: 'Uploaded sales sheet is empty' };
    }

    const salesRows = rows
      .map((r) => {
        const order_no = String(r['OrderNo'] || r['Order No'] || '').trim();
        const branch = String(r['Branch'] || '').trim();
        const dsa_name = String(r['CommissionName'] || r['DSA Name'] || r['SoldBy'] || '').trim();
        const sn = r['SN'] ? String(r['SN']).trim() : null;
        const customer_name = r['CustomerName'] ? String(r['CustomerName']).trim() : null;
        const order_date_raw = r['OrderDate'] || r['Order Date'];
        let order_date = new Date().toISOString();
        if (typeof order_date_raw === 'number') {
          order_date = new Date((order_date_raw - 25569) * 86400 * 1000).toISOString();
        } else if (order_date_raw) {
          const d = new Date(order_date_raw);
          order_date = isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
        }

        return {
          order_no,
          order_date,
          customer_name,
          dsa_name: dsa_name || 'Direct / Branch Sale',
          branch,
          sn,
          product_name: r['ProductName'] ? String(r['ProductName']).trim() : null,
          product_detail: r['ProductDetail'] ? String(r['ProductDetail']).trim() : null,
          order_status: r['OrderStatus'] ? String(r['OrderStatus']).trim() : null,
          amount_paid: Number(r['AmountPaid']) || 0,
          total_price: Number(r['Total Price'] || r['TotalPrice']) || 0,
          commission_name: r['CommissionName'] ? String(r['CommissionName']).trim() : null,
        };
      })
      .filter((s) => Boolean(s.order_no));

    // Deduplicate sales rows by order_no in memory before sending to database
    const salesMap = new Map<string, typeof salesRows[0]>();
    for (const s of salesRows) {
      salesMap.set(s.order_no.toLowerCase().trim(), s);
    }
    const deduplicatedSales = Array.from(salesMap.values());

    const admin = createAdminClient();
    const CHUNK_SIZE = 250;
    let totalUpserted = 0;

    for (let i = 0; i < deduplicatedSales.length; i += CHUNK_SIZE) {
      const chunk = deduplicatedSales.slice(i, i + CHUNK_SIZE);
      const { error } = await admin
        .from('shs_sales')
        .upsert(chunk, { onConflict: 'order_no', ignoreDuplicates: true });

      if (error) {
        console.error('Sales upsert error chunk:', error);
      } else {
        totalUpserted += chunk.length;
      }
    }

    revalidatePath('/shs');
    return { success: true, insertedCount: totalUpserted };
  } catch (err: any) {
    return { success: false, insertedCount: 0, error: err.message || 'Failed to parse sales ledger' };
  }
}

// ── 3. Upload Transfer Ledger & Trigger Delta Scraper ────────
export async function uploadShsTransfersAction(formData: FormData): Promise<{
  success: boolean;
  totalParsed: number;
  newScraped: number;
  error?: string;
}> {
  const auth = await requireAccess({
    roles: ['ADMIN'],
    actionName: 'uploadShsTransfersAction',
    resourceTable: 'shs_transfers',
    logSuccess: true,
  });
  if (!auth.ok) return { success: false, totalParsed: 0, newScraped: 0, error: auth.error };

  try {
    const file = formData.get('file') as File;
    const token = (formData.get('token') as string || process.env.BLUETTI_CRM_TOKEN || '').trim();

    if (!file) return { success: false, totalParsed: 0, newScraped: 0, error: 'No file provided' };

    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<any>(ws);

    if (!rows || rows.length === 0) {
      return { success: false, totalParsed: 0, newScraped: 0, error: 'Uploaded transfer sheet is empty' };
    }

    const admin = createAdminClient();

    // Fetch existing staff to map branches
    const { data: staffList } = await admin
      .from('shs_staff_roster')
      .select('staff_name, branch, role');

    const staffMap = new Map<string, { branch: string; role: string }>();
    (staffList || []).forEach((s) => {
      staffMap.set(s.staff_name.toLowerCase().trim(), { branch: s.branch, role: s.role });
    });

    // Check which AllotNos already exist in Supabase
    const { data: existingAllots } = await admin
      .from('shs_transfers')
      .select('allot_no');
    const existingSet = new Set((existingAllots || []).map((e) => e.allot_no));

    const transferOrders: any[] = [];
    const missingAllotNos: string[] = [];

    for (const r of rows) {
      const allot_no = String(r['AllotNo'] || r['Allot No'] || '').trim();
      if (!allot_no) continue;

      const sender = String(r['SendOut'] || r['Sender'] || '').trim();
      const receiver = String(r['Receive'] || r['Receiver'] || '').trim();
      const allot_time_raw = r['AllotTime'] || r['Allot Time'];
      let allot_time = new Date().toISOString();
      if (allot_no && /^RK(\d{4})(\d{2})(\d{2})/i.test(allot_no)) {
        const m = allot_no.match(/^RK(\d{4})(\d{2})(\d{2})/i);
        if (m) allot_time = `${m[1]}-${m[2]}-${m[3]}T12:00:00.000Z`;
      } else if (typeof allot_time_raw === 'number') {
        allot_time = new Date((allot_time_raw - 25569) * 86400 * 1000).toISOString();
      } else if (allot_time_raw) {
        const d = new Date(allot_time_raw);
        allot_time = isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
      }

      const fromStaff = staffMap.get(sender.toLowerCase());
      const toStaff = staffMap.get(receiver.toLowerCase());

      const from_branch = sender.toLowerCase().includes('lagos') ? MAIN_WAREHOUSE_SENDER : (fromStaff?.branch || null);
      const to_branch = toStaff?.branch || null;

      const is_from_hq = sender.toLowerCase().includes('lagos') || sender === MAIN_WAREHOUSE_SENDER;
      const is_cross_branch = Boolean(from_branch && to_branch && from_branch !== to_branch);

      const allotDate = new Date(allot_time);
      let psmi_sync_status = 'PENDING';
      if (allotDate < CUTOFF_DATE) {
        psmi_sync_status = 'SKIPPED_HISTORICAL';
      }

      transferOrders.push({
        allot_no,
        allot_time,
        allot_status: r['AllotStatus'] || 'Completed',
        sender,
        receiver,
        from_branch,
        to_branch,
        is_from_hq,
        is_cross_branch,
        psmi_sync_status,
      });

      if (!existingSet.has(allot_no)) {
        missingAllotNos.push(allot_no);
      }
    }

    // Upsert the transfer headers
    const CHUNK_SIZE = 250;
    for (let i = 0; i < transferOrders.length; i += CHUNK_SIZE) {
      const chunk = transferOrders.slice(i, i + CHUNK_SIZE);
      await admin.from('shs_transfers').upsert(chunk, { onConflict: 'allot_no', ignoreDuplicates: true });
    }

    let newlyScraped = 0;

    // Delta Scrape missing orders if token is provided
    if (token && missingAllotNos.length > 0) {
      // Scrape in batches of 8
      const BATCH_SIZE = 8;
      for (let i = 0; i < missingAllotNos.length; i += BATCH_SIZE) {
        const batch = missingAllotNos.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(
          batch.map((allotNo) => fetchCrmOrderDetail(allotNo, token))
        );

        const itemsToInsert: any[] = [];
        const scrapedAllots: string[] = [];
        for (const detail of results) {
          if (!detail) continue;
          newlyScraped++;
          scrapedAllots.push(detail.allotNo);

          const seenSns = new Set<string>();
          for (const eq of detail.serializedItems) {
            const snClean = String(eq.sn || '').trim();
            const snKey = snClean.toUpperCase();
            if (!snClean || seenSns.has(snKey)) continue;
            seenSns.add(snKey);
            itemsToInsert.push({
              allot_no: detail.allotNo,
              is_serialized: true,
              serial_number: snClean,
              paygo_no: eq.paygoNo,
              sku: eq.sku,
              quantity: eq.quantity || 1,
              status: eq.status,
            });
          }

          const partsBySku = new Map<string, number>();
          for (const pt of detail.partsItems) {
            const skuClean = String(pt.sku || '').trim().toUpperCase();
            const qty = Number(pt.quantity || 0);
            if (!skuClean || qty <= 0) continue;
            partsBySku.set(skuClean, (partsBySku.get(skuClean) || 0) + qty);
          }
          for (const [skuClean, qty] of partsBySku.entries()) {
            itemsToInsert.push({
              allot_no: detail.allotNo,
              is_serialized: false,
              serial_number: null,
              paygo_no: null,
              sku: skuClean,
              quantity: qty,
              status: 'Received',
            });
          }
        }

        if (scrapedAllots.length > 0 && itemsToInsert.length > 0) {
          await admin.from('shs_transfer_items').delete().in('allot_no', scrapedAllots);
          await admin.from('shs_transfer_items').insert(itemsToInsert);
        }
      }
    }

    revalidatePath('/shs');
    return {
      success: true,
      totalParsed: transferOrders.length,
      newScraped: newlyScraped,
    };
  } catch (err: any) {
    return { success: false, totalParsed: 0, newScraped: 0, error: err.message || 'Failed to process transfers' };
  }
}

