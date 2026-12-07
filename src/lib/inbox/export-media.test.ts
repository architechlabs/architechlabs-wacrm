import { describe, expect, it } from 'vitest';

import { readCappedBody } from './export-media';

/** Build a ReadableStream emitting the given chunks. */
function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function bytes(length: number, fill = 7): Uint8Array {
  return new Uint8Array(length).fill(fill);
}

describe('readCappedBody', () => {
  it('reads a small body completely', async () => {
    const { bytes: out, tooLarge } = await readCappedBody(streamOf([bytes(100)]), 1024);
    expect(tooLarge).toBe(false);
    expect(out.byteLength).toBe(100);
    expect(out[0]).toBe(7);
    expect(out[99]).toBe(7);
  });

  it('merges multiple chunks in order', async () => {
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([4, 5]);
    const c = new Uint8Array([6]);
    const { bytes: out, tooLarge } = await readCappedBody(streamOf([a, b, c]), 1024);
    expect(tooLarge).toBe(false);
    expect(Array.from(out)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('accepts a body exactly at the cap', async () => {
    const { bytes: out, tooLarge } = await readCappedBody(streamOf([bytes(512)]), 512);
    expect(tooLarge).toBe(false);
    expect(out.byteLength).toBe(512);
  });

  it('rejects a body one byte over the cap', async () => {
    const { tooLarge } = await readCappedBody(streamOf([bytes(513)]), 512);
    expect(tooLarge).toBe(true);
  });

  it('rejects when accumulated chunks cross the cap mid-stream', async () => {
    // No single chunk exceeds the cap — the total does. This is the case
    // content-length pre-checking can never catch (chunked responses).
    const chunks = [bytes(300), bytes(300), bytes(300)];
    const { tooLarge } = await readCappedBody(streamOf(chunks), 512);
    expect(tooLarge).toBe(true);
  });

  it('handles an empty body', async () => {
    const { bytes: out, tooLarge } = await readCappedBody(streamOf([]), 512);
    expect(tooLarge).toBe(false);
    expect(out.byteLength).toBe(0);
  });
});
