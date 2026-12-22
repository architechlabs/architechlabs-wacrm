import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  call: null as null | {
    id: string;
    recording_path: string | null;
    recording_mime: string | null;
  },
  uploads: [] as Array<{ bucket: string; path: string; opts: unknown }>,
  updates: [] as Array<Record<string, unknown>>,
  download: null as null | Blob,
}));

vi.mock('@/lib/auth/account', () => ({
  requirePermission: async () => ({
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
    },
    accountId: 'acc-1',
    userId: 'user-1',
  }),
  toErrorResponse: (error: { status?: number; message?: string }) =>
    Response.json(
      { error: error.message ?? 'Internal server error' },
      { status: error.status ?? 500 }
    ),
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
      }),
    },
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: null, error: null }),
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

import { GET, POST } from './route';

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
