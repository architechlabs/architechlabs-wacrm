import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hasSessionLine,
  hasSessionPermission,
  type RbacSession,
} from './permission-model';

const h = vi.hoisted(() => ({
  access: null as unknown,
  error: null as unknown,
  user: { id: 'member' } as { id: string } | null,
  allowedLine: true,
  allowedConversation: true,
}));
const rpc = vi.fn(async (name: string) => ({
  data:
    name === 'can_access_line'
      ? h.allowedLine
      : name === 'can_access_conversation'
        ? h.allowedConversation
        : name === 'is_platform_owner'
          ? false
          : h.access,
  error: h.error,
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
    rpc,
  }),
}));
const { requirePermission, getCurrentAccount, requireRole } =
  await import('./account');
const { requireLine, requireConversation, requirePlatformOwner } =
  await import('./permissions');
const session = (): RbacSession => ({
  isPlatformOwner: false,
  account: {
    id: 'a',
    name: 'A',
    status: 'active',
    owner_user_id: 'admin',
    default_currency: 'USD',
  },
  membership: {
    account_id: 'a',
    user_id: 'member',
    membership_role: 'member',
    status: 'active',
    role_id: 'r',
    effective_permissions: ['inbox.view', 'contacts.edit'],
  },
  lineGrants: ['line-a'],
});
beforeEach(() => {
  h.access = session();
  h.error = null;
  h.user = { id: 'member' };
  h.allowedLine = true;
  h.allowedConversation = true;
  rpc.mockClear();
});

describe('permission guards', () => {
  it('checks the requested action, not a legacy minimum role', async () => {
    await expect(requirePermission('contacts.edit')).resolves.toMatchObject({
      accountId: 'a',
    });
    await expect(requirePermission('inbox.send')).rejects.toMatchObject({
      status: 403,
    });
  });
  it.each(['suspended', 'deactivated', 'platform', 'pending', 'mismatched'])(
    'fails closed for %s contexts',
    async (state) => {
      const access = session();
      if (state === 'suspended') access.account!.status = 'suspended';
      if (state === 'deactivated') access.membership!.status = 'deactivated';
      if (state === 'platform') access.isPlatformOwner = true;
      if (state === 'pending') access.membership = null;
      if (state === 'mismatched') access.membership!.user_id = 'another-user';
      h.access = access;
      await expect(requirePermission('contacts.edit')).rejects.toMatchObject({
        status: 403,
      });
    }
  );
  it('does not fall back to profile roles when the RPC fails', async () => {
    h.error = { code: 'PGRST202' };
    await expect(getCurrentAccount()).rejects.toMatchObject({ status: 403 });
  });
  it('retains the temporary legacy wrapper without treating a Member as Admin', async () => {
    await expect(requireRole('agent')).resolves.toBeDefined();
    await expect(requireRole('admin')).rejects.toMatchObject({ status: 403 });
  });
  it('revalidates line grants at the external-side-effect boundary', async () => {
    const ctx = await getCurrentAccount();
    h.allowedLine = false;
    await expect(requireLine(ctx, 'line-a')).rejects.toMatchObject({
      status: 403,
    });
    expect(rpc).toHaveBeenLastCalledWith('can_access_line', {
      target_account_id: 'a',
      line_id: 'line-a',
    });
  });
  it('accepts a conversation via line access or chat-scoped assignment', async () => {
    const ctx = await getCurrentAccount();
    h.allowedConversation = false;
    await expect(requireConversation(ctx, 'conv-1')).rejects.toMatchObject({
      status: 403,
    });
    h.allowedConversation = true;
    await expect(requireConversation(ctx, 'conv-1')).resolves.toBeUndefined();
    expect(rpc).toHaveBeenLastCalledWith('can_access_conversation', {
      p_account_id: 'a',
      p_conversation_id: 'conv-1',
    });
  });
  it('rejects ordinary members from the platform console', async () => {
    await expect(requirePlatformOwner()).rejects.toMatchObject({ status: 403 });
  });
  it('requires authentication before loading authorization', async () => {
    h.user = null;
    await expect(getCurrentAccount()).rejects.toMatchObject({ status: 401 });
    expect(rpc).not.toHaveBeenCalled();
  });
  it('keeps platform permissions and NULL lines out of Member UI access', () => {
    const access = session();
    expect(hasSessionPermission(access, 'platform.audit')).toBe(false);
    expect(hasSessionLine(access, null)).toBe(false);
    expect(hasSessionLine(access, 'line-a')).toBe(true);
  });
});
