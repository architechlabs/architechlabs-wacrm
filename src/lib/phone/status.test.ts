import { describe, expect, it } from 'vitest';
import { numberStatus } from './status';

const number = {
  paused: false,
  canRingHere: true,
  incoming: 'always' as const,
};

describe('numberStatus', () => {
  it('says a working number is ready', () => {
    expect(numberStatus(number)).toEqual({
      label: 'Ready',
      detail: 'You can make and receive calls here.',
    });
  });

  it('puts a paused number first, whatever else is true', () => {
    expect(
      numberStatus({ ...number, paused: true, canRingHere: false }).label
    ).toBe('Paused');
  });

  it('says when incoming calls are not set up', () => {
    const status = numberStatus({
      ...number,
      canRingHere: false,
      incoming: 'site',
    });
    expect(status.label).toBe('Incoming calls not set up');
    expect(status.detail).toContain('call out');
  });

  it('says where incoming calls ring', () => {
    expect(numberStatus({ ...number, incoming: 'site' }).detail).toContain(
      'office phones only'
    );
    expect(numberStatus({ ...number, incoming: 'no_answer' }).detail).toContain(
      'office phones first'
    );
  });
});
