import { NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { requirePlatformOwner } from '@/lib/auth/permissions';
import { rbacError } from '@/lib/auth/rbac-api';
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
 * POST /api/platform/waba-onboarding/provision
 *
 * Platform-owner trigger for partner-onboarded WABAs: runs the same
 * syncWabaNumbers engine the webhook uses, immediately, instead of
 * waiting for the next Meta event. Covers the gap where a WABA was
 * accepted (or a number added) before its onboarding request was
 * assigned to an organization.
 *
 * Body: { "request_id": "<uuid>" } — the waba_onboarding_requests row.
 */
export async function POST(request: Request) {
  try {
    const { userId } = await requirePlatformOwner();
    const body = await request.json().catch(() => null);
    const requestId =
      typeof body?.request_id === 'string' ? body.request_id.trim() : '';
    if (!requestId) {
      return NextResponse.json(
        { error: 'request_id is required' },
        { status: 400 }
      );
    }

    const db = admin();
    const { data: row, error } = await db
      .from('waba_onboarding_requests')
      .select('id, account_id, status, waba_id')
      .eq('id', requestId)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: 'Could not load the onboarding request' },
        { status: 500 }
      );
    }
    if (!row) {
      return NextResponse.json(
        { error: 'Onboarding request not found' },
        { status: 404 }
      );
    }
    if (!row.account_id) {
      return NextResponse.json(
        { error: 'Assign this WABA to an organization first' },
        { status: 400 }
      );
    }
    if (!row.waba_id) {
      return NextResponse.json(
        {
          error:
            'Meta has not reported this WABA yet — the client must accept the request in Meta Business Suite first',
        },
        { status: 400 }
      );
    }
    if (row.status === 'cancelled' || row.status === 'failed') {
      return NextResponse.json(
        { error: `This request is ${row.status}` },
        { status: 400 }
      );
    }

    const result = await syncWabaNumbers(db, row.waba_id);
    const now = new Date().toISOString();

    let nextStatus: string | null = null;
    if (result.status === 'synced') {
      nextStatus =
        result.provisioned.length > 0
          ? 'provisioned'
          : // Never downgrade an already-provisioned request just because
            // a re-sync found nothing new to insert.
            row.status === 'provisioned'
            ? null
            : 'awaiting_number';
    }
    if (nextStatus) {
      await db
        .from('waba_onboarding_requests')
        .update({
          status: nextStatus,
          resolved_at: nextStatus === 'provisioned' ? now : null,
          updated_at: now,
        })
        .eq('id', row.id);
    }

    // Audit the owner-triggered provisioning — service-role writes
    // bypass the workspace write trigger, so record the evidence here.
    await db.from('audit_log').insert({
      account_id: row.account_id,
      actor_id: userId,
      actor_kind: 'platform_owner',
      action: 'platform.waba_provision',
      resource: 'waba_onboarding_requests',
      details: {
        request_id: row.id,
        waba_id: row.waba_id,
        sync_status: result.status,
        provisioned: result.provisioned.map((p) => p.phone_number_id),
      },
    });

    return NextResponse.json({ success: true, result });
  } catch (error) {
    return rbacError(error);
  }
}
