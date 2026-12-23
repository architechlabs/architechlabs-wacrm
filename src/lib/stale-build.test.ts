import { describe, expect, it } from 'vitest';
import { isMissingBuildFile, shouldReload } from './stale-build';

describe('recovering from a release while the page is open', () => {
  it('recognises a script that no longer exists', () => {
    const error = new Error('Failed to load chunk /_next/static/chunks/a.js from module 1');
    error.name = 'ChunkLoadError';
    expect(isMissingBuildFile(error)).toBe(true);
    expect(isMissingBuildFile(new Error('Loading chunk 42 failed.'))).toBe(true);
    expect(isMissingBuildFile('https://app.example/_next/static/chunks/a.js')).toBe(true);
  });

  it('ignores ordinary errors and other scripts', () => {
    expect(isMissingBuildFile(new Error('Network request failed'))).toBe(false);
    expect(isMissingBuildFile('https://cdn.example/widget.js')).toBe(false);
    expect(isMissingBuildFile(undefined)).toBe(false);
  });

  it('reloads once, never in a loop', () => {
    expect(shouldReload(null, 100_000)).toBe(true);
    expect(shouldReload('90000', 100_000)).toBe(false);
    expect(shouldReload('1000', 100_000)).toBe(true);
  });
});
