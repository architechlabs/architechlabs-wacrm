import { describe, expect, it } from 'vitest';
import { composeSyncedContactName } from './name-sync';

describe('composeSyncedContactName', () => {
  it('returns the profile name when there is no manual name', () => {
    expect(composeSyncedContactName('Rahul Sharma', null)).toBe('Rahul Sharma');
    expect(composeSyncedContactName('Rahul Sharma', undefined)).toBe('Rahul Sharma');
    expect(composeSyncedContactName('Rahul Sharma', '   ')).toBe('Rahul Sharma');
  });

  it('keeps the manual name in brackets after the profile name', () => {
    expect(composeSyncedContactName('Rahul Sharma', 'Rahul')).toBe(
      'Rahul Sharma (Rahul)'
    );
  });

  it('skips the bracket when the profile name equals the manual name', () => {
    expect(composeSyncedContactName('Rahul', 'Rahul')).toBe('Rahul');
    expect(composeSyncedContactName('rahul', 'Rahul')).toBe('rahul');
  });

  it('trims whitespace on both parts', () => {
    expect(composeSyncedContactName('  Rahul Sharma ', '  Rahul  ')).toBe(
      'Rahul Sharma (Rahul)'
    );
  });
});
