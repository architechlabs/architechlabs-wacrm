import { describe, expect, it } from 'vitest';
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_DIAL,
  DEFAULT_COUNTRY_ISO,
  dialCodeForIso,
} from './country-codes';

describe('country codes', () => {
  it('defaults to India (+91) and lists it first', () => {
    expect(DEFAULT_COUNTRY_ISO).toBe('IN');
    expect(DEFAULT_COUNTRY_DIAL).toBe('91');
    expect(COUNTRY_CODES[0]).toEqual({ iso: 'IN', name: 'India', dial: '91' });
  });

  it('has unique ISO codes and digits-only dial codes', () => {
    const isos = COUNTRY_CODES.map((country) => country.iso);
    expect(new Set(isos).size).toBe(isos.length);
    for (const country of COUNTRY_CODES) {
      expect(country.dial).toMatch(/^\d{1,3}$/);
    }
  });

  it('resolves dial codes by ISO, falling back to the default', () => {
    expect(dialCodeForIso('IN')).toBe('91');
    expect(dialCodeForIso('US')).toBe('1');
    expect(dialCodeForIso('AE')).toBe('971');
    expect(dialCodeForIso('ZZ')).toBe(DEFAULT_COUNTRY_DIAL);
  });
});
