import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { deleteDriveExportFile } from '@/lib/recordings/delete-drive-export';
import { enqueueRecordingExport } from '@/lib/recordings/export-queue';
import { GoogleDriveError } from '@/lib/recordings/google-drive';

const BUCKET = 'call-recordings';
const MAX_RECORDING_BYTES = 100 * 1024 * 1024;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MIME_EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mpeg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};

function recordingExtension(mime: string): string | null {
  const base = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  return MIME_EXT[base] ?? null;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string }> }
) {
  try {
    const { supabase, accountId, userId } =
      await requirePermission('calls.recordings');
    const { runId } = await context.params;
    if (!UUID_RE.test(runId)) {
      return NextResponse.json({ error: 'Invalid call id' }, { status: 400 });
    }

    // RLS visibility: the caller must be able to see the call row.
    const { data: call, error: callErr } = await supabase
      .from('voice_calls')
      .select('id')
      .eq('id', runId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (callErr || !call) {
      return NextResponse.json({ error: 'Call not found' }, { status: 404 });
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json(
        { error: 'Invalid form data' },
        { status: 400 }
      );
    }
    const file = form.get('file');
    if (!(file instanceof Blob) || file.size === 0) {
      return NextResponse.json(
        { error: 'Recording file is required' },
        { status: 400 }
      );
    }
    if (file.size > MAX_RECORDING_BYTES) {
      return NextResponse.json(
        { error: 'Recording is too large' },
        { status: 413 }
      );
    }
    const mime = (file.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
    const ext = recordingExtension(mime);
    if (!ext) {
      return NextResponse.json(
        { error: 'Unsupported audio format' },
        { status: 415 }
      );
    }
    const rawDuration = Number(form.get('duration_seconds'));
    const durationSeconds =
      Number.isFinite(rawDuration) && rawDuration >= 0
        ? Math.round(rawDuration)
        : null;

    const path = `account-${accountId}/${runId}.${ext}`;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const admin = supabaseAdmin();
    const { error: upErr } = await admin.storage
      .from(BUCKET)
      .upload(path, bytes, {
        contentType: mime,
        upsert: true,
        cacheControl: '3600',
      });
    if (upErr) {
      console.error('[call-recording] upload failed:', upErr.message);
      return NextResponse.json(
        { error: 'Could not store the recording' },
        { status: 500 }
      );
    }

    const now = new Date().toISOString();
    const { error: updErr } = await admin
      .from('voice_calls')
      .update({
        recording_path: path,
        recording_mime: mime,
        recording_size_bytes: bytes.byteLength,
        recording_duration_seconds: durationSeconds,
        recorded_by_user_id: userId,
        recorded_at: now,
        updated_at: now,
      })
      .eq('id', runId)
      .eq('account_id', accountId);
    if (updErr) {
      console.error('[call-recording] metadata update failed:', updErr.message);
      return NextResponse.json(
        { error: 'Could not save the recording metadata' },
        { status: 500 }
      );
    }

    // Auto-export to the organization's Google Drive when connected. Best
    // effort — a missing queue binding leaves the row pending for the
    // worker sweep to retry.
    try {
      const { data: destination } = await admin
        .from('recording_destinations')
        .select('id')
        .eq('account_id', accountId)
        .eq('provider', 'google_drive')
        .eq('status', 'connected')
        .maybeSingle();
      if (destination) {
        await admin
          .from('voice_calls')
          .update({
            export_status: 'pending',
            export_provider: 'google_drive',
            export_error: null,
          })
          .eq('id', runId)
          .eq('account_id', accountId);
        await enqueueRecordingExport({ runId, accountId });
      }
    } catch (exportErr) {
      console.warn('[call-recording] drive export enqueue failed:', exportErr);
    }

    return NextResponse.json({ ok: true, recording_path: path });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ runId: string }> }
) {
  try {
    const { supabase, accountId, userId } = await requirePermission(
      'calls.delete_recordings'
    );
    const limit = checkRateLimit(
      `recording-delete:${userId}`,
      RATE_LIMITS.adminAction
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { runId } = await context.params;
    if (!UUID_RE.test(runId)) {
      return NextResponse.json({ error: 'Invalid call id' }, { status: 400 });
    }

    const admin = supabaseAdmin();
    const { data: call, error: callErr } = await admin
      .from('voice_calls')
      .select('id, account_id, recording_path, export_file_id')
      .eq('id', runId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (callErr) {
      console.error('[call-recording] lookup failed:', callErr.message);
      return NextResponse.json(
        { error: 'Could not load the recording' },
        { status: 500 }
      );
    }
    if (!call?.recording_path) {
      return NextResponse.json(
        { error: 'Recording not found' },
        { status: 404 }
      );
    }

    if (call.export_file_id) {
      try {
        await deleteDriveExportFile(admin, {
          accountId,
          fileId: call.export_file_id,
        });
      } catch (err) {
        if (err instanceof GoogleDriveError) {
          const status =
            err.code === 'not_connected' || err.code === 'invalid_credentials'
              ? 409
              : 502;
          return NextResponse.json({ error: err.message }, { status });
        }
        throw err;
      }
    }

    const { error: removeErr } = await admin.storage
      .from(BUCKET)
      .remove([call.recording_path]);
    if (removeErr) {
      console.error('[call-recording] storage delete failed:', removeErr.message);
      return NextResponse.json(
        { error: 'Could not delete the recording file' },
        { status: 500 }
      );
    }

    const { error: rpcErr } = await supabase.rpc('delete_call_recording', {
      p_run_id: runId,
    });
    if (rpcErr) {
      if (rpcErr.code === '42501') {
        return NextResponse.json(
          { error: rpcErr.message || 'Permission denied' },
          { status: 403 }
        );
      }
      if (rpcErr.code === 'P0002') {
        return NextResponse.json(
          { error: 'Recording not found' },
          { status: 404 }
        );
      }
      console.error('[call-recording] metadata delete failed:', rpcErr.message);
      return NextResponse.json(
        { error: 'Could not clear the recording metadata' },
        { status: 500 }
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string }> }
) {
  try {
    const { supabase, accountId } = await requirePermission('calls.recordings');
    const { runId } = await context.params;
    if (!UUID_RE.test(runId)) {
      return NextResponse.json({ error: 'Invalid call id' }, { status: 400 });
    }

    const { data: call, error } = await supabase
      .from('voice_calls')
      .select('id, recording_path, recording_mime')
      .eq('id', runId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (error || !call?.recording_path) {
      return NextResponse.json(
        { error: 'Recording not found' },
        { status: 404 }
      );
    }

    const admin = supabaseAdmin();
    const { data: blob, error: dlErr } = await admin.storage
      .from(BUCKET)
      .download(call.recording_path);
    if (dlErr || !blob) {
      return NextResponse.json(
        { error: 'Recording not found' },
        { status: 404 }
      );
    }

    const total = blob.size;
    const headers: Record<string, string> = {
      'Content-Type': call.recording_mime || 'audio/webm',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    };

    const range = request.headers.get('range');
    const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
    if (match && (match[1] !== '' || match[2] !== '')) {
      let start: number;
      let end: number;
      if (match[1] === '') {
        // Suffix range: last N bytes.
        const suffix = Number(match[2]);
        start = Math.max(0, total - suffix);
        end = total - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? total - 1 : Number(match[2]);
      }
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start > end ||
        start >= total
      ) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${total}` },
        });
      }
      end = Math.min(end, total - 1);
      const slice = new Uint8Array(await blob.slice(start, end + 1).arrayBuffer());
      return new Response(slice, {
        status: 206,
        headers: {
          ...headers,
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(slice.byteLength),
        },
      });
    }

    const bytes = new Uint8Array(await blob.arrayBuffer());
    return new Response(bytes, {
      status: 200,
      headers: { ...headers, 'Content-Length': String(bytes.byteLength) },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
