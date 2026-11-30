import { createClient } from '@/lib/supabase/server';
import {
  ForbiddenError,
  getCurrentAccount,
  UnauthorizedError,
  type AccountContext,
} from './account';
import { hasSessionPermission, type RbacSession } from './permission-model';
import type { PermissionKey } from './permission-registry';

export { canDelegatePermission } from './permission-model';
export type { PermissionKey } from './permission-registry';

export async function requirePermission(
  key: PermissionKey
): Promise<AccountContext> {
  const ctx = await getCurrentAccount();
  if (!hasSessionPermission(ctx.access, key))
    throw new ForbiddenError(`Missing permission: ${key}`);
  return ctx;
}

export async function requireLine(
  ctx: AccountContext,
  lineId: string | null
): Promise<void> {
  const { data, error } = await ctx.supabase.rpc('can_access_line', {
    target_account_id: ctx.accountId,
    line_id: lineId,
  });
  if (error || data !== true)
    throw new ForbiddenError('No access to this WhatsApp line');
}

export async function requireConversation(
  ctx: AccountContext,
  conversationId: string
): Promise<void> {
  const { data, error } = await ctx.supabase
    .from('conversations')
    .select('whatsapp_config_id')
    .eq('id', conversationId)
    .eq('account_id', ctx.accountId)
    .maybeSingle();
  if (error || !data)
    throw new ForbiddenError('Conversation is not accessible');
  await requireLine(ctx, data.whatsapp_config_id ?? null);
}

export async function requirePlatformOwner() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) throw new UnauthorizedError();
  const { data, error } = await supabase.rpc('is_platform_owner');
  if (error || data !== true)
    throw new ForbiddenError('Platform Owner required');
  return { supabase, userId: user.id };
}

export async function loadSessionAccess(): Promise<RbacSession> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) throw new UnauthorizedError();
  const { data, error } = await supabase.rpc('get_rbac_context');
  if (error || !data) throw new ForbiddenError('Could not load access');
  return data as RbacSession;
}
