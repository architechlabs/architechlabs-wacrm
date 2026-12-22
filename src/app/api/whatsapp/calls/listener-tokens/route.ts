import { voiceLine } from '@/lib/simson/line-policy';
import { NextResponse } from 'next/server';
import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { createAgentCallWsToken } from '@/lib/simson/webhook-signature';

const LISTENER_TOKEN_TTL_SECONDS = 3600;

export async function GET() {
  try {
    const ctx = await requirePermission('calls.receive');
    const { supabase, accountId, userId } = ctx;

    const { data, error } = await supabase
      .from('whatsapp_config')
      .select(
        'id, display_phone_number, verified_name, simson_inbound_media_route_id'
      )
      .eq('account_id', accountId)
      .eq('status', 'connected')
      .not('simson_inbound_media_route_id', 'is', null);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const expiresAt = (nowSeconds + LISTENER_TOKEN_TTL_SECONDS) * 1000;

    const authorized = await Promise.all(
      (data ?? []).map(async (row) => {
        const policy = voiceLine(accountId, row.id, row.display_phone_number);
        if (
          policy.inbound !== true &&
          policy.inbound !== row.simson_inbound_media_route_id
        )
          return null;
        const result = await supabase.rpc('can_access_line', {
          target_account_id: accountId,
          line_id: row.id,
        });
        if (result.error) throw result.error;
        return result.data === true ? row : null;
      })
    );
    const lines = authorized
      .filter((row) => row !== null)
      .filter(
        (row) =>
          typeof row.simson_inbound_media_route_id === 'string' &&
          row.simson_inbound_media_route_id.trim()
      )
      .map((row) => {
        const lineKey = (row.simson_inbound_media_route_id as string).trim();
        const token = createAgentCallWsToken(lineKey, userId, {
          ttlSeconds: LISTENER_TOKEN_TTL_SECONDS,
          nowSeconds,
        });
        return {
          whatsappConfigId: row.id as string,
          displayPhoneNumber:
            (row.display_phone_number as string | null) ?? null,
          verifiedName: (row.verified_name as string | null) ?? null,
          lineKey,
          token,
          expiresAt,
        };
      });

    return NextResponse.json({ userId, lines }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
