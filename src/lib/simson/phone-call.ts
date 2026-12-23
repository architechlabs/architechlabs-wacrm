import type { AccountContext } from '@/lib/auth/account';
import { requireLine } from '@/lib/auth/permissions';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { callDestination, SimsonApiError } from './client';
import {
  accountTrunkLine,
  endTrunkRun,
  savePhoneLines,
  startTrunkCall,
} from './trunks';

export interface PhoneCallRequest {
  phone_line_id: string;
  conversation_id?: string;
  contact_id?: string;
  phone?: string;
}

const fail = (message: string, status: number, code: string) =>
  new SimsonApiError(message, { status, code });

/** A run that could not be cancelled, so it may still be ringing somewhere. */
export class RunStillLive extends SimsonApiError {}

// Calls are paid from the operator's shared wallet, hence the limits below.

// Calling codes are prefix-free: 1, 7, these two-digit ones, else three digits.
const TWO_DIGIT_CODES = new Set(
  '20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98'.split(
    ' '
  )
);

function callingCode(number: string) {
  const digits = number.slice(1);
  if (digits[0] === '1' || digits[0] === '7') return digits[0];
  const two = digits.slice(0, 2);
  return TWO_DIGIT_CODES.has(two) ? two : digits.slice(0, 3);
}

/** The number's own country, plus codes listed in SIMSON_CALL_COUNTRIES. */
function assertAllowedCountry(to: string, from: string) {
  const code = callingCode(to);
  const extra = (process.env.SIMSON_CALL_COUNTRIES ?? '')
    .split(',')
    .map((item) => item.trim().replace(/^\+/, ''));
  if (code !== callingCode(from) && !extra.includes(code))
    throw fail(
      'Calls to that country are not enabled for this number. Please contact us.',
      403,
      'destination_not_allowed'
    );
}

const DEFAULT_DAILY_CALLS = 200;

/**
 * Run after the call's own row is saved: of any number of calls placed at
 * once, on any Worker isolate, no more than the limit can then pass.
 */
async function assertWithinDailyCap(accountId: string) {
  const raw = process.env.SIMSON_DAILY_CALL_LIMIT?.trim();
  const configured = raw ? Number(raw) : NaN;
  const limit =
    Number.isInteger(configured) && configured >= 0
      ? configured
      : DEFAULT_DAILY_CALLS;
  const { count, error } = await supabaseAdmin()
    .from('voice_calls')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .eq('direction', 'outbound')
    .not('phone_line_id', 'is', null)
    .gte('created_at', `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  if (error || count === null)
    throw fail(
      'Calls cannot be placed right now. Please try again.',
      503,
      'service_unavailable'
    );
  if (count > limit)
    throw fail(
      `Your team has reached today’s limit of ${limit} calls from phone numbers. Try again tomorrow, or contact us.`,
      429,
      'daily_call_limit'
    );
}

/** A number typed by hand: never read its first digits as a country code. */
function typedDestination(raw: string, from: string) {
  const value = raw.replace(/[ ().-]/g, '');
  if (value.startsWith('+') || value.startsWith('00'))
    return callDestination(value, from);
  if (from.startsWith('+91')) {
    if (/^[6-9][0-9]{9}$/.test(value)) return `+91${value}`;
    if (/^0[1-9][0-9]{9}$/.test(value)) return `+91${value.slice(1)}`;
  }
  throw fail(
    'Start the number with + and the country code, for example +91 98765 43210.',
    400,
    'invalid_phone_number'
  );
}

/**
 * Check everything about an outbound call from one of the account's phone
 * numbers, and describe the call row plus how to dial it.
 */
export async function planPhoneCall(
  ctx: AccountContext,
  body: PhoneCallRequest
) {
  const { accountId } = ctx;
  const line = await accountTrunkLine(accountId, body.phone_line_id);
  // The grant check needs the saved row, but the destination lookup does
  // not wait for either. Run the two side by side.
  const granted = (async () => {
    await savePhoneLines(accountId, [line]);
    await requireLine(ctx, line.line_id);
    if (line.status !== 'assigned')
      throw fail(
        'This number is paused. Please contact us.',
        409,
        'line_unavailable'
      );
  })();
  const destination = findDestination(ctx, body, line.number);
  destination.catch(() => {});
  // A refused line is reported before anything about the destination.
  await granted;
  const { to, contactId, conversationId } = await destination;

  return {
    fields: {
      phone_line_id: line.line_id,
      conversation_id: conversationId,
      contact_id: contactId,
      from_number: line.number,
      to_number: to,
      media_source: 'trunk',
    },
    async start(runId: string) {
      await assertWithinDailyCap(accountId);
      const run = await startTrunkCall(runId, line.line_id, to);
      // Without an approved browser audio route Simson rings a desk phone
      // instead, leaving the agent listening to silence.
      if (!run.source?.startsWith('media:')) {
        const message =
          'This number is not set up for calling from the browser yet. Please contact us.';
        const details = { status: 409, code: 'browser_audio_not_configured' };
        try {
          await endTrunkRun(line.route_id, runId);
        } catch (error) {
          // 404 means there is no run to cancel.
          if (!(error instanceof SimsonApiError && error.status === 404)) {
            console.warn('[voice] Could not end a run without browser audio', runId);
            throw new RunStillLive(message, details);
          }
        }
        throw new SimsonApiError(message, details);
      }
      return run;
    },
  };
}

/** Who to dial from `from`, and the contact and chat it belongs to. */
async function findDestination(
  ctx: AccountContext,
  body: PhoneCallRequest,
  from: string
) {
  const { supabase, accountId } = ctx;
  let conversationId: string | null = null;
  let contactId: string | null = null;
  let rawPhone = body.phone?.trim();
  const typed = !body.conversation_id && !body.contact_id;

  if (body.conversation_id) {
    const { data } = await supabase
      .from('conversations')
      .select('id, contact_id, group_id, contacts(phone)')
      .eq('id', body.conversation_id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!data) throw fail('Conversation not found', 404, 'not_found');
    if (data.group_id)
      throw fail('Groups cannot be called.', 400, 'group_conversation');
    conversationId = data.id as string;
    contactId = data.contact_id as string | null;
    const contact = Array.isArray(data.contacts)
      ? data.contacts[0]
      : data.contacts;
    rawPhone = (contact as { phone?: string } | null)?.phone;
  } else if (body.contact_id) {
    const { data } = await supabase
      .from('contacts')
      .select('id, phone')
      .eq('id', body.contact_id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!data) throw fail('Contact not found', 404, 'not_found');
    contactId = data.id as string;
    rawPhone = data.phone as string;
  }

  if (!rawPhone)
    throw fail(
      'Enter a phone number with its country code.',
      400,
      'invalid_phone_number'
    );
  const to = typed
    ? typedDestination(rawPhone, from)
    : callDestination(rawPhone, from);
  if (!/^\+[1-9][0-9]{6,14}$/.test(to))
    throw fail(
      'Enter a phone number with its country code.',
      400,
      'invalid_phone_number'
    );
  assertAllowedCountry(to, from);

  // Link history to the contact and chat when they already exist. Calling a
  // number must not create WhatsApp conversations.
  if (!contactId) {
    const { data } = await supabase
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .eq('phone_normalized', to.slice(1))
      .limit(1)
      .maybeSingle();
    contactId = (data?.id as string | undefined) ?? null;
  }
  if (contactId && !conversationId) {
    const { data } = await supabase
      .from('conversations')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .is('group_id', null)
      .order('last_message_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    conversationId = (data?.id as string | undefined) ?? null;
  }

  return { to, contactId, conversationId };
}
