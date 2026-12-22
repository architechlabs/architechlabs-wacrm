import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: (value: string) => value,
  decrypt: (value: string) => value,
}));

import { deleteDriveExportFile } from './delete-drive-export';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockDb(options: {
  destination?: { id: string; credentials: string | null } | null;
  updates?: Array<Record<string, unknown>>;
}) {
  const updates = options.updates ?? [];
  const db = {
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({
          data: options.destination ?? null,
          error: null,
        }),
        update: (values: Record<string, unknown>) => ({
          eq: async () => {
            updates.push(values);
            return { error: null };
          },
        }),
      };
      return chain;
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { db: db as any, updates };
}

beforeEach(() => {
  vi.stubEnv('GOOGLE_DRIVE_CLIENT_ID', 'client-id');
  vi.stubEnv('GOOGLE_DRIVE_CLIENT_SECRET', 'client-secret');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('deleteDriveExportFile', () => {
  const tokens = JSON.stringify({
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt: Date.now() + 3600_000,
  });

  it('deletes the Drive file using the stored token', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      void input;
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { db } = mockDb({
      destination: { id: 'dest-1', credentials: tokens },
    });

    await expect(
      deleteDriveExportFile(db, { accountId: 'acc-1', fileId: 'file-1' })
    ).resolves.toBe('deleted');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      'https://www.googleapis.com/drive/v3/files/file-1'
    );
  });

  it('refreshes an expiring token and persists it before deleting', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'access-2', expires_in: 3600 })
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, updates } = mockDb({
      destination: {
        id: 'dest-1',
        credentials: JSON.stringify({
          accessToken: 'access-1',
          refreshToken: 'refresh-1',
          expiresAt: Date.now() - 1000,
        }),
      },
    });

    await expect(
      deleteDriveExportFile(db, { accountId: 'acc-1', fileId: 'file-1' })
    ).resolves.toBe('deleted');
    expect(fetchMock.mock.calls[0][0]).toBe('https://oauth2.googleapis.com/token');
    expect(JSON.stringify(fetchMock.mock.calls[1][1]?.headers)).toContain(
      'Bearer access-2'
    );
    expect(updates).toHaveLength(1);
    expect(String(updates[0].credentials)).toContain('access-2');
  });

  it('refreshes once and retries when Drive returns 401', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'expired' } }, 401))
      .mockResolvedValueOnce(
        jsonResponse({ access_token: 'access-2', expires_in: 3600 })
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const { db } = mockDb({
      destination: { id: 'dest-1', credentials: tokens },
    });

    await expect(
      deleteDriveExportFile(db, { accountId: 'acc-1', fileId: 'file-1' })
    ).resolves.toBe('deleted');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('throws not_connected when no destination exists', async () => {
    const { db } = mockDb({ destination: null });
    await expect(
      deleteDriveExportFile(db, { accountId: 'acc-1', fileId: 'file-1' })
    ).rejects.toMatchObject({ code: 'not_connected' });
  });

  it('throws invalid_credentials when stored tokens cannot be decrypted', async () => {
    const { db } = mockDb({
      destination: { id: 'dest-1', credentials: null },
    });
    await expect(
      deleteDriveExportFile(db, { accountId: 'acc-1', fileId: 'file-1' })
    ).rejects.toMatchObject({ code: 'invalid_credentials' });
  });
});
