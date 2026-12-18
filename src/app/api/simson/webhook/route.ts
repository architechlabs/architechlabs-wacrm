import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifySimsonWebhookSignature } from '@/lib/simson/webhook-signature';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null;
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _adminClient;
}

interface SimsonWebhookEvent {
  id: string;
  type: string;
  app_id: string;
  call_id: string;
  occurred_at: string;
  route_id?: string;
  run_id?: string;
}

const EVENT_TO_STATE: Record<string, string> = {
  'call.queued': 'queued',
  'call.requesting': 'requesting',
  'call.ringing': 'ringing',
  'call.active': 'active',
  'call.ended': 'ended',
  'call.rejected': 'rejected',
  'call.uncertain': 'uncertain',
  'call.cancelled': 'cancelled',
  'whatsapp.call.created': 'ringing',
  'whatsapp.call.connect': 'active',
  'whatsapp.call.terminate': 'ended',
  'outgoing.connected': 'active',
  'outgoing.ended': 'ended',
  'incoming.ringing': 'ringing',
  'incoming.connected': 'active',
  'incoming.missed': 'ended',
  'incoming.ended': 'ended',
};

const TERMINAL_STATES = new Set(['ended', 'rejected', 'cancelled']);

export async function POST(request: Request) {
  const rawBody = Buffer.from(await request.arrayBuffer());
  const timestamp = request.headers.get('X-Simson-Timestamp');
  const signature = request.headers.get('X-Simson-Signature');

  if (!verifySimsonWebhookSignature(rawBody, timestamp, signature)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let event: SimsonWebhookEvent;
  try {
    event = JSON.parse(rawBody.toString('utf8')) as SimsonWebhookEvent;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  if (!event?.id || !event?.type) {
    return NextResponse.json(
      { error: 'Missing event id or type' },
      { status: 400 }
    );
  }

  const admin = supabaseAdmin();

  // Deduplicate at-least-once deliveries before mutating state.
  const { error: dedupeErr } = await admin
    .from('simson_webhook_events')
    .insert({
      event_id: event.id,
      event_type: event.type,
      run_id: event.run_id ?? null,
    });

  if (dedupeErr) {
    // 23505 = unique_violation → already processed; acknowledge with 204.
    if (dedupeErr.code === '23505') {
      return new NextResponse(null, { status: 204 });
    }
    return NextResponse.json(
      { error: 'Failed to record event' },
      { status: 500 }
    );
  }

  const nextState = EVENT_TO_STATE[event.type];
  if (nextState && (event.run_id || event.call_id)) {
    const now = event.occurred_at || new Date().toISOString();
    const updates: Record<string, unknown> = {
      state: nextState,
      updated_at: new Date().toISOString(),
    };
    if (event.call_id) updates.simson_call_id = event.call_id;
    if (nextState === 'active') updates.answered_at = now;
    if (TERMINAL_STATES.has(nextState)) updates.ended_at = now;

    // Late ringing / connected deliveries cannot reopen a finished call.
    const write = admin
      .from('voice_calls')
      .update(updates)
      .is('ended_at', null);
    if (
      nextState === 'uncertain' ||
      nextState === 'ringing' ||
      nextState === 'requesting' ||
      nextState === 'queued'
    ) {
      const allowed = {
        uncertain: ['queued', 'uncertain'],
        queued: ['queued'],
        requesting: ['queued', 'requesting', 'uncertain'],
        ringing: ['queued', 'requesting', 'ringing', 'uncertain'],
      };
      write.in('state', allowed[nextState]);
    }
    if (event.run_id) {
      await write.eq('id', event.run_id);
    } else if (event.call_id) {
      await write.eq('simson_call_id', event.call_id);
    }
  }

  return new NextResponse(null, { status: 204 });
}
