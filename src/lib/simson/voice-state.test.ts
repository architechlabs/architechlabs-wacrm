import { expect, it } from 'vitest';
import { acceptsVoiceState, missingSubmission } from './voice-state';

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

it('only ends unconfirmed missing runs after the dispatch window', () => {
  const call = { state: 'uncertain', created_at: new Date(0).toISOString() };
  expect(missingSubmission(call,404,'not_found',15000)).toBe(true);
  expect(missingSubmission(call,404,'not_found',14999)).toBe(false);
  expect(missingSubmission(call,503,'unavailable',30000)).toBe(false);
  expect(missingSubmission({...call,simson_call_id:'id'},404,'not_found',30000)).toBe(false);
  expect(missingSubmission({...call,state:'active'},404,'not_found',30000)).toBe(false);
});
