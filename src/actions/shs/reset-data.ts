'use server';

// ============================================================
// PSMI System — SHS Master Reset Action
// ============================================================

import { createAdminClient } from '@/lib/supabase/admin';
import { requireAccess } from '@/lib/auth/require-access';
import { revalidatePath } from 'next/cache';
import fs from 'fs';
import path from 'path';

export async function resetShsDatabaseAction(): Promise<{
  success: boolean;
  message: string;
}> {
  try {
    const auth = await requireAccess({
      roles: ['ADMIN'],
      actionName: 'resetShsDatabaseAction',
      resourceTable: 'shs_transfers',
      logSuccess: true,
    });
    if (!auth.ok) return { success: false, message: auth.error };

    const admin = createAdminClient();

    // 1. Truncate SHS tables in order
    await admin.from('shs_transfer_items').delete().neq('id', -1);
    await admin.from('shs_transfers').delete().neq('allot_no', '___dummy___');
    await admin.from('shs_sales').delete().neq('order_no', '___dummy___');
    await admin.from('shs_staff_roster').delete().neq('id', '00000000-0000-0000-0000-000000000000');

    // 2. Clean temporary JSON snapshots if present
    const dataJson = path.join(process.cwd(), 'src/lib/shs/reconciled_stock_data.json');
    const outboundsJson = path.join(process.cwd(), 'src/lib/shs/post_cutoff_orders.json');
    if (fs.existsSync(dataJson)) fs.unlinkSync(dataJson);
    if (fs.existsSync(outboundsJson)) fs.unlinkSync(outboundsJson);

    revalidatePath('/shs');
    return {
      success: true,
      message: 'All SHS data, ledgers, and temporary tables have been completely wiped. Ready for fresh upload.',
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Failed to reset SHS database: ${err.message}`,
    };
  }
}

