import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { encrypt } from '@/lib/whatsapp/encryption';
import { LinkedInApiError } from './api';
import {
  LinkedInReauthRequiredError,
  getValidLinkedInAccessToken,
  refreshLinkedInAccessToken,
  withValidLinkedInToken,
  type LinkedInStoredConfig,
} from './tokens';

const originalFetch = globalThis.fetch;
const originalEnv = {
  clientId: process.env.LINKEDIN_CLIENT_ID,
  clientSecret: process.env.LINKEDIN_CLIENT_SECRET,
};

function fakeAdmin() {
  const updates: Array<Record<string, unknown>> = [];
  const admin = {
    from: () => ({
      update: (payload: Record<string, unknown>) => {
        updates.push(payload);
        return { eq: async () => ({ error: null }) };
      },
    }),
  };
  return { admin: admin as unknown as SupabaseClient, updates };
}

function config(overrides: Partial<LinkedInStoredConfig> = {}): LinkedInStoredConfig {
  return {
    id: 'config-1',
    account_id: 'account-1',
    organization_urn: 'urn:li:organization:111',
    access_token: encrypt('current-access'),
    refresh_token: encrypt('current-refresh'),
    token_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    refresh_token_expires_at: new Date(
      Date.now() + 300 * 24 * 60 * 60 * 1000
    ).toISOString(),
    status: 'connected',
    last_synced_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  process.env.LINKEDIN_CLIENT_ID = '86po0lp6hhn6wk';
  process.env.LINKEDIN_CLIENT_SECRET = 'test-secret';
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  if (originalEnv.clientId === undefined) delete process.env.LINKEDIN_CLIENT_ID;
  else process.env.LINKEDIN_CLIENT_ID = originalEnv.clientId;
  if (originalEnv.clientSecret === undefined)
    delete process.env.LINKEDIN_CLIENT_SECRET;
  else process.env.LINKEDIN_CLIENT_SECRET = originalEnv.clientSecret;
});

describe('LinkedIn token helper', () => {
  it('returns the decrypted access token when it is still valid', async () => {
    const { admin, updates } = fakeAdmin();
    const token = await getValidLinkedInAccessToken(admin, config());
    expect(token).toBe('current-access');
    expect(updates).toHaveLength(0);
  });

  it('refreshes proactively when the access token expires within 7 days', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          access_token: 'refreshed-access',
          expires_in: 5184000,
          refresh_token: 'refreshed-refresh',
          refresh_token_expires_in: 31536000,
          scope: 'r_organization_social w_organization_social',
        }),
        { status: 200 }
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { admin, updates } = fakeAdmin();

    const token = await getValidLinkedInAccessToken(
      admin,
      config({
        token_expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      })
    );

    expect(token).toBe('refreshed-access');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(updates[0].access_token).not.toBe('refreshed-access');
    expect(typeof updates[0].access_token).toBe('string');
    expect(updates[0].refresh_token).not.toBe('refreshed-refresh');
    expect(updates[0].token_expires_at).toBeTruthy();
    expect(updates[0].refresh_token_expires_at).toBeTruthy();
  });

  it('marks the config as error when expired with no refresh token', async () => {
    const { admin, updates } = fakeAdmin();
    await expect(
      getValidLinkedInAccessToken(
        admin,
        config({
          refresh_token: null,
          token_expires_at: new Date(Date.now() - 1000).toISOString(),
        })
      )
    ).rejects.toBeInstanceOf(LinkedInReauthRequiredError);
    expect(updates[0]).toMatchObject({ status: 'error' });
  });

  it('marks the config as error when refresh fails', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ error: 'invalid_grant', error_description: 'Revoked' }),
        { status: 400 }
      )
    ) as unknown as typeof fetch;
    const { admin, updates } = fakeAdmin();

    await expect(
      refreshLinkedInAccessToken(admin, config())
    ).rejects.toBeInstanceOf(LinkedInReauthRequiredError);
    expect(updates[0]).toMatchObject({ status: 'error' });
  });

  it('retries once with a refreshed token after a 401', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          access_token: 'new-access',
          expires_in: 5184000,
        }),
        { status: 200 }
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { admin } = fakeAdmin();
    const fn = vi
      .fn<(token: string) => Promise<string>>()
      .mockRejectedValueOnce(new LinkedInApiError('Unauthorized', 401))
      .mockResolvedValueOnce('ok');

    const result = await withValidLinkedInToken(admin, config(), fn);
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenNthCalledWith(1, 'current-access');
    expect(fn).toHaveBeenNthCalledWith(2, 'new-access');
  });
});
