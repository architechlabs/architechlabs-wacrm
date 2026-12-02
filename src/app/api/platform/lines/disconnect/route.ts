import { NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { requirePlatformOwner } from '@/lib/auth/permissions';
import {
  rbacError,
  rbacMutationLimit,
  readRbacBody,
} from '@/lib/auth/rbac-api';
import { disconnectWhatsAppNumber } from '@/lib/whatsapp/numbers';

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function admin() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

/**
 * POST /api/platform/lines/disconnect — centralized line revocation.
 * The Platform Owner can disconnect any organization's WhatsApp line without
 * entering its workspace (e.g. abuse response). Reuses the member-facing
 * disconnect semantics: unused lines are deleted, in-use lines are marked
 * disconnected and the default is reassigned. Body: { account_id, config_id }.
 */
export async function POST(request: Request) {
  try {
    const { supabase, userId } = await requirePlatformOwner();
    const limited = rbacMutationLimit(request, userId);
    if (limited) return limited;
    const body = await readRbacBody(request);
    const accountId =
      typeof body.account_id === 'string' ? body.account_id : '';
    const configId =
      typeof body.config_id === 'string' ? body.config_id : '';
    if (!UUID.test(accountId) || !UUID.test(configId)) {
      return NextResponse.json(
        { error: 'account_id and config_id must be UUIDs' },
        { status: 400 }
      );
    }

    const result = await disconnectWhatsAppNumber(admin(), accountId, configId);
    if (!result) {
      return NextResponse.json(
        { error: 'WhatsApp line not found in this organization' },
        { status: 404 }
      );
    }

    // The disconnect ran as service_role, so neither the workspace write
    // trigger nor a member audit row captures it — append the evidence
    // through the dedicated audited channel.
    const { error: auditError } = await supabase.rpc(
      'platform_log_line_disconnect',
      {
        p_account: accountId,
        p_config_id: configId,
        p_result: result,
      }
    );
    if (auditError) {
      // The disconnect already happened; a failed audit write must not mask
      // it, but it is serious enough to log loudly.
      console.error(
        '[platform/lines/disconnect] audit write failed:',
        auditError.message
      );
    }

    return NextResponse.json({ data: result });
  } catch (error) {
    return rbacError(error);
  }
}
