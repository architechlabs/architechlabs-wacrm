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
