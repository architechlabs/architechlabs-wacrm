import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/account';
import {
  rbacMutationLimit,
  readRbacBody,
  rbacError,
  rpcResult,
} from '@/lib/auth/rbac-api';
import type { TeamMember } from '@/lib/phone/types';
import { SimsonApiError } from '@/lib/simson/client';
import { accountTrunkLine, savePhoneLines } from '@/lib/simson/trunks';

/**
 * Who on the team can use one of the account's numbers. This is the
 * ordinary line grant: reading uses rbac_org_read and writing uses
 * rbac_manage, so the database applies its usual permission rules.
 */

type Context = { params: Promise<{ lineId: string }> };
type Account = Awaited<ReturnType<typeof requireRole>>;

interface Member {
  account_id: string;
  user_id: string;
  full_name: string | null;
  email: string | null;
  membership_role: TeamMember['role'];
  status: string;
  effective_permissions: string[] | null;
  line_ids: string[] | null;
}

async function activeMembers({ supabase, accountId }: Account) {
  const { data, error } = await supabase.rpc('rbac_org_read', {
    p_resource: 'members',
    p_limit: 200,
    p_offset: 0,
  });
  if (error) return { error };
  return {
    members: ((data ?? []) as Member[]).filter(
      (member) => member.account_id === accountId && member.status === 'active'
    ),
  };
}

function failure(error: unknown) {
  if (error instanceof SimsonApiError)
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.status }
    );
  return rbacError(error);
}

export async function GET(_request: Request, context: Context) {
  try {
    const ctx = await requireRole('admin');
    const { lineId } = await context.params;
    await accountTrunkLine(ctx.accountId, lineId);
    const { members, error } = await activeMembers(ctx);
    if (error) return rpcResult(null, error);

    const team: TeamMember[] = members.map((member) => {
      const always = member.membership_role !== 'member';
      const allows = (key: string) =>
        always || Boolean(member.effective_permissions?.includes(key));
      return {
        userId: member.user_id,
        name: member.full_name || member.email || 'Team member',
        role: member.membership_role,
        hasNumber: always || Boolean(member.line_ids?.includes(lineId)),
        canCall: allows('calls.make'),
        canReceive: allows('calls.receive'),
        editable: !always && member.user_id !== ctx.userId,
      };
    });
    return NextResponse.json(
      { members: team },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    return failure(error);
  }
}

/** Body: { user_id, allowed }. */
export async function PUT(request: Request, context: Context) {
  try {
    const ctx = await requireRole('admin');
    const limited = rbacMutationLimit(request, ctx.userId);
    if (limited) return limited;
    const { lineId } = await context.params;
    const { user_id: target, allowed } = await readRbacBody(request);
    if (typeof target !== 'string' || typeof allowed !== 'boolean')
      return NextResponse.json(
        { error: 'user_id and allowed are required' },
        { status: 400 }
      );

    const line = await accountTrunkLine(ctx.accountId, lineId);
    const { members, error } = await activeMembers(ctx);
    if (error) return rpcResult(null, error);
    const member = members.find((item) => item.user_id === target);
    if (!member)
      return NextResponse.json(
        { error: 'Team member not found' },
        { status: 404 }
      );
    if (member.membership_role !== 'member')
      return NextResponse.json(
        { error: 'Owners and admins can always use every number.' },
        { status: 400 }
      );

    const current = member.line_ids ?? [];
    if (current.includes(lineId) === allowed)
      return NextResponse.json({ allowed });
    // The grant needs the number mirrored in the database first.
    await savePhoneLines(ctx.accountId, [line]);
    const result = await ctx.supabase.rpc('rbac_manage', {
      p_account: ctx.accountId,
      p_action: 'lines',
      p_target: target,
      p_payload: {
        line_ids: allowed
          ? [...current, lineId]
          : current.filter((id) => id !== lineId),
        // Refused if someone else changed this member meanwhile.
        expected_line_ids: current,
      },
    });
    if (result.error) return rpcResult(null, result.error);
    return NextResponse.json({ allowed });
  } catch (error) {
    return failure(error);
  }
}
