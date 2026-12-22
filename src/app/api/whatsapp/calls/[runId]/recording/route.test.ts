import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  call: null as null | {
    id: string;
    account_id?: string;
    recording_path: string | null;
    recording_mime: string | null;
    export_file_id?: string | null;
  },
  uploads: [] as Array<{ bucket: string; path: string; opts: unknown }>,
  updates: [] as Array<Record<string, unknown>>,
  download: null as null | Blob,
  storageRemoved: [] as string[],
  removeError: null as null | string,
  permissionDenied: false,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcError: null as null | { code?: string; message: string },
  driveDeleted: [] as string[],
  driveError: null as null | Error,
}));

vi.mock('@/lib/auth/account', () => ({
  requirePermission: async () => {
    if (state.permissionDenied) {
      throw Object.assign(new Error('Missing permission'), { status: 403 });
    }
    return {
      supabase: {
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: state.call, error: null }),
              }),
            }),
          }),
        }),
        rpc: async (fn: string, args: Record<string, unknown>) => {
          state.rpcCalls.push({ fn, args });
          return { error: state.rpcError };
        },
      },
      accountId: 'acc-1',
      userId: 'user-1',
    };
  },
  toErrorResponse: (error: { status?: number; message?: string }) =>
    Response.json(
      { error: error.message ?? 'Internal server error' },
      { status: error.status ?? 500 }
    ),
}));

vi.mock('@/lib/recordings/delete-drive-export', () => ({
  deleteDriveExportFile: async (
    _db: unknown,
    params: { accountId: string; fileId: string }
  ) => {
    if (state.driveError) throw state.driveError;
    state.driveDeleted.push(params.fileId);
    return 'deleted';
  },
}));

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _bytes: Uint8Array, opts: unknown) => {
          state.uploads.push({ bucket, path, opts });
          return { error: null };
        },
        download: async () => ({ data: state.download, error: null }),
        remove: async (paths: string[]) => {
          if (state.removeError) {
            return { error: { message: state.removeError } };
          }
          state.storageRemoved.push(...paths.map((p) => `${bucket}:${p}`));
          return { error: null };
        },
      }),
    },
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({
          data: table === 'voice_calls' ? state.call : null,
          error: null,
        }),
        update: (values: Record<string, unknown>) => ({
          eq: () => ({
            eq: async () => {
              state.updates.push(values);
              return { error: null };
            },
          }),
        }),
      };
      return chain;
    },
  }),
}));

import { GoogleDriveError } from '@/lib/recordings/google-drive';
import { DELETE, GET, POST } from './route';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const ctx = { params: Promise.resolve({ runId: RUN_ID }) };

function uploadRequest(file: Blob | null, duration = '42') {
  const form = new FormData();
  if (file) form.append('file', file, 'recording.webm');
  form.append('duration_seconds', duration);
  return new Request(`https://app.test/api/whatsapp/calls/${RUN_ID}/recording`, {
    method: 'POST',
    body: form,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.call = { id: RUN_ID, recording_path: null, recording_mime: null };
  state.uploads = [];
  state.updates = [];
  state.download = null;
  state.storageRemoved = [];
  state.removeError = null;
  state.permissionDenied = false;
  state.rpcCalls = [];
  state.rpcError = null;
  state.driveDeleted = [];
  state.driveError = null;
});

describe('POST /api/whatsapp/calls/[runId]/recording', () => {
  it('stores the audio and records metadata on the call row', async () => {
    const file = new Blob([new Uint8Array([1, 2, 3, 4, 5])], {
      type: 'audio/webm;codecs=opus',
    });
    const res = await POST(uploadRequest(file), ctx);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      ok: boolean;
      recording_path: string;
    };
    expect(payload.recording_path).toBe(`account-acc-1/${RUN_ID}.webm`);
    expect(state.uploads).toHaveLength(1);
    expect(state.uploads[0].bucket).toBe('call-recordings');
    expect(state.uploads[0].path).toBe(`account-acc-1/${RUN_ID}.webm`);
    expect((state.uploads[0].opts as { contentType: string }).contentType).toBe(
      'audio/webm'
    );
    expect(state.updates[0]).toMatchObject({
      recording_path: `account-acc-1/${RUN_ID}.webm`,
      recording_mime: 'audio/webm',
      recording_size_bytes: 5,
      recording_duration_seconds: 42,
      recorded_by_user_id: 'user-1',
    });
  });

  it('rejects a non-audio upload', async () => {
    const file = new Blob([new Uint8Array([1])], { type: 'application/pdf' });
    const res = await POST(uploadRequest(file), ctx);
    expect(res.status).toBe(415);
    expect(state.uploads).toHaveLength(0);
  });

  it('returns 404 when the call is not visible', async () => {
    state.call = null;
    const file = new Blob([new Uint8Array([1])], { type: 'audio/webm' });
    const res = await POST(uploadRequest(file), ctx);
    expect(res.status).toBe(404);
  });
});

describe('GET /api/whatsapp/calls/[runId]/recording', () => {
  beforeEach(() => {
    state.call = {
      id: RUN_ID,
      recording_path: `account-acc-1/${RUN_ID}.webm`,
      recording_mime: 'audio/webm',
    };
    state.download = new Blob([new Uint8Array([10, 20, 30, 40])], {
      type: 'audio/webm',
    });
  });

  it('streams the recording with its content type', async () => {
    const res = await GET(
      new Request(`https://app.test/api/whatsapp/calls/${RUN_ID}/recording`),
      ctx
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/webm');
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([
      10, 20, 30, 40,
    ]);
  });

  it('supports a byte range request', async () => {
    const res = await GET(
      new Request(`https://app.test/api/whatsapp/calls/${RUN_ID}/recording`, {
        headers: { range: 'bytes=1-2' },
      }),
      ctx
    );
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 1-2/4');
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([
      20, 30,
    ]);
  });

  it('returns 404 when the call has no recording', async () => {
    state.call = { id: RUN_ID, recording_path: null, recording_mime: null };
    const res = await GET(
      new Request(`https://app.test/api/whatsapp/calls/${RUN_ID}/recording`),
      ctx
    );
    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/whatsapp/calls/[runId]/recording', () => {
  beforeEach(() => {
    state.call = {
      id: RUN_ID,
      account_id: 'acc-1',
      recording_path: `account-acc-1/${RUN_ID}.webm`,
      recording_mime: 'audio/webm',
      export_file_id: null,
    };
  });

  function deleteRequest() {
    return new Request(
      `https://app.test/api/whatsapp/calls/${RUN_ID}/recording`,
      { method: 'DELETE' }
    );
  }

  it('removes the storage file and clears metadata through the RPC', async () => {
    const res = await DELETE(deleteRequest(), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(state.storageRemoved).toEqual([
      `call-recordings:account-acc-1/${RUN_ID}.webm`,
    ]);
    expect(state.rpcCalls).toEqual([
      { fn: 'delete_call_recording', args: { p_run_id: RUN_ID } },
    ]);
    expect(state.driveDeleted).toEqual([]);
  });

  it('deletes the Google Drive copy before clearing metadata', async () => {
    state.call = {
      ...state.call!,
      export_file_id: 'drive-file-1',
    };
    const res = await DELETE(deleteRequest(), ctx);
    expect(res.status).toBe(200);
    expect(state.driveDeleted).toEqual(['drive-file-1']);
    expect(state.storageRemoved).toHaveLength(1);
    expect(state.rpcCalls).toHaveLength(1);
  });

  it('returns 404 when the recording does not exist', async () => {
    state.call = { id: RUN_ID, recording_path: null, recording_mime: null };
    const res = await DELETE(deleteRequest(), ctx);
    expect(res.status).toBe(404);
    expect(state.storageRemoved).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('aborts without deleting local data when Drive deletion fails', async () => {
    state.call = { ...state.call!, export_file_id: 'drive-file-1' };
    state.driveError = new GoogleDriveError('Drive delete failed', {
      code: 'delete_failed',
    });
    const res = await DELETE(deleteRequest(), ctx);
    expect(res.status).toBe(502);
    expect(state.storageRemoved).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('reports a disconnected Drive connection when a Drive copy exists', async () => {
    state.call = { ...state.call!, export_file_id: 'drive-file-1' };
    state.driveError = new GoogleDriveError('Google Drive is not connected', {
      code: 'not_connected',
    });
    const res = await DELETE(deleteRequest(), ctx);
    expect(res.status).toBe(409);
    expect(state.storageRemoved).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('leaves metadata intact when the storage removal fails', async () => {
    state.removeError = 'storage unavailable';
    const res = await DELETE(deleteRequest(), ctx);
    expect(res.status).toBe(500);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('maps RPC errors to 403 and 404', async () => {
    state.rpcError = { code: '42501', message: 'Permission denied' };
    expect((await DELETE(deleteRequest(), ctx)).status).toBe(403);

    state.rpcError = { code: 'P0002', message: 'Recording not found' };
    expect((await DELETE(deleteRequest(), ctx)).status).toBe(404);
  });

  it('rejects callers without the delete permission', async () => {
    state.permissionDenied = true;
    const res = await DELETE(deleteRequest(), ctx);
    expect(res.status).toBe(403);
    expect(state.storageRemoved).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('rejects an invalid call id', async () => {
    const res = await DELETE(deleteRequest(), {
      params: Promise.resolve({ runId: 'not-a-uuid' }),
    });
    expect(res.status).toBe(400);
  });
});
