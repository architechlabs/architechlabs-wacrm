import { NextResponse } from 'next/server';
import { requirePlatformOwner } from '@/lib/auth/permissions';
import {
  rbacError,
  rbacMutationLimit,
  readRbacBody,
  rpcResult,
} from '@/lib/auth/rbac-api';

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * POST /api/platform/workspace — enter an organization workspace.
 * The audited database session row is what actually grants tenant access;
 * this route is only the guarded entry point. Body: { account_id }.
 */
export async function POST(request: Request) {
  try {
    const { supabase, userId } = await requirePlatformOwner();
    const limited = rbacMutationLimit(request, userId);
    if (limited) return limited;
    const body = await readRbacBody(request);
    const accountId =
      typeof body.account_id === 'string' ? body.account_id : '';
    if (!UUID.test(accountId)) {
      return NextResponse.json({ error: 'Invalid organization' }, { status: 400 });
    }
    const { data, error } = await supabase.rpc('platform_enter_org', {
      p_account: accountId,
    });
    return rpcResult(data, error);
  } catch (error) {
    return rbacError(error);
  }
}

/** DELETE /api/platform/workspace — exit the active workspace. */
export async function DELETE(request: Request) {
  try {
    const { supabase, userId } = await requirePlatformOwner();
    const limited = rbacMutationLimit(request, userId);
    if (limited) return limited;
    const { data, error } = await supabase.rpc('platform_exit_org');
    return rpcResult(data, error);
  } catch (error) {
    return rbacError(error);
  }
}
