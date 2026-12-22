import type { SupabaseClient } from '@supabase/supabase-js';
import {
  GoogleDriveError,
  decryptDriveTokens,
  deleteDriveFile,
  encryptDriveTokens,
  refreshDriveAccessToken,
} from './google-drive';

/**
 * Delete the organization's exported Google Drive copy of a recording.
 * Refreshes and persists the Drive token when needed. A 404 from Drive is
 * treated as already deleted.
 */
export async function deleteDriveExportFile(
  db: SupabaseClient,
  params: { accountId: string; fileId: string }
): Promise<'deleted' | 'missing'> {
  const { data: dest } = await db
    .from('recording_destinations')
    .select('id, status, credentials')
    .eq('account_id', params.accountId)
    .eq('provider', 'google_drive')
    .maybeSingle();

  if (!dest) {
    throw new GoogleDriveError('Google Drive is not connected', {
      code: 'not_connected',
    });
  }

  const tokens = decryptDriveTokens(
    (dest as { credentials?: string | null }).credentials ?? null
  );
  if (!tokens) {
    throw new GoogleDriveError('Google Drive connection is invalid', {
      code: 'invalid_credentials',
      invalidGrant: true,
    });
  }

  const persistTokens = async () => {
    await db
      .from('recording_destinations')
      .update({
        credentials: encryptDriveTokens(tokens),
        updated_at: new Date().toISOString(),
      })
      .eq('id', (dest as { id: string }).id);
  };

  let accessToken = tokens.accessToken;
  if (tokens.expiresAt <= Date.now() + 60_000) {
    const refreshed = await refreshDriveAccessToken(tokens.refreshToken);
    accessToken = refreshed.accessToken;
    tokens.accessToken = refreshed.accessToken;
    tokens.expiresAt = refreshed.expiresAt;
    await persistTokens();
  }

  try {
    return await deleteDriveFile(accessToken, params.fileId);
  } catch (err) {
    if (err instanceof GoogleDriveError && err.code === 'unauthorized') {
      const refreshed = await refreshDriveAccessToken(tokens.refreshToken);
      tokens.accessToken = refreshed.accessToken;
      tokens.expiresAt = refreshed.expiresAt;
      await persistTokens();
      return deleteDriveFile(refreshed.accessToken, params.fileId);
    }
    throw err;
  }
}
