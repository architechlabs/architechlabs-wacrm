import { NextResponse } from 'next/server';
import { requirePlatformOwner } from '@/lib/auth/permissions';
import {
  pagination,
  rbacError,
  rbacMutationLimit,
  readRbacBody,
  rpcResult,
} from '@/lib/auth/rbac-api';

export async function GET(request: Request) {
  try {
    const { supabase } = await requirePlatformOwner();
    const url = new URL(request.url);
    const page = pagination(url);
    if (!page)
      return NextResponse.json(
        { error: 'Invalid pagination' },
        { status: 400 }
      );
    const { data, error } = await supabase.rpc('platform_read', {
      p_resource: url.searchParams.get('resource') ?? 'organizations',
      p_account: url.searchParams.get('account_id') || null,
      ...page,
    });
    return rpcResult(data, error);
  } catch (error) {
    return rbacError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, userId } = await requirePlatformOwner();
    const limited = rbacMutationLimit(request, userId);
    if (limited) return limited;
    const body = await readRbacBody(request);
    if (body.action === 'transfer_owner') {
      const { data, error } = await supabase.rpc('transfer_platform_owner', {
        p_user_id: body.target,
      });
      return rpcResult(data, error);
    }
    const { data, error } = await supabase.rpc('platform_manage', {
      p_action: body.action,
      p_account: body.account_id ?? null,
      p_target: body.target ?? null,
      p_payload: body.payload ?? {},
    });
    return rpcResult(data, error);
  } catch (error) {
    return rbacError(error);
  }
}
