import { createClient } from '@supabase/supabase-js';
import { voiceLine } from './line-policy';
import type { SimsonWhatsAppSender } from './client';

type SyncEnv = {
  SIMSON_LINE_SYNC?: string;
  SIMSON_API_BASE_URL?: string;
  SIMSON_API_TOKEN?: string;
  SIMSON_VOICE_LINES?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
};

const routeID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// A pending Meta activation may finish after onboarding has returned.
// Only reconcile routes already approved for this app. No Meta writes.
export async function reconcileVoiceRoutes(env: SyncEnv) {
  const origin = 'https://api-simson.architechlabs.in';
  if (env.SIMSON_LINE_SYNC !== 'yes' || !env.SIMSON_API_TOKEN?.trim() ||
      !env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY ||
      (env.SIMSON_API_BASE_URL && env.SIMSON_API_BASE_URL.replace(/\/+$/, '') !== origin)) return;
  const response = await fetch(origin + '/v1/developer/whatsapp/senders', {
    headers: {Authorization: 'Bearer ' + env.SIMSON_API_TOKEN.trim(), Accept: 'application/json'},
    // Workers supports manual redirects. Never follow a redirect with the app token.
    redirect: 'manual', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Sender inventory unavailable');
  const { items } = await response.json() as { items?: SimsonWhatsAppSender[] };
  if (!Array.isArray(items) || !items.length) return;
  const candidates = items.filter(s => /^\d{1,32}$/.test(s.phone_number_id || '') &&
    /^\d{1,32}$/.test(s.business_id || '') && /^\+[1-9]\d{5,14}$/.test(s.from) &&
    routeID.test(s.inbound_media_route_id || '') &&
    items.filter(other => other.phone_number_id === s.phone_number_id ||
      other.inbound_media_route_id === s.inbound_media_route_id).length === 1);
  if (!candidates.length) return;
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY,
    {auth: {persistSession: false, autoRefreshToken: false}});
  const {data, error} = await db.from('whatsapp_config')
    .select('id, account_id, waba_id, phone_number_id, display_phone_number, simson_inbound_media_route_id')
    .eq('status','connected').in('phone_number_id', candidates.map(s => s.phone_number_id!));
  if (error || !data) throw new Error('Voice inventory unavailable');
  let linked = 0, failed = 0;
  for (const s of candidates) {
    const rows = data.filter(row => row.phone_number_id === s.phone_number_id);
    if (rows.length !== 1) continue;
    const row = rows[0];
    if (!row.account_id || row.simson_inbound_media_route_id !== null ||
        row.waba_id !== s.business_id || !row.display_phone_number ||
        row.display_phone_number.replace(/[\s().-]/g,'').replace(/^\+?/, '+') !== s.from) continue;
    const { inbound } = voiceLine(row.account_id, row.id, row.display_phone_number, env.SIMSON_VOICE_LINES);
    if (inbound !== true && inbound !== s.inbound_media_route_id) continue;
    const result = await db.from('whatsapp_config')
      .update({simson_inbound_media_route_id:s.inbound_media_route_id})
      .eq('id',row.id).eq('account_id',row.account_id).eq('status','connected')
      .eq('phone_number_id',s.phone_number_id!).eq('waba_id',s.business_id!)
      .eq('display_phone_number',row.display_phone_number)
      .is('simson_inbound_media_route_id',null).select('id').maybeSingle();
    if (result.error) failed++;
    else if (result.data) linked++;
  }
  return {linked, failed};
}
