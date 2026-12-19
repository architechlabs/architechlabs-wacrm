import { createClient } from '@supabase/supabase-js';

/**
 * Zombie voice-call reaper, run from the worker cron.
 *
 * Rows in pre-answer states (queued/requesting/ringing/uncertain) are
 * advanced by the browser client or the Durable Objects as the call
 * progresses. When a tab closes or a socket dies mid-attempt the terminal
 * write never happens and the row zombies — rendering as an eternally
 * ringing entry in the inbox call log. No legitimate call rings or queues
 * for ten minutes, so anything older than that is dead. Ending the row
 * (rather than deleting it) preserves the history and lets the direction
 * based labels apply: outbound reads "No answer", inbound "Missed call".
 *
 * 'active' rows are deliberately untouched — a connected call can
 * legitimately last for hours, so age alone cannot prove a zombie.
 */
export const VOICE_CALL_ZOMBIE_AGE_MS = 10 * 60 * 1000;

export const ZOMBIE_PRE_ANSWER_STATES = [
  'queued',
  'requesting',
  'ringing',
  'uncertain',
] as const;

export interface VoiceCallSweepEnv {
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

export async function sweepVoiceCallZombies(
  env: VoiceCallSweepEnv,
  now = Date.now()
): Promise<{ swept: number }> {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return { swept: 0 };
  }
  const cutoff = new Date(now - VOICE_CALL_ZOMBIE_AGE_MS).toISOString();
  const endIso = new Date(now).toISOString();
  const db = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY
  );
  const { error, count } = await db
    .from('voice_calls')
    .update(
      { state: 'ended', ended_at: endIso, updated_at: endIso },
      { count: 'exact' }
    )
    .in('state', [...ZOMBIE_PRE_ANSWER_STATES])
    .is('ended_at', null)
    .lt('created_at', cutoff);
  if (error) throw new Error(`Voice-call zombie sweep failed: ${error.message}`);
  return { swept: count ?? 0 };
}
