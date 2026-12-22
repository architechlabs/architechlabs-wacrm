// Polling and webhook events can arrive in either order.
const phases = ['queued', 'requesting', 'ringing', 'active'];
const terminal = new Set(['ended', 'cancelled', 'rejected']);

export function acceptsVoiceState(current: string, next: string) {
  if (terminal.has(current)) return terminal.has(next);
  if (terminal.has(next)) return true;
  if (next === 'uncertain') return phases.indexOf(current) < 1;
  const rank = phases.indexOf(next);
  return rank >= 0 && rank >= phases.indexOf(current);
}

// A missing run is definitive only after the server's dispatch window.
// Transport errors and confirmed calls must keep their existing state.
export function missingSubmission(
  call: {state: string; created_at: string; simson_call_id?: string | null},
  status: number, code: string, now = Date.now()
) {
  return call.state === 'uncertain' && !call.simson_call_id &&
    status === 404 && code === 'not_found' &&
    now - Date.parse(call.created_at) >= 15000;
}
