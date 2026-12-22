import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  decryptDriveTokens,
  googleDriveCredentials,
} from '@/lib/recordings/google-drive';

interface DestinationRow {
  id: string;
  provider: string;
  status: string;
  config: {
    folder_id?: string;
    folder_name?: string;
    account_email?: string;
  } | null;
  credentials: string | null;
  last_error: string | null;
  last_export_at: string | null;
  updated_at: string | null;
}

export async function GET() {
  try {
    const { accountId } = await requirePermission('settings.view');
    const admin = supabaseAdmin();

    const { data: destination } = await admin
      .from('recording_destinations')
      .select(
        'id, provider, status, config, credentials, last_error, last_export_at, updated_at'
      )
      .eq('account_id', accountId)
      .eq('provider', 'google_drive')
      .maybeSingle();

    const row = destination as DestinationRow | null;
    const folderId = row?.config?.folder_id ?? null;

    const [pendingResult, failedResult] = await Promise.all([
      admin
        .from('voice_calls')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .not('recording_path', 'is', null)
        .eq('export_status', 'pending'),
      admin
        .from('voice_calls')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .not('recording_path', 'is', null)
        .eq('export_status', 'failed'),
    ]);

    return NextResponse.json({
      configured: Boolean(googleDriveCredentials()),
      destination: row
        ? {
            status: row.status,
            account_email: row.config?.account_email ?? null,
            folder_id: folderId,
            folder_name: row.config?.folder_name ?? null,
            folder_url: folderId
              ? `https://drive.google.com/drive/folders/${folderId}`
              : null,
            last_error: row.last_error,
            last_export_at: row.last_export_at,
            updated_at: row.updated_at,
          }
        : null,
      pending: pendingResult.count ?? 0,
      failed: failedResult.count ?? 0,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE() {
  try {
    const { accountId } = await requirePermission('settings.manage');
    const admin = supabaseAdmin();
    const { data: destination } = await admin
      .from('recording_destinations')
      .select('id, credentials')
      .eq('account_id', accountId)
      .eq('provider', 'google_drive')
      .maybeSingle();

    if (destination) {
      const tokens = decryptDriveTokens(
        (destination as { credentials: string | null }).credentials
      );
      if (tokens?.refreshToken) {
        try {
          await fetch(
            `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tokens.refreshToken)}`,
            { method: 'POST' }
          );
        } catch {
          // Best effort — the local connection is removed regardless.
        }
      }
      await admin
        .from('recording_destinations')
        .delete()
        .eq('account_id', accountId)
        .eq('provider', 'google_drive');
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
