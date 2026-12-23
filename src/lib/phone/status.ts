import type { PhoneNumber } from './types';

/**
 * What a number can do right now, in plain words. Simson reports whether a
 * number is switched on and how incoming calls are routed; it does not
 * report whether the gateway behind it is online.
 */
export function numberStatus({
  paused,
  canRingHere,
  incoming,
}: Pick<PhoneNumber, 'paused' | 'canRingHere' | 'incoming'>) {
  if (paused)
    return {
      label: 'Paused',
      detail: 'Calls are switched off for this number. Please contact us.',
    };
  if (!canRingHere)
    return {
      label: 'Incoming calls not set up',
      detail:
        'You can call out. To receive calls on this number here, please contact us.',
    };
  return {
    label: 'Ready',
    detail:
      incoming === 'site'
        ? 'Incoming calls ring your office phones only.'
        : incoming === 'no_answer'
          ? 'Incoming calls ring your office phones first, then here.'
          : 'You can make and receive calls here.',
  };
}
