import type { SupabaseClient } from '@supabase/supabase-js';
import { listWhatsAppSenders, selectMediaSource, SimsonApiError, syncVoiceLine, toE164 } from './client';
import { voiceLine } from './line-policy';

export async function syncCrmVoice(db: SupabaseClient, account: string, business: string,
  phone: string, token: string): Promise<string | undefined> {
  if (process.env.SIMSON_LINE_SYNC !== 'yes') return;
  try {
    // Never delegate a platform-wide system token to a customer connection.
    const shared = !token || token.trim() === process.env.META_SYSTEM_USER_TOKEN?.trim();
    const { data: row, error } = await db.from('whatsapp_config')
      .select('id, display_phone_number, simson_inbound_media_route_id, source')
      .eq('account_id', account).eq('waba_id', business).eq('phone_number_id', phone)
      .eq('status', 'connected').maybeSingle();

    if (error || !row?.display_phone_number) return 'check_line';
    const policy = voiceLine(account, row.id, row.display_phone_number);
    if (!policy.outbound && !policy.inbound) return 'check_policy';
    const from = toE164(row.display_phone_number);
    // A partner credential stays inside the CRM. Existing, independently
    // verified Simson bindings are reusable only on a full identity match.
    const line = shared || row.source === 'partner_onboarding'
      ? await existingBinding(from, phone, business, policy.source)
      : await syncVoiceLine(business, phone, token);
    if (!line) return 'customer_grant_required';
    if (line.phone_number_id !== phone || line.from !== toE164(row.display_phone_number))
      return 'check_line';
    const inbound = line.inbound_media_route_id;
    if (inbound && policy.inbound) {
      if ((policy.inbound !== true && policy.inbound !== inbound) ||
          (row.simson_inbound_media_route_id && row.simson_inbound_media_route_id !== inbound))
        return 'check_inbound';
      if (!row.simson_inbound_media_route_id) {
        const result = await db.from('whatsapp_config').update({simson_inbound_media_route_id: inbound})
          .eq('account_id', account).eq('id', row.id).eq('waba_id', business)
          .eq('phone_number_id', phone).eq('status', 'connected')
          .is('simson_inbound_media_route_id', null).select('id').maybeSingle();
        if (result.error || !result.data) return 'check_inbound';
      }
    }
    if (line.status === 'configured' && policy.inbound && !inbound) return 'needs_inbound';
    return line.status;
  } catch (err) {
    return err instanceof SimsonApiError && err.status === 403 ? 'check_grant' : 'retry_sync';
  }
}

async function existingBinding(from: string, phone: string, business: string, pin?: string) {
  const senders = (await listWhatsAppSenders()).filter(s =>
    s.phone_number_id === phone && s.business_id === business && s.from === from);
  if (senders.length !== 1) return;
  const sender = senders[0];
  let status = 'configured';
  try { selectMediaSource(senders, from, pin, { phone, business }); }
  catch (error) {
    status = error instanceof SimsonApiError && error.code === 'ambiguous_media_source'
      ? 'multiple_sources' : 'needs_outbound_media';
  }
  return { from, phone_number_id: phone, status, inbound_media_route_id: sender.inbound_media_route_id };
}
