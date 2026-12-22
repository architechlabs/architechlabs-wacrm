import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: (value: string) => value,
  decrypt: (value: string) => value,
}));

import {
  buildDriveAuthUrl,
  decryptDriveTokens,
  deleteDriveFile,
  encryptDriveTokens,
  ensureDriveFolder,
  exchangeDriveCode,
  recordingFileName,
  refreshDriveAccessToken,
  uploadToDrive,
} from './google-drive';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.stubEnv('GOOGLE_DRIVE_CLIENT_ID', 'client-id');
  vi.stubEnv('GOOGLE_DRIVE_CLIENT_SECRET', 'client-secret');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('google drive helpers', () => {
  it('builds the OAuth URL with offline access and the drive.file scope', () => {
    const url = new URL(
      buildDriveAuthUrl({
        redirectUri: 'https://app.test/api/integrations/google-drive/callback',
        state: 'nonce-1',
      })
    );
    expect(url.origin + url.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth'
    );
    expect(url.searchParams.get('client_id')).toBe('client-id');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://app.test/api/integrations/google-drive/callback'
    );
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('nonce-1');
    expect(url.searchParams.get('scope')).toContain(
      'https://www.googleapis.com/auth/drive.file'
    );
  });

  it('exchanges the authorization code for tokens', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_in: 3600,
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const tokens = await exchangeDriveCode({
      code: 'code-1',
      redirectUri: 'https://app.test/cb',
    });
    expect(tokens.accessToken).toBe('access-1');
    expect(tokens.refreshToken).toBe('refresh-1');
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    expect(String(init.body)).toContain('grant_type=authorization_code');
  });

  it('throws an invalidGrant error when the refresh token is revoked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ error: 'invalid_grant', error_description: 'revoked' }, 400)
      )
    );
    await expect(refreshDriveAccessToken('refresh-1')).rejects.toMatchObject({
      invalidGrant: true,
    });
  });

  it('reuses an existing Drive folder or creates one', async () => {
    const listFetch = vi.fn(async () =>
      jsonResponse({ files: [{ id: 'folder-1', name: 'WhatsApp Call Recordings' }] })
    );
    vi.stubGlobal('fetch', listFetch);
    await expect(ensureDriveFolder('access-1')).resolves.toEqual({
      id: 'folder-1',
      name: 'WhatsApp Call Recordings',
    });

    const createFetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ files: [] }))
      .mockResolvedValueOnce(
        jsonResponse({ id: 'folder-2', name: 'WhatsApp Call Recordings' })
      );
    vi.stubGlobal('fetch', createFetch);
    await expect(ensureDriveFolder('access-1')).resolves.toEqual({
      id: 'folder-2',
      name: 'WhatsApp Call Recordings',
    });
    expect(createFetch).toHaveBeenCalledTimes(2);
  });

  it('uploads a multipart recording and returns the web link', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        id: 'file-1',
        webViewLink: 'https://drive.google.com/file/d/file-1/view',
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await uploadToDrive('access-1', 'folder-1', {
      name: 'Call recording - 919999999999 - 2026-12-21 14-20.webm',
      mimeType: 'audio/webm',
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(result).toEqual({
      id: 'file-1',
      webViewLink: 'https://drive.google.com/file/d/file-1/view',
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain('/upload/drive/v3/files?uploadType=multipart');
    expect(String(init.headers && JSON.stringify(init.headers))).toContain(
      'multipart/related'
    );
    const body = init.body as Uint8Array;
    expect(new TextDecoder().decode(body)).toContain('folder-1');
  });

  it('deletes a Drive file and treats 404 as already gone', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(deleteDriveFile('access-1', 'file-1')).resolves.toBe('deleted');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://www.googleapis.com/drive/v3/files/file-1');
    expect(init.method).toBe('DELETE');
    expect(JSON.stringify(init.headers)).toContain('Bearer access-1');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 404 }))
    );
    await expect(deleteDriveFile('access-1', 'file-1')).resolves.toBe('missing');
  });

  it('marks a 401 Drive delete as unauthorized and other failures as delete_failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'expired' } }, 401))
    );
    await expect(deleteDriveFile('access-1', 'file-1')).rejects.toMatchObject({
      code: 'unauthorized',
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'forbidden' } }, 403))
    );
    await expect(deleteDriveFile('access-1', 'file-1')).rejects.toMatchObject({
      code: 'delete_failed',
    });
  });

  it('builds a sanitized recording file name', () => {
    expect(
      recordingFileName({
        number: '+91 99999 99999',
        createdAt: '2026-12-21T14:20:33.000Z',
        mime: 'audio/webm;codecs=opus',
      })
    ).toBe('Call recording - +919999999999 - 2026-12-21 14-20.webm');
    expect(
      recordingFileName({
        number: null,
        createdAt: '2026-12-21T14:20:33.000Z',
        mime: 'audio/mp4',
      })
    ).toBe('Call recording - unknown - 2026-12-21 14-20.m4a');
  });

  it('round-trips encrypted tokens', () => {
    const tokens = {
      accessToken: 'a',
      refreshToken: 'r',
      expiresAt: 123,
    };
    expect(decryptDriveTokens(encryptDriveTokens(tokens))).toEqual(tokens);
    expect(decryptDriveTokens('not-json')).toBeNull();
    expect(decryptDriveTokens(null)).toBeNull();
  });
});
