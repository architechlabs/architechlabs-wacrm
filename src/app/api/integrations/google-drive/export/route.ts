import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { enqueueRecordingExport } from '@/lib/recordings/export-queue';

export async function POST(request: Request) {
  try {
    const { accountId } = await requirePermission('settings.manage');
    const body = (await request.json().catch(() => ({}))) as {
      run_id?: unknown;
    };
    const admin = supabaseAdmin();

    const { data: destination } = await admin
      .from('recording_destinations')
      .select('status')
      .eq('account_id', accountId)
      .eq('provider', 'google_drive')
      .maybeSingle();
    if (!destination || destination.status === 'disabled') {
      return NextResponse.json(
        { error: 'Google Drive is not connected' },
        { status: 400 }
      );
    }

    let ids: string[] = [];
    if (typeof body.run_id === 'string' && body.run_id) {
      const { data: row } = await admin
        .from('voice_calls')
        .select('id')
        .eq('id', body.run_id)
        .eq('account_id', accountId)
        .not('recording_path', 'is', null)
        .maybeSingle();
      if (!row) {
        return NextResponse.json(
          { error: 'Recording not found' },
          { status: 404 }
        );
      }
      ids = [row.id as string];
    } else {
      const { data: rows } = await admin
        .from('voice_calls')
        .select('id')
        .eq('account_id', accountId)
        .not('recording_path', 'is', null)
        .or('export_status.is.null,export_status.eq.failed')
        .order('created_at', { ascending: true })
        .limit(200);
      ids = (rows ?? []).map((row) => row.id as string);
    }

    if (ids.length === 0) {
      return NextResponse.json({ queued: 0, total: 0 });
    }

    const { error: updateError } = await admin
      .from('voice_calls')
      .update({
        export_status: 'pending',
        export_provider: 'google_drive',
        export_error: null,
      })
      .in('id', ids)
      .eq('account_id', accountId);
    if (updateError) {
      return NextResponse.json(
        { error: 'Could not queue recordings for export' },
        { status: 500 }
      );
    }

    let queued = 0;
    for (const runId of ids) {
      if (await enqueueRecordingExport({ runId, accountId })) queued++;
    }
    if (queued === 0) {
      return NextResponse.json(
        { error: 'Export queue is not configured' },
        { status: 503 }
      );
    }

    return NextResponse.json({ queued, total: ids.length });
  } catch (err) {
    return toErrorResponse(err);
  }
}
