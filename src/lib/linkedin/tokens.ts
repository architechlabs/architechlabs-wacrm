import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import {
  LinkedInApiError,
  refreshAccessToken,
  type LinkedInTokenResponse,
} from './api';

const REFRESH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface LinkedInStoredConfig {
  id: string;
  account_id: string;
  organization_urn: string | null;
  access_token: string | null;
  refresh_token: string | null;
  token_expires_at: string | null;
  refresh_token_expires_at: string | null;
  status: string;
  last_error?: string | null;
  scopes?: string[];
  last_synced_at?: string | null;
  last_analytics_synced_at?: string | null;
}

export class LinkedInReauthRequiredError extends Error {
  readonly status = 401;

  constructor(
    message = 'LinkedIn authorization expired. Please reconnect in Settings → LinkedIn.'
  ) {
    super(message);
    this.name = 'LinkedInReauthRequiredError';
  }
}

async function markConfigError(
  admin: SupabaseClient,
  configId: string,
  message: string
): Promise<void> {
  try {
    await admin
      .from('linkedin_config')
      .update({
        status: 'error',
        last_error: message.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq('id', configId);
  } catch {
    // Best effort — the caller is already throwing a reconnect error.
  }
}

async function persistRefreshedToken(
  admin: SupabaseClient,
  config: LinkedInStoredConfig,
  refreshed: LinkedInTokenResponse
): Promise<void> {
  const now = Date.now();
  const update: Record<string, unknown> = {
    access_token: encrypt(refreshed.accessToken),
    token_expires_at: new Date(now + refreshed.expiresIn * 1000).toISOString(),
    last_error: null,
    updated_at: new Date(now).toISOString(),
  };
  if (refreshed.refreshToken) {
    update.refresh_token = encrypt(refreshed.refreshToken);
  }
  if (refreshed.refreshTokenExpiresIn) {
    update.refresh_token_expires_at = new Date(
      now + refreshed.refreshTokenExpiresIn * 1000
    ).toISOString();
  }
  if (refreshed.scopes.length > 0) {
    update.scopes = refreshed.scopes;
  }

  const { error } = await admin
    .from('linkedin_config')
    .update(update)
    .eq('id', config.id);
  if (error) {
    throw new Error('Could not persist refreshed LinkedIn token');
  }
}

export async function refreshLinkedInAccessToken(
  admin: SupabaseClient,
  config: LinkedInStoredConfig
): Promise<string> {
  if (!config.refresh_token) {
    await markConfigError(
      admin,
      config.id,
      'LinkedIn authorization expired. Please reconnect in Settings → LinkedIn.'
    );
    throw new LinkedInReauthRequiredError();
  }
  if (
    config.refresh_token_expires_at &&
    Date.parse(config.refresh_token_expires_at) <= Date.now()
  ) {
    await markConfigError(
      admin,
      config.id,
      'LinkedIn authorization expired. Please reconnect in Settings → LinkedIn.'
    );
    throw new LinkedInReauthRequiredError();
  }

  try {
    const refreshToken = decrypt(config.refresh_token);
    const refreshed = await refreshAccessToken(refreshToken);
    await persistRefreshedToken(admin, config, refreshed);
    return refreshed.accessToken;
  } catch (err) {
    const detail = err instanceof LinkedInApiError ? ` (${err.status})` : '';
    const message = `LinkedIn authorization expired or was revoked${detail}. Please reconnect in Settings → LinkedIn.`;
    await markConfigError(admin, config.id, message);
    throw new LinkedInReauthRequiredError(message);
  }
}

export async function getValidLinkedInAccessToken(
  admin: SupabaseClient,
  config: LinkedInStoredConfig
): Promise<string> {
  if (!config.access_token) {
    await markConfigError(
      admin,
      config.id,
      'LinkedIn authorization expired. Please reconnect in Settings → LinkedIn.'
    );
    throw new LinkedInReauthRequiredError();
  }

  let accessToken: string;
  try {
    accessToken = decrypt(config.access_token);
  } catch {
    await markConfigError(
      admin,
      config.id,
      'LinkedIn authorization could not be decrypted. Please reconnect in Settings → LinkedIn.'
    );
    throw new LinkedInReauthRequiredError(
      'LinkedIn authorization could not be decrypted. Please reconnect in Settings → LinkedIn.'
    );
  }

  const expiresAt = config.token_expires_at
    ? Date.parse(config.token_expires_at)
    : null;
  if (expiresAt !== null) {
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      return refreshLinkedInAccessToken(admin, config);
    }
    if (remaining <= REFRESH_WINDOW_MS && config.refresh_token) {
      return refreshLinkedInAccessToken(admin, config);
    }
  }

  return accessToken;
}

/**
 * Run a LinkedIn API call with a valid token. A 401 response triggers one
 * refresh attempt and a single retry before the connection is marked for
 * re-authorization.
 */
export async function withValidLinkedInToken<T>(
  admin: SupabaseClient,
  config: LinkedInStoredConfig,
  fn: (accessToken: string) => Promise<T>
): Promise<T> {
  const accessToken = await getValidLinkedInAccessToken(admin, config);
  try {
    return await fn(accessToken);
  } catch (err) {
    if (err instanceof LinkedInApiError && err.status === 401) {
      const refreshed = await refreshLinkedInAccessToken(admin, config);
      return fn(refreshed);
    }
    throw err;
  }
}
