import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  GoogleDriveError,
  decryptDriveTokens,
  encryptDriveTokens,
  recordingFileName,
  refreshDriveAccessToken,
  uploadToDrive,
} from './google-drive';

export interface RecordingExportEnv {
  NEXT_PUBLIC_SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  RECORDING_EXPORT_QUEUE?: { send: (body: unknown) => Promise<void> };
}

export interface RecordingExportJob {
  runId: string;
  accountId: string;
}

export interface RecordingExportQueueMessage {
  body: unknown;
  attempts?: number;
  ack: () => void;
  retry: (opts?: { delaySeconds?: number }) => void;
}

const MAX_ATTEMPTS = 5;

function parseJob(body: unknown): RecordingExportJob | null {
  if (!body || typeof body !== 'object') return null;
  const { runId, accountId } = body as Record<string, unknown>;
  if (typeof runId !== 'string' || typeof accountId !== 'string') return null;
  return { runId, accountId };
}

async function markFailed(
  db: SupabaseClient,
  job: RecordingExportJob,
  message: string
) {
  await db
    .from('voice_calls')
    .update({
      export_status: 'failed',
      export_provider: 'google_drive',
      export_error: message.slice(0, 300),
      updated_at: new Date().toISOString(),
    })
    .eq('id', job.runId)
    .eq('account_id', job.accountId);
}

async function markDestinationError(
  db: SupabaseClient,
  accountId: string,
  message: string
) {
  await db
    .from('recording_destinations')
    .update({
      status: 'error',
      last_error: message.slice(0, 300),
      updated_at: new Date().toISOString(),
    })
    .eq('account_id', accountId)
    .eq('provider', 'google_drive');
}

export async function exportRecordingToDrive(
  db: SupabaseClient,
  job: RecordingExportJob
): Promise<'synced' | 'skipped'> {
  const { data: row } = await db
    .from('voice_calls')
    .select(
      'id, account_id, direction, from_number, to_number, created_at, recording_path, recording_mime'
    )
    .eq('id', job.runId)
    .eq('account_id', job.accountId)
    .maybeSingle();
  if (!row?.recording_path) {
    return 'skipped';
  }

  const { data: dest } = await db
    .from('recording_destinations')
    .select('id, status, config, credentials')
    .eq('account_id', job.accountId)
    .eq('provider', 'google_drive')
    .maybeSingle();
  if (!dest || dest.status === 'disabled') {
    return 'skipped';
  }

  const config = (dest.config ?? {}) as { folder_id?: string };
  if (!config.folder_id) {
    throw new GoogleDriveError('Google Drive folder is missing', {
      code: 'folder_missing',
    });
  }

  const tokens = decryptDriveTokens(dest.credentials as string | null);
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
      .eq('id', dest.id);
  };

  let accessToken = tokens.accessToken;
  if (tokens.expiresAt <= Date.now() + 60_000) {
    const refreshed = await refreshDriveAccessToken(tokens.refreshToken);
    accessToken = refreshed.accessToken;
    tokens.accessToken = refreshed.accessToken;
    tokens.expiresAt = refreshed.expiresAt;
    await persistTokens();
  }

  const { data: blob, error: downloadError } = await db.storage
    .from('call-recordings')
    .download(row.recording_path);
  if (downloadError || !blob) {
    throw new GoogleDriveError('Recording file is missing', {
      code: 'recording_missing',
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const number =
    row.direction === 'inbound' ? row.from_number : row.to_number;
  const name = recordingFileName({
    number,
    createdAt: row.created_at,
    mime: row.recording_mime,
  });
  const mimeType = row.recording_mime || 'audio/webm';

  let uploaded: { id: string; webViewLink: string };
  try {
    uploaded = await uploadToDrive(accessToken, config.folder_id, {
      name,
      mimeType,
      bytes,
    });
  } catch (err) {
    // Access tokens can be revoked or expire early — refresh once and retry.
    if (err instanceof GoogleDriveError && err.code === 'unauthorized') {
      const refreshed = await refreshDriveAccessToken(tokens.refreshToken);
      tokens.accessToken = refreshed.accessToken;
      tokens.expiresAt = refreshed.expiresAt;
      await persistTokens();
      uploaded = await uploadToDrive(refreshed.accessToken, config.folder_id, {
        name,
        mimeType,
        bytes,
      });
    } else {
      throw err;
    }
  }

  const now = new Date().toISOString();
  await db
    .from('voice_calls')
    .update({
      export_status: 'synced',
      export_provider: 'google_drive',
      export_file_id: uploaded.id,
      export_url: uploaded.webViewLink,
      export_error: null,
      exported_at: now,
      updated_at: now,
    })
    .eq('id', job.runId)
    .eq('account_id', job.accountId);
  await db
    .from('recording_destinations')
    .update({
      last_export_at: now,
      last_error: null,
      status: 'connected',
      updated_at: now,
    })
    .eq('id', dest.id);

  return 'synced';
}

export async function processRecordingExportQueue(
  batch: { messages: RecordingExportQueueMessage[] },
  env: RecordingExportEnv
) {
  const db = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY
  );
  for (const message of batch.messages) {
    const job = parseJob(message.body);
    if (!job) {
      message.ack();
      continue;
    }
    try {
      const result = await exportRecordingToDrive(db, job);
      if (result === 'skipped') {
        await db
          .from('voice_calls')
          .update({ export_status: null })
          .eq('id', job.runId)
          .eq('account_id', job.accountId);
      }
      message.ack();
    } catch (err) {
      const text = err instanceof Error ? err.message : 'Export failed';
      if (err instanceof GoogleDriveError && err.invalidGrant) {
        await markDestinationError(db, job.accountId, text);
        await markFailed(db, job, text);
        message.ack();
      } else if ((message.attempts ?? 1) >= MAX_ATTEMPTS) {
        await markFailed(db, job, text);
        message.ack();
      } else {
        message.retry({ delaySeconds: 30 * (message.attempts ?? 1) });
      }
    }
  }
}

/**
 * Safety net for rows stuck in `pending` (e.g. a missed enqueue) — the
 * scheduled cron re-enqueues them every run until the worker processes them.
 */
export async function sweepPendingRecordingExports(
  env: RecordingExportEnv
) {
  const queue = env.RECORDING_EXPORT_QUEUE;
  if (!queue) return;
  const db = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY
  );
  const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data } = await db
    .from('voice_calls')
    .select('id, account_id')
    .eq('export_status', 'pending')
    .not('recording_path', 'is', null)
    .lt('updated_at', cutoff)
    .limit(20);
  for (const row of data ?? []) {
    await queue.send({ runId: row.id, accountId: row.account_id });
  }
}
