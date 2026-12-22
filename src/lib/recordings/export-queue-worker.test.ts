import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const drive = vi.hoisted(() => ({
  decryptDriveTokens: vi.fn(),
  encryptDriveTokens: vi.fn(() => 'encrypted-tokens'),
  refreshDriveAccessToken: vi.fn(),
  uploadToDrive: vi.fn(),
  recordingFileName: vi.fn(() => 'Call recording - 919999999999 - 2026-12-21 14-20.webm'),
}));

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => holder.db,
}));

vi.mock('./google-drive', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./google-drive')>();
  return {
    ...actual,
    decryptDriveTokens: drive.decryptDriveTokens,
    encryptDriveTokens: drive.encryptDriveTokens,
    refreshDriveAccessToken: drive.refreshDriveAccessToken,
    uploadToDrive: drive.uploadToDrive,
    recordingFileName: drive.recordingFileName,
  };
});

import {
  exportRecordingToDrive,
  processRecordingExportQueue,
} from './export-queue-worker';

interface State {
  row: Record<string, unknown> | null;
  dest: Record<string, unknown> | null;
  blob: Blob | null;
  updates: Array<{ table: string; values: Record<string, unknown> }>;
}

function makeDb(state: State) {
  const from = (table: string) => {
    let mode: 'select' | 'update' = 'select';
    let values: Record<string, unknown> = {};
    const selectResult = () => {
      if (table === 'voice_calls') return { data: state.row, error: null };
      if (table === 'recording_destinations') return { data: state.dest, error: null };
      return { data: null, error: null };
    };
    const node: Record<string, unknown> = {};
    const proxy: unknown = new Proxy(node, {
      get(_target, prop) {
        if (prop === 'select') return () => proxy;
        if (prop === 'update')
          return (next: Record<string, unknown>) => {
            mode = 'update';
            values = next;
            return proxy;
          };
        if (prop === 'eq') return () => proxy;
        if (prop === 'maybeSingle')
          return async () => (mode === 'select' ? selectResult() : { error: null });
        if (prop === 'then')
          return (resolve: (value: unknown) => void) => {
            if (mode === 'update') {
              state.updates.push({ table, values });
              resolve({ error: null });
            } else {
              resolve(selectResult());
            }
          };
        return () => proxy;
      },
    });
    return proxy;
  };
  return {
    from,
    storage: {
      from: () => ({
        download: async () =>
          state.blob
            ? { data: state.blob, error: null }
            : { data: null, error: { message: 'not found' } },
      }),
    },
  } as unknown as SupabaseClient;
}

const ROW = {
  id: 'run-1',
  account_id: 'acc-1',
  direction: 'outbound',
  from_number: '+917428996006',
  to_number: '+919999999999',
  created_at: '2026-12-21T14:20:33.000Z',
  recording_path: 'account-acc-1/run-1.webm',
  recording_mime: 'audio/webm',
};

const DEST = {
  id: 'dest-1',
  status: 'connected',
  config: { folder_id: 'folder-1' },
  credentials: 'encrypted',
};

function freshState(overrides: Partial<State> = {}): State {
  return {
    row: ROW,
    dest: DEST,
    blob: new Blob([new Uint8Array([1, 2, 3])]),
    updates: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  drive.decryptDriveTokens.mockReturnValue({
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt: Date.now() + 3600_000,
  });
  drive.uploadToDrive.mockResolvedValue({
    id: 'file-1',
    webViewLink: 'https://drive.google.com/file/d/file-1/view',
  });
});

describe('exportRecordingToDrive', () => {
  it('uploads the recording and marks the call synced', async () => {
    const state = freshState();
    const result = await exportRecordingToDrive(makeDb(state), {
      runId: 'run-1',
      accountId: 'acc-1',
    });
    expect(result).toBe('synced');
    expect(drive.uploadToDrive).toHaveBeenCalledWith(
      'access-1',
      'folder-1',
      expect.objectContaining({ mimeType: 'audio/webm' })
    );
    const callUpdate = state.updates.find((u) => u.table === 'voice_calls');
    expect(callUpdate?.values).toMatchObject({
      export_status: 'synced',
      export_file_id: 'file-1',
      export_url: 'https://drive.google.com/file/d/file-1/view',
    });
    const destUpdate = state.updates.find(
      (u) => u.table === 'recording_destinations'
    );
    expect(destUpdate?.values.last_export_at).toBeTruthy();
  });

  it('skips when there is no connected destination', async () => {
    const state = freshState({ dest: null });
    await expect(
      exportRecordingToDrive(makeDb(state), { runId: 'run-1', accountId: 'acc-1' })
    ).resolves.toBe('skipped');
    expect(drive.uploadToDrive).not.toHaveBeenCalled();
  });

  it('refreshes an expired access token before uploading', async () => {
    const state = freshState();
    drive.decryptDriveTokens.mockReturnValue({
      accessToken: 'old-access',
      refreshToken: 'refresh-1',
      expiresAt: Date.now() - 1000,
    });
    drive.refreshDriveAccessToken.mockResolvedValue({
      accessToken: 'new-access',
      expiresAt: Date.now() + 3600_000,
    });
    const result = await exportRecordingToDrive(makeDb(state), {
      runId: 'run-1',
      accountId: 'acc-1',
    });
    expect(result).toBe('synced');
    expect(drive.refreshDriveAccessToken).toHaveBeenCalledWith('refresh-1');
    expect(drive.uploadToDrive).toHaveBeenCalledWith(
      'new-access',
      'folder-1',
      expect.anything()
    );
  });
});

describe('processRecordingExportQueue', () => {
  function message(attempts = 1) {
    return {
      body: { runId: 'run-1', accountId: 'acc-1' },
      attempts,
      ack: vi.fn(),
      retry: vi.fn(),
    };
  }

  it('acks after a successful export', async () => {
    const state = freshState();
    holder.db = makeDb(state);
    const msg = message();
    await processRecordingExportQueue(
      { messages: [msg] },
      { NEXT_PUBLIC_SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'k' }
    );
    expect(msg.ack).toHaveBeenCalled();
    expect(msg.retry).not.toHaveBeenCalled();
  });

  it('retries transient failures and marks failed after the last attempt', async () => {
    drive.uploadToDrive.mockRejectedValue(new Error('drive down'));

    const retryState = freshState();
    holder.db = makeDb(retryState);
    const retryMsg = message(1);
    await processRecordingExportQueue(
      { messages: [retryMsg] },
      { NEXT_PUBLIC_SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'k' }
    );
    expect(retryMsg.retry).toHaveBeenCalled();
    expect(retryMsg.ack).not.toHaveBeenCalled();

    const finalState = freshState();
    holder.db = makeDb(finalState);
    const finalMsg = message(5);
    await processRecordingExportQueue(
      { messages: [finalMsg] },
      { NEXT_PUBLIC_SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'k' }
    );
    expect(finalMsg.ack).toHaveBeenCalled();
    expect(finalMsg.retry).not.toHaveBeenCalled();
    const failedUpdate = finalState.updates.find((u) => u.table === 'voice_calls');
    expect(failedUpdate?.values).toMatchObject({ export_status: 'failed' });
  });

  it('marks the destination errored and acks on invalid_grant', async () => {
    const { GoogleDriveError } = await import('./google-drive');
    drive.uploadToDrive.mockRejectedValue(
      new GoogleDriveError('Token has been revoked', { invalidGrant: true })
    );
    const state = freshState();
    holder.db = makeDb(state);
    const msg = message(1);
    await processRecordingExportQueue(
      { messages: [msg] },
      { NEXT_PUBLIC_SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'k' }
    );
    expect(msg.ack).toHaveBeenCalled();
    expect(msg.retry).not.toHaveBeenCalled();
    const destUpdate = state.updates.find(
      (u) => u.table === 'recording_destinations'
    );
    expect(destUpdate?.values).toMatchObject({ status: 'error' });
  });
});
