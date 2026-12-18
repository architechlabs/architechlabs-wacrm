import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { it, expect } from 'vitest';

function audio(rate: number) {
  const frames: ArrayBuffer[] = [];
  const clock = {
    sampleRate: rate,
    currentTime: 0,
    AudioWorkletProcessor: class {
      port = {
        postMessage: ({ pcm }: { pcm: ArrayBuffer }) => frames.push(pcm),
      };
    },
    registerProcessor: (_name: string, C: new () => typeof processor) => {
      processor = new C();
    },
  };
  let processor!: {
    count: number;
    process(i: Float32Array[][], o: Float32Array[][]): boolean;
    port: { onmessage(e: { data: ArrayBuffer }): void };
  };
  runInNewContext(readFileSync('public/simson-audio-v1.js', 'utf8'), clock);
  return {
    frames,
    queued: () => processor.count,
    receive: (data: ArrayBuffer) => processor.port.onmessage({ data }),
    render: (size: number) => {
      const output = new Float32Array(size);
      processor.process([[new Float32Array(size).fill(-0.5)]], [[output]]);
      clock.currentTime += size / rate;
      return output;
    },
  };
}

it.each([44100, 48000, 96000])(
  'emits exactly 50 PCM frames per second at %i Hz without drift',
  (rate) => {
    const a = audio(rate);
    for (let i = 0; i < rate * 10; i += 128)
      a.render(Math.min(128, rate * 10 - i));
    expect(a.frames).toHaveLength(500);
    expect(
      a.frames.every(
        (f) =>
          f.byteLength === 320 && new DataView(f).getInt16(0, true) === -16384
      )
    ).toBe(true);
  }
);
it('drains extra playback delay after a burst without losing microphone frames', () => {
  const a = audio(48000);
  const frame = new Int16Array(160).fill(8192).buffer;
  for (let i = 0; i < 4; i++) a.receive(frame);
  for (let i = 0; i < 200; i++) {
    a.receive(frame);
    for (let j = 0; j < 8; j++) a.render(120);
  }
  expect(a.queued()).toBeLessThan(320);
  expect(a.queued()).toBeGreaterThan(80);
  expect(a.frames).toHaveLength(200);
});
it('buffers jitter and discards old audio on burst delivery', () => {
  const a = audio(48000);
  a.receive(new Int16Array(160).fill(1024).buffer);
  expect(a.render(128)[0]).toBe(0);
  for (let i = 0; i < 100; i++)
    a.receive(new Int16Array(160).fill(16384).buffer);
  expect(a.render(128)[0]).toBe(0.5);
  a.render(6000);
  expect(a.render(128)[0]).toBe(0);
});

it('absorbs an uneven startup and restarts with a shorter buffer', () => {
  const a = audio(48000);
  const frame = new Int16Array(160).fill(8192).buffer;
  a.receive(frame);
  a.receive(frame);
  expect(a.render(960)[0]).toBe(0);
  a.receive(frame);
  expect(a.render(960)[0]).toBe(0.25);
  a.render(2400);
  a.receive(frame);
  a.receive(frame);
  expect(a.render(960)[0]).toBe(0.25);
});
