// ============================================================
// /api/account/members/[userId]
//
//   PATCH  — change a member's role.   Admin+.
//   DELETE — remove a member.          Admin+.
//
// Both delegate to SECURITY DEFINER RPCs from migration 018:
//   - set_member_role(p_user_id, p_new_role)
//   - remove_account_member(p_user_id)
//
// The RPCs do the *real* authorisation work — caller must be
// admin+, target must be in caller's account, target can't be the
// owner, can't be self. The TS layer here only forwards the call
// and maps Postgres SQLSTATEs back to HTTP statuses.
// ============================================================

import { NextResponse } from 'next/server';
import type { PostgrestError } from '@supabase/supabase-js';

import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { isAccountRole } from '@/lib/auth/roles';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';

// Map known SQLSTATEs from the RPCs (see migration 018) onto HTTP
// statuses. The `error.code` field is the SQLSTATE; the `message`
// is the human-readable RAISE message we put in the migration.
function rpcErrorToResponse(err: PostgrestError): NextResponse {
  if (err.code === '42501') {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err.code === '22023') {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  console.error('[members route] unexpected RPC error:', err);
  return NextResponse.json(
    { error: 'Failed to update member' },
    { status: 500 }
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const ctx = await requirePermission('members.permissions');

    const limit = checkRateLimit(
      `admin:memberRole:${ctx.userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { userId } = await params;

    const body = (await request.json().catch(() => null)) as {
      role?: unknown;
    } | null;
    const role = body?.role;

    if (!isAccountRole(role)) {
      return NextResponse.json(
        { error: "'role' must be one of owner, admin, agent, viewer" },
        { status: 400 }
      );
    }

    // The RPC blocks promotion to / demotion from owner, but
    // surface the friendlier 400 before crossing the wire too.
    if (role === 'owner') {
      return NextResponse.json(
        {
          error:
            'Use POST /api/account/transfer-ownership to promote a member to owner',
        },
        { status: 400 }
      );
    }

    const assignedRole =
      role === 'admin'
        ? null
        : await ctx.supabase
            .from('organization_roles')
            .select('id')
            .eq('account_id', ctx.accountId)
            .eq(
              'name',
              role === 'agent' ? 'Agent (migrated)' : 'Viewer (migrated)'
            )
            .maybeSingle();
    if (role !== 'admin' && !assignedRole?.data)
      return NextResponse.json(
        { error: 'Choose a custom role in Organization access' },
        { status: 400 }
      );
    const { error } = await ctx.supabase.rpc('rbac_manage', {
      p_account: ctx.accountId,
      p_action: 'role',
      p_target: userId,
      p_payload: {
        membership_role: role === 'admin' ? 'admin' : 'member',
        role_id: assignedRole?.data?.id ?? null,
      },
    });

    if (error) return rpcErrorToResponse(error);

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const ctx = await requirePermission('members.deactivate');

    const limit = checkRateLimit(
      `admin:memberRemove:${ctx.userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { userId } = await params;

    const { error } = await ctx.supabase.rpc('rbac_manage', {
      p_account: ctx.accountId,
      p_action: 'status',
      p_target: userId,
      p_payload: { status: 'deactivated' },
    });

    if (error) return rpcErrorToResponse(error);

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
