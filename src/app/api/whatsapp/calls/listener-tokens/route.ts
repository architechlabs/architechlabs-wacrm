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

    const canAccess = async (lineId: string) => {
      const result = await supabase.rpc('can_access_line', {
        target_account_id: accountId,
        line_id: lineId,
      });
      if (result.error) throw result.error;
      return result.data === true;
    };
    const listen = (
      mediaRoute: string,
      line: {
        whatsappConfigId: string;
        displayPhoneNumber: string | null;
        verifiedName: string | null;
        channel?: 'phone';
      }
    ) => {
      const lineKey = mediaRoute.trim();
      const token = createAgentCallWsToken(lineKey, userId, {
        ttlSeconds: LISTENER_TOKEN_TTL_SECONDS,
        nowSeconds,
      });
      return { ...line, lineKey, token, expiresAt };
    };

    const whatsapp = await Promise.all(
      (data ?? []).map(async (row) => {
        const mediaRoute = row.simson_inbound_media_route_id;
        const policy = voiceLine(accountId, row.id, row.display_phone_number);
        if (policy.inbound !== true && policy.inbound !== mediaRoute)
          return null;
        if (!(await canAccess(row.id))) return null;
        if (typeof mediaRoute !== 'string' || !mediaRoute.trim()) return null;
        return listen(mediaRoute, {
          whatsappConfigId: row.id as string,
          displayPhoneNumber:
            (row.display_phone_number as string | null) ?? null,
          verifiedName: (row.verified_name as string | null) ?? null,
        });
      })
    );

    // Phone numbers (carrier lines) ring through the same listener sockets.
    const numbers = await supabase
      .from('phone_lines')
      .select('id, number, inbound_media_route_id')
      .eq('account_id', accountId)
      .not('inbound_media_route_id', 'is', null);
    // Never let this stop WhatsApp calls from ringing.
    if (numbers.error)
      console.warn('[voice] Could not list phone numbers', numbers.error.code);
    const phone = await Promise.all(
      (numbers.data ?? []).map(async (row) =>
        (await canAccess(row.id))
          ? listen(row.inbound_media_route_id as string, {
              whatsappConfigId: row.id as string,
              displayPhoneNumber: row.number as string,
              verifiedName: null,
              channel: 'phone',
            })
          : null
      )
    );
    const lines = [...whatsapp, ...phone].filter((line) => line !== null);

    return NextResponse.json({ userId, lines }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
