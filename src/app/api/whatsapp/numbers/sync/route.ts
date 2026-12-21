import { NextResponse } from 'next/server';
import {
  requirePermission,
  toErrorResponse,
  UnauthorizedError,
  ForbiddenError,
} from '@/lib/auth/account';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { syncWabaNumbers } from '@/lib/whatsapp/waba-number-sync';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null;
function admin() {
  if (!_adminClient) {
    _adminClient = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _adminClient;
}

/**
 * POST /api/whatsapp/numbers/sync
 *
 * Manual backstop for webhook-driven provisioning: re-lists every
 * phone number on each WABA this account already has a line for and
 * inserts any that are missing from whatsapp_config. Same engine the
 * webhook uses — idempotent, so running it repeatedly is safe.
 */
export async function POST() {
  try {
    const { supabase, accountId } = await requirePermission('whatsapp.manage');

    const { data: rows, error } = await supabase
      .from('whatsapp_config')
      .select('waba_id')
      .eq('account_id', accountId)
      .not('waba_id', 'is', null);

    if (error) {
      return NextResponse.json(
        { error: 'Could not load WhatsApp numbers' },
        { status: 500 }
      );
    }

    const wabaIds = [
      ...new Set(
        (rows ?? [])
          .map((row: { waba_id?: string | null }) => row.waba_id)
          .filter((id): id is string => Boolean(id))
      ),
    ];

    if (wabaIds.length === 0) {
      return NextResponse.json({
        success: true,
        results: [],
        message: 'No WABA-connected numbers to sync',
      });
    }

    const results = [];
    for (const wabaId of wabaIds) {
      try {
        const result = await syncWabaNumbers(admin(), wabaId, accountId);
        const detail = result.error || '';
        const error = detail.startsWith('no decryptable') ? 'Reconnect WhatsApp to renew account access.'
          : detail.startsWith('config lookup') ? 'Could not read saved numbers. Retry later.'
          : detail.includes('linked to') ? 'This business is linked to multiple CRM accounts. Contact support.'
          : detail;
        results.push({ waba_id: wabaId, ...result, error: error || undefined });
      } catch {
        results.push({ waba_id: wabaId, status: 'error', error: 'Account sync interrupted. Retry later.', provisioned: [], refreshed: 0 });
      }
    }

    return NextResponse.json({ success: true, voiceEnabled: process.env.SIMSON_LINE_SYNC === 'yes', results });
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error);
    }
    const message = error instanceof Error ? error.message : 'Sync failed';
    console.error('[whatsapp/numbers/sync]', message);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
