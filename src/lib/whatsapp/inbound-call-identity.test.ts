import { describe, it, expect } from 'vitest';
import {
  parseMetaCallEvents,
  inBackfillWindow,
  selectLinkableConversation,
  backfillInboundCallIdentity,
  BACKFILL_WINDOW_BEFORE_MS,
  BACKFILL_WINDOW_AFTER_MS,
} from './inbound-call-identity';

describe('parseMetaCallEvents', () => {
  it('extracts calls entries from a real-shaped Meta payload value', () => {
    // Shape per Meta's Calling API docs (connect event, user-initiated).
    const value = {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '917428996006', phone_number_id: '123' },
      calls: [
        {
          id: 'wacid.HBgMNTU0Mzk5MDU2MDQxFQIAEhgg',
          to: '917428996006',
          from: '919876543210',
          event: 'terminate',
          timestamp: '1671644824',
          direction: 'USER_INITIATED',
        },
      ],
    };
    const events = parseMetaCallEvents(value);
    expect(events).toHaveLength(1);
    expect(events[0].from).toBe('919876543210');
    expect(events[0].direction).toBe('USER_INITIATED');
  });

  it('returns [] for malformed input', () => {
    expect(parseMetaCallEvents(null)).toEqual([]);
    expect(parseMetaCallEvents({})).toEqual([]);
    expect(parseMetaCallEvents({ calls: 'nope' })).toEqual([]);
    expect(parseMetaCallEvents({ calls: [null, 42] })).toEqual([]);
  });
});

describe('inBackfillWindow', () => {
  const event = 1_000_000;
  it('accepts rows inside the window and rejects those outside', () => {
    expect(inBackfillWindow(event - BACKFILL_WINDOW_BEFORE_MS, event)).toBe(true);
    expect(inBackfillWindow(event + BACKFILL_WINDOW_AFTER_MS, event)).toBe(true);
    expect(inBackfillWindow(event - BACKFILL_WINDOW_BEFORE_MS - 1, event)).toBe(false);
    expect(inBackfillWindow(event + BACKFILL_WINDOW_AFTER_MS + 1, event)).toBe(false);
  });
});

describe('selectLinkableConversation', () => {
  it('prefers the conversation on the called line even when older', () => {
    const convs = [
      { id: 'newer-other-line', whatsapp_config_id: 'cfg-2' },
      { id: 'older-this-line', whatsapp_config_id: 'cfg-1' },
    ];
    expect(selectLinkableConversation(convs, 'cfg-1')).toBe('older-this-line');
  });

  it('falls back to the newest conversation overall', () => {
    const convs = [
      { id: 'first', whatsapp_config_id: 'cfg-2' },
      { id: 'second', whatsapp_config_id: 'cfg-3' },
    ];
    expect(selectLinkableConversation(convs, 'cfg-1')).toBe('first');
  });

  it('returns null when there are no conversations', () => {
    expect(selectLinkableConversation([], 'cfg-1')).toBeNull();
  });
});

/**
 * Minimal thenable supabase chain mock. Every method returns the same
 * chain; awaiting resolves per-table fixture data, or { count } when the
 * chain went through .update(). findExistingContact (the real dedupe
 * helper) runs against the contacts fixture, so matching logic is real.
 */
function mockDb(fixtures: {
  voiceRows?: Array<{ id: string; created_at: string }>;
  contacts?: Array<{ id: string; phone: string }>;
  conversations?: Array<{ id: string; whatsapp_config_id: string | null }>;
  updateCount?: number;
  voiceError?: boolean;
}) {
  const updates: Array<Record<string, unknown>> = [];
  const db = {
    from: (table: string) => {
      let isUpdate = false;
      const chain: object = new Proxy(
        {},
        {
          get(_, prop) {
            if (prop === 'then') {
              return (resolve: (v: unknown) => void) => {
                if (isUpdate) {
                  return resolve({ error: null, count: fixtures.updateCount ?? 1 });
                }
                if (table === 'voice_calls') {
                  return resolve({
                    data: fixtures.voiceRows ?? [],
                    error: fixtures.voiceError ? { message: 'boom' } : null,
                  });
                }
                if (table === 'contacts') {
                  return resolve({ data: fixtures.contacts ?? [], error: null });
                }
                if (table === 'conversations') {
                  return resolve({ data: fixtures.conversations ?? [], error: null });
                }
                return resolve({ data: [], error: null });
              };
            }
            if (prop === 'update') {
              return (values: Record<string, unknown>) => {
                isUpdate = true;
                updates.push(values);
                return chain;
              };
            }
            return () => chain;
          },
        },
      );
      return chain;
    },
  };
  return { db: db as never, updates };
}

describe('backfillInboundCallIdentity', () => {
  const config = { id: 'cfg-1', account_id: 'acc-1' };
  // 2026-12-19T06:36:10Z in unix seconds
  const ts = String(Math.floor(new Date('2026-12-19T06:36:10Z').getTime() / 1000));

  it('links the newest unidentified inbound row with contact + line conversation', async () => {
    const { db, updates } = mockDb({
      voiceRows: [{ id: 'vc-1', created_at: '2026-12-19T06:36:04Z' }],
      contacts: [{ id: 'ct-1', phone: '+91 98765 43210' }],
      conversations: [
        { id: 'conv-other', whatsapp_config_id: 'cfg-2' },
        { id: 'conv-line', whatsapp_config_id: 'cfg-1' },
      ],
    });
    const result = await backfillInboundCallIdentity(db, config, {
      from: '919876543210',
      event: 'terminate',
      timestamp: ts,
      direction: 'USER_INITIATED',
    });
    expect(result).toBe('linked');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      from_number: '+919876543210',
      contact_id: 'ct-1',
      conversation_id: 'conv-line',
    });
  });

  it('reports no-row when no unidentified inbound row exists in the window', async () => {
    const { db, updates } = mockDb({ voiceRows: [] });
    const result = await backfillInboundCallIdentity(db, config, {
      from: '919876543210',
      timestamp: ts,
    });
    expect(result).toBe('no-row');
    expect(updates).toHaveLength(0);
  });

  it('links-unresolved-contact for unknown callers but still records the number', async () => {
    const { db, updates } = mockDb({
      voiceRows: [{ id: 'vc-1', created_at: '2026-12-19T06:36:04Z' }],
      contacts: [],
    });
    const result = await backfillInboundCallIdentity(db, config, {
      from: '911555000111',
      timestamp: ts,
    });
    expect(result).toBe('linked-unresolved-contact');
    expect(updates[0]).toMatchObject({
      from_number: '+911555000111',
      contact_id: null,
      conversation_id: null,
    });
  });

  it('no-caller when from is missing or not numeric', async () => {
    const { db } = mockDb({});
    expect(await backfillInboundCallIdentity(db, config, { timestamp: ts })).toBe('no-caller');
    expect(await backfillInboundCallIdentity(db, config, { from: 'anonymous', timestamp: ts })).toBe('no-caller');
  });

  it('error propagates as a result, never a throw', async () => {
    const { db } = mockDb({ voiceError: true });
    const result = await backfillInboundCallIdentity(db, config, {
      from: '919876543210',
      timestamp: ts,
    });
    expect(result).toBe('error');
  });

  it('a lost race (already-updated row) reports no-row rather than error', async () => {
    const { db } = mockDb({
      voiceRows: [{ id: 'vc-1', created_at: '2026-12-19T06:36:04Z' }],
      updateCount: 0,
    });
    const result = await backfillInboundCallIdentity(db, config, {
      from: '919876543210',
      timestamp: ts,
    });
    expect(result).toBe('no-row');
  });
});
