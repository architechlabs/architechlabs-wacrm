import { NextResponse } from 'next/server';
import { getCurrentAccount } from '@/lib/auth/account';
import {
  rbacError,
  pagination,
  readRbacBody,
  rbacMutationLimit,
  rpcResult,
} from '@/lib/auth/rbac-api';
import { generateInviteToken, inviteExpiresAt } from '@/lib/auth/invitations';
import { sendInviteEmail } from '@/lib/email/gmail';

export async function GET(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const url = new URL(request.url);
    const page = pagination(url);
    if (!page)
      return NextResponse.json(
        { error: 'Invalid pagination' },
        { status: 400 }
      );
    const resource = url.searchParams.get('resource') ?? 'members';
    if (resource === 'registry') {
      const { data, error } = await ctx.supabase
        .from('permissions')
        .select('*')
        .eq('platform_only', false)
        .order('key');
      return rpcResult(data, error);
    }
    const { data, error } = await ctx.supabase.rpc('rbac_org_read', {
      p_resource: resource,
      ...page,
    });
    return rpcResult(data, error);
  } catch (error) {
    return rbacError(error);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount();
    const limited = rbacMutationLimit(request, ctx.userId);
    if (limited) return limited;
    const body = await readRbacBody(request);
    const payload =
      body.payload &&
      typeof body.payload === 'object' &&
      !Array.isArray(body.payload)
        ? { ...(body.payload as Record<string, unknown>) }
        : {};
    let token: string | undefined;
    if (body.action === 'invite') {
      const generated = generateInviteToken();
      token = generated.token;
      payload.token_hash = generated.hash;
      payload.expires_at = inviteExpiresAt(7).toISOString();
    }
    const { data, error } = await ctx.supabase.rpc('rbac_manage', {
      p_account: ctx.accountId,
      p_action: body.action,
      p_target: body.target ?? null,
      p_payload: payload,
    });
    if (error || !token) return rpcResult(data, error);
    const base =
      process.env.NEXT_PUBLIC_SITE_URL || new URL(request.url).origin;
    const url = new URL(`/join/${token}`, base).toString();
    const emailResult =
      typeof payload.email === 'string' && payload.email.trim()
        ? await sendInviteEmail({ to: payload.email.trim(), inviteUrl: url })
        : { sent: false };
    return NextResponse.json(
      {
        data,
        url,
        emailSent: emailResult.sent,
        ...(emailResult.error ? { emailError: emailResult.error } : {}),
      },
      {
        status: 201,
        headers: {
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      }
    );
  } catch (error) {
    return rbacError(error);
  }
}
