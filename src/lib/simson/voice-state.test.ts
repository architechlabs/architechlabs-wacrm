import { expect, it } from 'vitest';
import { acceptsVoiceState } from './voice-state';

it('ignores delayed progress after pickup and terminal updates', () => {
  for (const state of ['queued', 'requesting', 'ringing', 'uncertain']) {
    expect(acceptsVoiceState('active', state)).toBe(false);
    expect(acceptsVoiceState(state, 'active')).toBe(true);
  }
  expect(acceptsVoiceState('active', 'ended')).toBe(true);
  expect(acceptsVoiceState('ended', 'active')).toBe(false);
  expect(acceptsVoiceState('ringing', 'requesting')).toBe(false);
  expect(acceptsVoiceState('active', 'unknown')).toBe(false);
});
