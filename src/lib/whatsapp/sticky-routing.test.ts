import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  bindStickyRoute,
  isEligibleConversationUser,
  isEligibleLineUser,
  resolveAndApplyInboundStickyRoute,
} from './sticky-routing';

interface MockState {
  members: Record<string, { role: string }>;
  grants: Set<string>;
  /** conversation id -> assigned_agent_id (for chat-scoped eligibility). */
  assignments: Record<string, string>;
  messages: Record<
    string,
    {
      id: string;
      conversation_id: string;
      sender_type: string;
      sent_by_user_id?: string | null;
      broadcast_id?: string | null;
      created_at?: string;
    }
  >;
  broadcasts: Record<string, { user_id: string | null }>;
  stickyRoute: { user_id: string; expires_at: string | null } | null;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  conversationUpdates: Array<Record<string, unknown>>;
}

function createMockAdmin(partial: Partial<MockState> = {}): {
  admin: SupabaseClient;
  state: MockState;
} {
  const state: MockState = {
    members: partial.members ?? {},
    grants: partial.grants ?? new Set(),
    assignments: partial.assignments ?? {},
    messages: partial.messages ?? {},
    broadcasts: partial.broadcasts ?? {},
    stickyRoute: partial.stickyRoute ?? null,
    rpcCalls: [],
    conversationUpdates: [],
  };

  const hasLineAccess = (uid: string, line: string) => {
    const member = state.members[uid];
    return (
      !!member &&
      (member.role === 'owner' ||
        member.role === 'admin' ||
        state.grants.has(`${uid}:${line}`))
    );
  };

  const admin = {
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      if (fn === 'can_user_access_line') {
        // Mirror the SQL function: active member who is owner/admin
        // or holds an explicit line grant.
        const uid = String(args.p_user_id ?? '');
        const line = String(args.p_line_id ?? '');
        return { data: hasLineAccess(uid, line), error: null };
      }
      if (fn === 'can_user_access_conversation') {
        // Mirror migration 110: line access OR the conversation's
        // assigned agent (chat-scoped access for members without a grant).
        const uid = String(args.p_user_id ?? '');
        const conversation = String(args.p_conversation_id ?? '');
        const assigned = state.assignments[conversation] === uid;
        return {
          data: hasLineAccess(uid, 'line-1') || assigned,
          error: null,
        };
      }
      return { data: null, error: null };
    }),
    from: vi.fn((table: string) => {
      const filters: Record<string, unknown> = {};
      const builder = {
        select: vi.fn(() => builder),
        eq: vi.fn((col: string, val: unknown) => {
          filters[col] = val;
          return builder;
        }),
        order: vi.fn(() => builder),
        limit: vi.fn(() => builder),
        update: vi.fn((payload: Record<string, unknown>) => {
          if (table === 'conversations') {
            state.conversationUpdates.push(payload);
          }
          return builder;
        }),
        maybeSingle: vi.fn(async () => {
          if (table === 'account_members') {
            const uid = String(filters.user_id ?? '');
            return { data: state.members[uid] ?? null, error: null };
          }
          if (table === 'member_line_grants') {
            const key = `${filters.user_id}:${filters.whatsapp_config_id}`;
            return {
              data: state.grants.has(key)
                ? { whatsapp_config_id: filters.whatsapp_config_id }
                : null,
              error: null,
            };
          }
          if (table === 'messages') {
            if (filters.id) {
              const msg = state.messages[String(filters.id)];
              return { data: msg ?? null, error: null };
            }
            const agentMsgs = Object.values(state.messages).filter(
              (m) =>
                m.conversation_id === filters.conversation_id &&
                m.sender_type === 'agent'
            );
            return { data: agentMsgs[0] ?? null, error: null };
          }
          if (table === 'broadcasts') {
            const b = state.broadcasts[String(filters.id ?? '')];
            return { data: b ?? null, error: null };
          }
          if (table === 'conversation_sticky_routes') {
            return { data: state.stickyRoute, error: null };
          }
          return { data: null, error: null };
        }),
      };
      return builder;
    }),
  } as unknown as SupabaseClient;

  return { admin, state };
}

describe('sticky-routing', () => {
  const baseParams = {
    accountId: 'acc-1',
    whatsappConfigId: 'line-1',
    contactId: 'contact-1',
    conversationId: 'conv-1',
  };

  it('allows owner/admin without explicit line grant and checks grants for regular users', async () => {
    const { admin } = createMockAdmin({
      members: {
        'user-admin': { role: 'admin' },
        'user-a': { role: 'member' },
        'user-b': { role: 'member' },
      },
      grants: new Set(['user-a:line-1']),
    });

    expect(await isEligibleLineUser(admin, 'acc-1', 'line-1', 'user-admin')).toBe(true);
    expect(await isEligibleLineUser(admin, 'acc-1', 'line-1', 'user-a')).toBe(true);
    expect(await isEligibleLineUser(admin, 'acc-1', 'line-1', 'user-b')).toBe(false);
    expect(await isEligibleLineUser(admin, 'acc-1', 'line-1', 'user-removed')).toBe(false);
  });

  it('treats a chat-scoped assignee without a line grant as eligible for that conversation', async () => {
    const { admin } = createMockAdmin({
      members: {
        'user-a': { role: 'member' },
        'user-b': { role: 'member' },
      },
      grants: new Set(['user-b:line-1']),
      assignments: { 'conv-1': 'user-a' },
    });

    // user-a: no line grant, but assigned to conv-1.
    expect(
      await isEligibleConversationUser(admin, 'acc-1', 'conv-1', 'user-a')
    ).toBe(true);
    // user-b: line grant only, not assigned.
    expect(
      await isEligibleConversationUser(admin, 'acc-1', 'conv-1', 'user-b')
    ).toBe(true);
    // user-c: neither line access nor assignment.
    expect(
      await isEligibleConversationUser(admin, 'acc-1', 'conv-1', 'user-c')
    ).toBe(false);
  });

  it('keeps routing to a chat-scoped assignee after the inbound reply', async () => {
    const { admin, state } = createMockAdmin({
      members: { 'user-a': { role: 'member' } },
      grants: new Set(), // no line grant — chat-scoped only
      assignments: { 'conv-1': 'user-a' },
      stickyRoute: { user_id: 'user-a', expires_at: null },
    });

    const res = await resolveAndApplyInboundStickyRoute(admin, {
      ...baseParams,
      currentAssignedAgentId: 'user-a',
    });

    expect(res).toEqual({ userId: 'user-a', reason: 'sticky_route' });
    expect(state.conversationUpdates).toHaveLength(0);
  });

  it('routes to the sender of the quoted/replied message first (reply_context)', async () => {
    const { admin, state } = createMockAdmin({
      members: {
        'user-a': { role: 'member' },
        'user-b': { role: 'member' },
      },
      grants: new Set(['user-a:line-1', 'user-b:line-1']),
      messages: {
        'msg-from-a': {
          id: 'msg-from-a',
          conversation_id: 'conv-1',
          sender_type: 'agent',
          sent_by_user_id: 'user-a',
          broadcast_id: 'bcast-1',
        },
      },
      stickyRoute: { user_id: 'user-b', expires_at: null },
    });

    const res = await resolveAndApplyInboundStickyRoute(admin, {
      ...baseParams,
      replyToMessageId: 'msg-from-a',
      currentAssignedAgentId: 'user-b',
    });

    expect(res).toEqual({ userId: 'user-a', reason: 'reply_context' });
    const upserts = state.rpcCalls.filter((c) => c.fn === 'upsert_sticky_route');
    expect(upserts).toHaveLength(1);
    expect(upserts[0].args.p_user_id).toBe('user-a');
    expect(upserts[0].args.p_source).toBe('reply_context');
  });

  it('routes to active sticky route owner when no reply context is present', async () => {
    const { admin, state } = createMockAdmin({
      members: { 'user-a': { role: 'member' } },
      grants: new Set(['user-a:line-1']),
      stickyRoute: { user_id: 'user-a', expires_at: null },
    });

    const res = await resolveAndApplyInboundStickyRoute(admin, {
      ...baseParams,
      currentAssignedAgentId: null,
    });

    expect(res).toEqual({ userId: 'user-a', reason: 'sticky_route' });
    expect(state.conversationUpdates).toHaveLength(1);
    expect(state.conversationUpdates[0].assigned_agent_id).toBe('user-a');
  });

  it('falls back to unassigned and clears stale assignment if sticky user lost line access', async () => {
    const { admin, state } = createMockAdmin({
      members: { 'user-a': { role: 'member' } },
      grants: new Set(), // line grant revoked
      stickyRoute: { user_id: 'user-a', expires_at: null },
    });

    const res = await resolveAndApplyInboundStickyRoute(admin, {
      ...baseParams,
      currentAssignedAgentId: 'user-a',
    });

    expect(res).toEqual({ userId: null, reason: 'unassigned' });
    expect(state.conversationUpdates).toHaveLength(1);
    expect(state.conversationUpdates[0].assigned_agent_id).toBeNull();
  });

  it('falls back to most recent outbound broadcast sender for legacy threads without sticky route', async () => {
    const { admin, state } = createMockAdmin({
      members: { 'user-a': { role: 'member' } },
      grants: new Set(['user-a:line-1']),
      messages: {
        'msg-bcast': {
          id: 'msg-bcast',
          conversation_id: 'conv-1',
          sender_type: 'agent',
          sent_by_user_id: null,
          broadcast_id: 'bcast-1',
        },
      },
      broadcasts: { 'bcast-1': { user_id: 'user-a' } },
    });

    const res = await resolveAndApplyInboundStickyRoute(admin, {
      ...baseParams,
      currentAssignedAgentId: null,
    });

    expect(res).toEqual({ userId: 'user-a', reason: 'recent_outbound' });
    const upserts = state.rpcCalls.filter((c) => c.fn === 'upsert_sticky_route');
    expect(upserts[0].args.p_user_id).toBe('user-a');
    expect(upserts[0].args.p_source).toBe('broadcast');
  });

  it('leaves organic cold inbound unassigned', async () => {
    const { admin, state } = createMockAdmin({});

    const res = await resolveAndApplyInboundStickyRoute(admin, {
      ...baseParams,
      currentAssignedAgentId: null,
    });

    expect(res).toEqual({ userId: null, reason: 'unassigned' });
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.conversationUpdates).toHaveLength(0);
  });

  it('throws instead of reporting ineligible when the eligibility RPC errors', async () => {
    const { admin } = createMockAdmin({
      members: { 'user-a': { role: 'member' } },
      grants: new Set(['user-a:line-1']),
    });
    // Force the RPC to fail — an errored check must never be treated as
    // "definitively ineligible", or transient failures would strip
    // assignments and delete sticky routes.
    (admin as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc.mockImplementation(
      async () => ({ data: null, error: { message: 'connection reset' } })
    );

    await expect(
      isEligibleLineUser(admin, 'acc-1', 'line-1', 'user-a')
    ).rejects.toThrow('can_user_access_line failed');
  });

  it('bindStickyRoute calls upsert_sticky_route with expected parameters', async () => {
    const { admin, state } = createMockAdmin();

    await bindStickyRoute(admin, {
      ...baseParams,
      userId: 'user-b',
      source: 'direct',
      sourceMessageId: 'msg-1',
    });

    expect(state.rpcCalls).toEqual([
      {
        fn: 'upsert_sticky_route',
        args: {
          p_account_id: 'acc-1',
          p_whatsapp_config_id: 'line-1',
          p_contact_id: 'contact-1',
          p_conversation_id: 'conv-1',
          p_user_id: 'user-b',
          p_source: 'direct',
          p_source_broadcast_id: null,
          p_source_message_id: 'msg-1',
          p_expires_at: null,
        },
      },
    ]);
  });
});
