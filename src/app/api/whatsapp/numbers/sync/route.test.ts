import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  syncWabaNumbers: vi.fn(),
  wabaRows: [] as { waba_id: string | null }[],
  selectError: null as { message: string } | null,
}));

vi.mock('@/lib/auth/account', () => ({
  requirePermission: async () => ({
    supabase: {
      from: () => {
        const query = {
          select: () => query,
          eq: () => query,
          not: () => query,
          then: (resolve: (value: unknown) => void) =>
            resolve({
              data: h.selectError ? null : h.wabaRows,
              error: h.selectError,
            }),
        };
        return query;
      },
    },
    accountId: 'acct-1',
    userId: 'user-1',
  }),
  toErrorResponse: () => new Response(null, { status: 500 }),
  UnauthorizedError: class UnauthorizedError extends Error {},
  ForbiddenError: class ForbiddenError extends Error {},
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: () => ({}) }),
}));

vi.mock('@/lib/whatsapp/waba-number-sync', () => ({
  syncWabaNumbers: h.syncWabaNumbers,
}));

import { POST } from './route';

async function readJson(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

describe('POST /api/whatsapp/numbers/sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.wabaRows = [];
    h.selectError = null;
    h.syncWabaNumbers.mockResolvedValue({
      status: 'synced',
      provisioned: [{ phone_number_id: 'pn-1' }],
      refreshed: 0,
    });
  });

  it('returns an empty result when the account has no WABA-linked numbers', async () => {
    const response = await POST();
    const body = await readJson(response);
    expect(response.status).toBe(200);
    expect(body.results).toEqual([]);
    expect(h.syncWabaNumbers).not.toHaveBeenCalled();
  });

  it('syncs each distinct WABA once and aggregates results', async () => {
    h.wabaRows = [
      { waba_id: 'waba-1' },
      { waba_id: 'waba-1' }, // duplicate across lines — deduped
      { waba_id: 'waba-2' },
      { waba_id: null }, // manual line — skipped
    ];
    h.syncWabaNumbers
      .mockResolvedValueOnce({
        status: 'synced',
        provisioned: [{ phone_number_id: 'pn-new' }],
        refreshed: 0,
      })
      .mockResolvedValueOnce({
        status: 'unknown_waba',
        provisioned: [],
        refreshed: 0,
      });

    const response = await POST();
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(h.syncWabaNumbers).toHaveBeenCalledTimes(2);
    expect(h.syncWabaNumbers).toHaveBeenCalledWith(expect.anything(), 'waba-1', 'acct-1');
    expect(h.syncWabaNumbers).toHaveBeenCalledWith(expect.anything(), 'waba-2', 'acct-1');
    expect(body.results).toEqual([
      expect.objectContaining({ waba_id: 'waba-1', status: 'synced' }),
      expect.objectContaining({ waba_id: 'waba-2', status: 'unknown_waba' }),
    ]);
  });

  it('isolates a failed business and does not return upstream exception details', async () => {
    h.wabaRows = [{waba_id:'waba-1'}, {waba_id:'waba-2'}];
    h.syncWabaNumbers.mockRejectedValueOnce(new Error('private diagnostic'));
    const body = await readJson(await POST());
    expect(body.results).toEqual([
      expect.objectContaining({status:'error'}),
      expect.objectContaining({status:'synced'}),
    ]);
    expect(JSON.stringify(body)).not.toContain('private diagnostic');
  });

  it('returns 500 when the config lookup fails', async () => {
    h.selectError = { message: 'db down' };
    const response = await POST();
    expect(response.status).toBe(500);
    expect(h.syncWabaNumbers).not.toHaveBeenCalled();
  });
});
