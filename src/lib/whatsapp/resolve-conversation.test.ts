import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { resolveConversationByPhone } from './resolve-conversation';
import { SendMessageError } from './send-message';

// The service-role fallback only runs when a unique collision has no
// visible winner — i.e. the RLS-hidden-conversation path. Tests script
// what it "sees" through adminConversationRows.
const adminScript = vi.hoisted(() => ({
  conversationRows: [] as { id: string }[],
}));
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        limit: () =>
          Promise.resolve({ data: adminScript.conversationRows, error: null }),
      };
      return builder;
    },
  }),
}));

// ------------------------------------------------------------
// Chainable Supabase stub, scripted per table. Terminal methods
// (like/maybeSingle/single) resolve to configured data; the builder
// itself is thenable so an awaited `update().eq()` resolves cleanly.
// ------------------------------------------------------------
type ContactRow = { id: string; phone: string; name?: string | null };

interface Script {
  config?: { user_id: string } | null; // whatsapp_config.maybeSingle
  contactCandidates?: ContactRow[]; // contacts .like (same every call)
  /** Per-call `.like` results — overrides contactCandidates. Lets a
   *  test simulate "miss, then hit" for the unique-race path. */
  contactCandidatesByCall?: ContactRow[][];
  insertedContactId?: string; // contacts insert -> single
  insertedContactRows?: Record<string, unknown>[];
  insertContactError?: { code?: string } | null;
  /** Conversation lookup result (oldest-first `.order().limit(1)`).
   *  A single row or null; wrapped into a one-element array internally. */
  existingConversation?: { id: string } | null; // conversations select.limit(1)
  /** Per-call conversation lookup results — overrides existingConversation.
   *  Lets a test simulate "miss, then hit" for the unique-race path. */
  existingConversationByCall?: (({ id: string } | null))[];
  insertedConversationId?: string; // conversations insert -> single
  insertConversationError?: { code?: string } | null;
  updates?: { table: string; row: Record<string, unknown> }[];
}

function makeDb(script: Script): SupabaseClient {
  let table = '';
  let mode: 'select' | 'insert' | 'update' = 'select';
  let likeCalls = 0;
  let convLookupCalls = 0;
  let likeResult: ContactRow[] = [];

  const builder: Record<string, unknown> = {
    select: () => builder,
    insert: (row: Record<string, unknown>) => {
      mode = 'insert';
      if (table === 'contacts') script.insertedContactRows?.push(row);
      return builder;
    },
    update: (row: Record<string, unknown>) => {
      mode = 'update';
      script.updates?.push({ table, row });
      return builder;
    },
    eq: () => builder,
    order: () => {
      // Contacts candidate lookup terminates on `.like().order()`.
      if (table === 'contacts' && mode === 'select') {
        return Promise.resolve({ data: likeResult, error: null });
      }
      return builder;
    },
    limit: () => {
      // Only the conversation lookup terminates on `.limit(1)`.
      if (table === 'conversations' && mode === 'select') {
        const row = script.existingConversationByCall
          ? (script.existingConversationByCall[convLookupCalls] ?? null)
          : (script.existingConversation ?? null);
        convLookupCalls++;
        return Promise.resolve({ data: row ? [row] : [], error: null });
      }
      return Promise.resolve({ data: [], error: null });
    },
    like: () => {
      const data = script.contactCandidatesByCall
        ? (script.contactCandidatesByCall[likeCalls] ?? [])
        : (script.contactCandidates ?? []);
      likeCalls++;
      likeResult = data;
      return builder;
    },
    maybeSingle: () => {
      if (table === 'whatsapp_config')
        return Promise.resolve({ data: script.config ?? null, error: null });
      return Promise.resolve({ data: null, error: null });
    },
    single: () => {
      if (table === 'contacts' && mode === 'insert') {
        if (script.insertContactError)
          return Promise.resolve({
            data: null,
            error: script.insertContactError,
          });
        return Promise.resolve({
          data: { id: script.insertedContactId },
          error: null,
        });
      }
      if (table === 'conversations' && mode === 'insert') {
        if (script.insertConversationError)
          return Promise.resolve({
            data: null,
            error: script.insertConversationError,
          });
        return Promise.resolve({
          data: { id: script.insertedConversationId },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    },
    // Thenable: `await db.from().update().eq()` lands here.
    then: (resolve: (v: { data: null; error: null }) => void) =>
      resolve({ data: null, error: null }),
  };

  return {
    from: (t: string) => {
      table = t;
      mode = 'select';
      return builder;
    },
  } as unknown as SupabaseClient;
}

describe('resolveConversationByPhone', () => {
  it('rejects an invalid phone before any DB call', async () => {
    const db = {
      from() {
        throw new Error('should not query');
      },
    } as unknown as SupabaseClient;
    await expect(
      resolveConversationByPhone(db, 'acct', 'not-a-phone')
    ).rejects.toBeInstanceOf(SendMessageError);
  });

  it('fails with whatsapp_not_configured when no config owner exists', async () => {
    const db = makeDb({ config: null });
    await resolveConversationByPhone(db, 'acct', '+14155550123').catch(
      (e: SendMessageError) => {
        expect(e.code).toBe('whatsapp_not_configured');
        expect(e.status).toBe(400);
      }
    );
    await expect(
      resolveConversationByPhone(db, 'acct', '+14155550123')
    ).rejects.toBeInstanceOf(SendMessageError);
  });

  it('returns the existing contact + conversation without creating', async () => {
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [{ id: 'c1', phone: '14155550123' }],
      existingConversation: { id: 'cv1' },
    });
    const res = await resolveConversationByPhone(
      db,
      'acct',
      '+1 (415) 555-0123'
    );
    expect(res).toEqual({
      conversationId: 'cv1',
      contactId: 'c1',
      contactCreated: false,
      conversationCreated: false,
    });
  });

  it('does not overwrite a real existing contact name on a normalized match', async () => {
    const updates: { table: string; row: Record<string, unknown> }[] = [];
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [
        { id: 'c1', phone: '14155550123', name: 'Existing Customer' },
      ],
      existingConversation: { id: 'cv1' },
      updates,
    });

    await resolveConversationByPhone(
      db,
      'acct',
      '+1 (415) 555-0123',
      'Typed Again'
    );

    expect(updates.filter((entry) => entry.table === 'contacts')).toEqual([]);
  });

  it('updates a trunk-variant phone placeholder when a manual name is provided', async () => {
    const updates: { table: string; row: Record<string, unknown> }[] = [];
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [
        { id: 'c1', phone: '37063949836', name: '37063949836' },
      ],
      existingConversation: { id: 'cv1' },
      updates,
    });

    await resolveConversationByPhone(
      db,
      'acct',
      '+370 063 949 836',
      'Jane'
    );

    expect(updates.filter((entry) => entry.table === 'contacts')).toEqual([
      {
        table: 'contacts',
        row: expect.objectContaining({ name: 'Jane', manual_name: 'Jane' }),
      },
    ]);
  });

  it('creates contact + conversation when none exist', async () => {
    const insertedContactRows: Record<string, unknown>[] = [];
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [],
      insertedContactId: 'c2',
      insertedContactRows,
      existingConversation: null,
      insertedConversationId: 'cv2',
    });
    const res = await resolveConversationByPhone(
      db,
      'acct',
      '+14155550199',
      'Jane'
    );
    expect(res).toEqual({
      conversationId: 'cv2',
      contactId: 'c2',
      contactCreated: true,
      conversationCreated: true,
    });
    // The optional name is remembered so the webhook can compose
    // "Profile name (Jane)" after the WhatsApp profile name syncs.
    expect(insertedContactRows).toEqual([
      expect.objectContaining({ name: 'Jane', manual_name: 'Jane' }),
    ]);
  });

  it('uses the phone as the placeholder name when none is provided', async () => {
    const insertedContactRows: Record<string, unknown>[] = [];
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [],
      insertedContactId: 'c2',
      insertedContactRows,
      existingConversation: null,
      insertedConversationId: 'cv2',
    });

    await resolveConversationByPhone(db, 'acct', '+14155550199');

    expect(insertedContactRows).toEqual([
      expect.objectContaining({
        phone: '14155550199',
        name: '14155550199',
        manual_name: null,
      }),
    ]);
  });

  it('re-resolves an existing contact when the insert loses a unique race', async () => {
    // First lookup misses (→ we attempt an insert), the insert hits a
    // 23505 unique violation, and the post-race re-lookup now returns
    // the row a concurrent writer created.
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidatesByCall: [[], [{ id: 'c-raced', phone: '14155550123' }]],
      insertContactError: { code: '23505' },
      existingConversation: { id: 'cv-raced' },
    });
    const res = await resolveConversationByPhone(db, 'acct', '+14155550123');
    expect(res.contactId).toBe('c-raced');
    expect(res.contactCreated).toBe(false);
    expect(res.conversationId).toBe('cv-raced');
  });

  it('re-resolves the conversation when the insert loses a unique race', async () => {
    // Existing contact, conversation lookup misses first (→ attempt an
    // insert), the insert hits a 23505 from a concurrent create, and the
    // post-race re-lookup returns the winning conversation — no duplicate
    // conversation is created (issue #363).
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [{ id: 'c1', phone: '14155550123' }],
      existingConversationByCall: [null, { id: 'cv-raced' }],
      insertConversationError: { code: '23505' },
    });
    const res = await resolveConversationByPhone(db, 'acct', '+14155550123');
    expect(res).toEqual({
      conversationId: 'cv-raced',
      contactId: 'c1',
      contactCreated: false,
      conversationCreated: false,
    });
  });

  it('throws conversation_not_accessible when the colliding row is RLS-hidden', async () => {
    // Sticky routing: the conversation exists but is assigned to another
    // agent, so RLS hides it from BOTH the initial lookup and the
    // post-collision re-lookup. The service-role fallback still sees it,
    // so the caller gets an honest 403 instead of a cryptic 500.
    adminScript.conversationRows = [{ id: 'cv-hidden' }];
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [{ id: 'c1', phone: '14155550123' }],
      existingConversationByCall: [null, null],
      insertConversationError: { code: '23505' },
    });
    const err = await resolveConversationByPhone(
      db,
      'acct',
      '+14155550123'
    ).catch((e) => e);
    expect(err).toBeInstanceOf(SendMessageError);
    expect(err.code).toBe('conversation_not_accessible');
    expect(err.status).toBe(403);
    expect(err.message).toMatch(/assigned to another team member/);
    adminScript.conversationRows = [];
  });

  it('keeps the generic db_error when no hidden conversation exists', async () => {
    // Same collision shape, but the service role also finds nothing — a
    // genuine database failure, not an isolation artifact.
    adminScript.conversationRows = [];
    const db = makeDb({
      config: { user_id: 'owner-1' },
      contactCandidates: [{ id: 'c1', phone: '14155550123' }],
      existingConversationByCall: [null, null],
      insertConversationError: { code: '23505' },
    });
    const err = await resolveConversationByPhone(
      db,
      'acct',
      '+14155550123'
    ).catch((e) => e);
    expect(err).toBeInstanceOf(SendMessageError);
    expect(err.code).toBe('db_error');
    expect(err.status).toBe(500);
  });
});
