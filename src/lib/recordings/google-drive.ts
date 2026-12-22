// Google Drive OAuth + upload helpers for the recording export.
//
// Each organization connects its own Google account (drive.file scope —
// only files the app creates are accessible). The app creates a
// "WhatsApp Call Recordings" folder in the connecting admin's Drive and
// uploads every saved recording into it.

import { encrypt, decrypt } from '@/lib/whatsapp/encryption';

export const DRIVE_FOLDER_NAME = 'WhatsApp Call Recordings';

export const GOOGLE_DRIVE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/drive.file',
];

export interface GoogleDriveTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds when the access token expires. */
  expiresAt: number;
}

export interface GoogleDriveConfig {
  folder_id?: string;
  folder_name?: string;
  account_email?: string;
}

export interface GoogleDriveDestination {
  id: string;
  account_id: string;
  provider: 'google_drive';
  status: 'connected' | 'error' | 'disabled';
  config: GoogleDriveConfig | null;
  credentials: string | null;
  last_error?: string | null;
  last_export_at?: string | null;
}

export class GoogleDriveError extends Error {
  readonly code: string;
  readonly invalidGrant: boolean;

  constructor(message: string, opts: { code?: string; invalidGrant?: boolean } = {}) {
    super(message);
    this.name = 'GoogleDriveError';
    this.code = opts.code ?? 'google_drive_error';
    this.invalidGrant = opts.invalidGrant ?? false;
  }
}

export function googleDriveCredentials(): {
  clientId: string;
  clientSecret: string;
} | null {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function buildDriveAuthUrl({
  redirectUri,
  state,
}: {
  redirectUri: string;
  state: string;
}): string {
  const creds = googleDriveCredentials();
  if (!creds) {
    throw new GoogleDriveError('Google Drive is not configured', {
      code: 'not_configured',
    });
  }
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_DRIVE_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

export async function exchangeDriveCode({
  code,
  redirectUri,
}: {
  code: string;
  redirectUri: string;
}): Promise<GoogleDriveTokens> {
  const creds = googleDriveCredentials();
  if (!creds) {
    throw new GoogleDriveError('Google Drive is not configured', {
      code: 'not_configured',
    });
  }
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as GoogleTokenResponse;
  if (!res.ok || !data.access_token || !data.refresh_token) {
    throw new GoogleDriveError(
      data.error_description || data.error || 'Google authorization failed',
      { code: data.error || 'token_exchange_failed', invalidGrant: data.error === 'invalid_grant' }
    );
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
}

export async function refreshDriveAccessToken(
  refreshToken: string
): Promise<{ accessToken: string; expiresAt: number }> {
  const creds = googleDriveCredentials();
  if (!creds) {
    throw new GoogleDriveError('Google Drive is not configured', {
      code: 'not_configured',
    });
  }
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      grant_type: 'refresh_token',
    }).toString(),
  });
  const data = (await res.json().catch(() => ({}))) as GoogleTokenResponse;
  if (!res.ok || !data.access_token) {
    throw new GoogleDriveError(
      data.error_description || data.error || 'Google Drive token refresh failed',
      {
        code: data.error || 'refresh_failed',
        invalidGrant: data.error === 'invalid_grant',
      }
    );
  }
  return {
    accessToken: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
}

export async function fetchGoogleAccountEmail(
  accessToken: string
): Promise<string | null> {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return null;
  const data = (await res.json().catch(() => ({}))) as { email?: unknown };
  return typeof data.email === 'string' ? data.email : null;
}

export async function ensureDriveFolder(
  accessToken: string,
  name = DRIVE_FOLDER_NAME
): Promise<{ id: string; name: string }> {
  const q = encodeURIComponent(
    `name='${name.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const list = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive&pageSize=1`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  const listData = (await list.json().catch(() => ({}))) as {
    files?: Array<{ id?: string; name?: string }>;
  };
  const existing = list.ok ? listData.files?.[0] : undefined;
  if (existing?.id) {
    return { id: existing.id, name: existing.name || name };
  }
  const create = await fetch(
    'https://www.googleapis.com/drive/v3/files?fields=id,name',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    }
  );
  const created = (await create.json().catch(() => ({}))) as {
    id?: string;
    name?: string;
    error?: { message?: string };
  };
  if (!create.ok || !created.id) {
    throw new GoogleDriveError(
      created.error?.message || 'Could not create the Drive folder',
      { code: 'folder_failed' }
    );
  }
  return { id: created.id, name: created.name || name };
}

export async function uploadToDrive(
  accessToken: string,
  folderId: string,
  file: { name: string; mimeType: string; bytes: Uint8Array }
): Promise<{ id: string; webViewLink: string }> {
  const boundary = `wacrm${crypto.randomUUID().replace(/-/g, '')}`;
  const metadata = JSON.stringify({ name: file.name, parents: [folderId] });
  const encoder = new TextEncoder();
  const head = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${file.mimeType}\r\n\r\n`
  );
  const tail = encoder.encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(head.length + file.bytes.length + tail.length);
  body.set(head, 0);
  body.set(file.bytes, head.length);
  body.set(tail, head.length + file.bytes.length);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    webViewLink?: string;
    error?: { message?: string };
  };
  if (!res.ok || !data.id) {
    throw new GoogleDriveError(
      data.error?.message || 'Google Drive upload failed',
      { code: res.status === 401 ? 'unauthorized' : 'upload_failed' }
    );
  }
  return {
    id: data.id,
    webViewLink:
      data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`,
  };
}

export async function deleteDriveFile(
  accessToken: string,
  fileId: string
): Promise<'deleted' | 'missing'> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (res.status === 404) return 'missing';
  if (res.ok) return 'deleted';
  const data = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
  };
  throw new GoogleDriveError(
    data.error?.message || 'Google Drive delete failed',
    { code: res.status === 401 ? 'unauthorized' : 'delete_failed' }
  );
}

export function driveFileExtension(mime: string | null | undefined): string {
  const value = (mime ?? '').toLowerCase();
  if (value.includes('mp4')) return 'm4a';
  if (value.includes('ogg')) return 'ogg';
  if (value.includes('mpeg')) return 'mp3';
  if (value.includes('wav')) return 'wav';
  return 'webm';
}

export function recordingFileName({
  number,
  createdAt,
  mime,
}: {
  number: string | null | undefined;
  createdAt: string;
  mime: string | null | undefined;
}): string {
  const safeNumber =
    (number ?? '').replace(/[^0-9+]/g, '').slice(0, 20) || 'unknown';
  const stamp = createdAt
    .replace('T', ' ')
    .replace(/[:.]/g, '-')
    .slice(0, 16);
  return `Call recording - ${safeNumber} - ${stamp}.${driveFileExtension(mime)}`;
}

export function encryptDriveTokens(tokens: GoogleDriveTokens): string {
  return encrypt(JSON.stringify(tokens));
}

export function decryptDriveTokens(
  credentials: string | null
): GoogleDriveTokens | null {
  if (!credentials) return null;
  try {
    const parsed = JSON.parse(decrypt(credentials)) as Partial<GoogleDriveTokens>;
    if (
      typeof parsed.accessToken !== 'string' ||
      typeof parsed.refreshToken !== 'string' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return null;
    }
    return parsed as GoogleDriveTokens;
  } catch {
    return null;
  }
}
