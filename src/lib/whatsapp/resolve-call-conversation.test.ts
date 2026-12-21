import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const mocks = vi.hoisted(() => ({ resolve: vi.fn() }));

vi.mock('./resolve-conversation', () => ({
  resolveConversationByPhone: (...args: unknown[]) => mocks.resolve(...args),
}));

import { resolveCallConversation } from './resolve-call-conversation';
import { SendMessageError } from './send-message';

const ACCOUNT_ID = 'acc-1';
const USER_ID = 'user-1';
const REQUESTED_LINE = 'line-requested';

interface FakeDbOptions {
  contactById?: { id: string; phone: string; name?: string | null } | null;
  contactCandidates?: Array<{ id: string; phone: string; name?: string | null }>;
  conversation?: { id: string; whatsapp_config_id: string | null } | null;
}

function makeDb(options: FakeDbOptions) {
  const db = {
    from(table: string) {
      if (table === 'contacts') {
        let mode: 'byId' | 'like' = 'byId';
        const result = () =>
          mode === 'byId'
            ? { data: options.contactById ?? null, error: null }
            : { data: options.contactCandidates ?? [], error: null };
        const proxy: unknown = new Proxy(
          {},
          {
            get(_target, prop) {
              if (prop === 'then')
                return (resolve: (value: unknown) => void) => resolve(result());
              if (prop === 'like')
                return () => {
                  mode = 'like';
                  return proxy;
                };
              if (prop === 'maybeSingle') return async () => result();
              return () => proxy;
            },
          }
        );
        return proxy;
      }
      if (table === 'conversations') {
        const result = { data: options.conversation ?? null, error: null };
        const proxy: unknown = new Proxy(
          {},
          {
            get(_target, prop) {
              if (prop === 'then')
                return (resolve: (value: unknown) => void) => resolve(result);
              if (prop === 'maybeSingle') return async () => result;
              return () => proxy;
            },
          }
        );
        return proxy;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return db as unknown as SupabaseClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolve.mockResolvedValue({
    conversationId: 'conv-new',
    contactId: 'ct-new',
    contactCreated: true,
    conversationCreated: true,
  });
});

describe('resolveCallConversation', () => {
  it('returns the existing conversation and its own line even when another line was requested', async () => {
    const db = makeDb({
      contactCandidates: [{ id: 'ct-1', phone: '+919876543210', name: 'Ada' }],
      conversation: { id: 'conv-old', whatsapp_config_id: 'line-other' },
    });

    const target = await resolveCallConversation(db, {
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      phone: '+919876543210',
      requestedConfigId: REQUESTED_LINE,
    });

    expect(target).toEqual({
      conversationId: 'conv-old',
      contactId: 'ct-1',
      configId: 'line-other',
    });
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('creates the conversation on the requested line when the contact has none yet', async () => {
    const db = makeDb({
      contactCandidates: [{ id: 'ct-1', phone: '+919876543210', name: 'Ada' }],
      conversation: null,
    });

    const target = await resolveCallConversation(db, {
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      phone: '+919876543210',
      requestedConfigId: REQUESTED_LINE,
    });

    expect(mocks.resolve).toHaveBeenCalledWith(
      db,
      ACCOUNT_ID,
      '919876543210',
      null,
      USER_ID,
      'ct-1',
      REQUESTED_LINE
    );
    expect(target).toEqual({
      conversationId: 'conv-new',
      contactId: 'ct-new',
      configId: REQUESTED_LINE,
    });
  });

  it('creates a contact + conversation for an unknown number', async () => {
    const db = makeDb({ contactCandidates: [] });

    const target = await resolveCallConversation(db, {
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      phone: '+91 98765 43210',
      name: 'New Lead',
      requestedConfigId: REQUESTED_LINE,
    });

    expect(mocks.resolve).toHaveBeenCalledWith(
      db,
      ACCOUNT_ID,
      '919876543210',
      'New Lead',
      USER_ID,
      null,
      REQUESTED_LINE
    );
    expect(target).toEqual({
      conversationId: 'conv-new',
      contactId: 'ct-new',
      configId: REQUESTED_LINE,
    });
  });

  it('resolves a contact by id and calls the conversation line when present', async () => {
    const db = makeDb({
      contactById: { id: 'ct-9', phone: '+919999999999', name: 'Vik' },
      conversation: { id: 'conv-9', whatsapp_config_id: null },
    });

    const target = await resolveCallConversation(db, {
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      contactId: 'ct-9',
      requestedConfigId: REQUESTED_LINE,
    });

    expect(target).toEqual({
      conversationId: 'conv-9',
      contactId: 'ct-9',
      configId: REQUESTED_LINE,
    });
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('rejects an invalid phone number with a 400 SendMessageError', async () => {
    const db = makeDb({ contactCandidates: [] });

    await expect(
      resolveCallConversation(db, {
        accountId: ACCOUNT_ID,
        userId: USER_ID,
        phone: 'not-a-number',
        requestedConfigId: REQUESTED_LINE,
      })
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      resolveCallConversation(db, {
        accountId: ACCOUNT_ID,
        userId: USER_ID,
        phone: '12345',
        requestedConfigId: REQUESTED_LINE,
      })
    ).rejects.toBeInstanceOf(SendMessageError);
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it('rejects an unknown contact_id with a 404', async () => {
    const db = makeDb({ contactById: null });

    await expect(
      resolveCallConversation(db, {
        accountId: ACCOUNT_ID,
        userId: USER_ID,
        contactId: 'missing-contact',
        requestedConfigId: REQUESTED_LINE,
      })
    ).rejects.toMatchObject({ status: 404 });
  });
});
