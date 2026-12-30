import { createClient } from '@/lib/supabase/server';
import {
  ForbiddenError,
  getCurrentAccount,
  resolveUserId,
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
    throw new ForbiddenError('No access to this line');
}

export async function requireConversation(
  ctx: AccountContext,
  conversationId: string
): Promise<void> {
  // Line access OR the conversation's assigned agent (chat-scoped access,
  // migration 110). Kept as one RPC so the rule lives in the database.
  const { data, error } = await ctx.supabase.rpc('can_access_conversation', {
    p_account_id: ctx.accountId,
    p_conversation_id: conversationId,
  });
  if (error || data !== true)
    throw new ForbiddenError('Conversation is not accessible');
}

export async function requirePlatformOwner() {
  const supabase = await createClient();
  const userId = await resolveUserId(supabase);
  const { data, error } = await supabase.rpc('is_platform_owner');
  if (error || data !== true)
    throw new ForbiddenError('Platform Owner required');
  return { supabase, userId };
}

export async function loadSessionAccess(): Promise<RbacSession> {
  const supabase = await createClient();
  await resolveUserId(supabase);
  const { data, error } = await supabase.rpc('get_rbac_context');
  if (error || !data) throw new ForbiddenError('Could not load access');
  return data as RbacSession;
}
