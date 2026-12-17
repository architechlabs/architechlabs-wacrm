import type { SupabaseClient } from '@supabase/supabase-js';
import { SimsonApiError, syncVoiceLine, toE164 } from './client';
import { voiceLine } from './line-policy';

export async function syncCrmVoice(db: SupabaseClient, account: string, business: string,
  phone: string, token: string): Promise<string | undefined> {
  if (process.env.SIMSON_LINE_SYNC !== 'yes') return;
  try {
    // Never delegate a platform-wide system token to a customer connection.
    if (!token || token.trim() === process.env.META_SYSTEM_USER_TOKEN?.trim()) return 'customer_grant_required';
    const { data: row, error } = await db.from('whatsapp_config')
      .select('id, display_phone_number, simson_inbound_media_route_id, source')
      .eq('account_id', account).eq('waba_id', business).eq('phone_number_id', phone)
      .eq('status', 'connected').maybeSingle();
    if (row?.source === 'partner_onboarding') return 'customer_grant_required';
    if (error || !row?.display_phone_number) return 'check_line';
    const policy = voiceLine(account, row.id, row.display_phone_number);
    if (!policy.outbound && !policy.inbound) return 'check_policy';
    const line = await syncVoiceLine(business, phone, token);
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
    if (line.status === 'configured' && !inbound) return 'needs_inbound';
    return line.status;
  } catch (err) {
    return err instanceof SimsonApiError && err.status === 403 ? 'check_grant' : 'retry_sync';
  }
}
