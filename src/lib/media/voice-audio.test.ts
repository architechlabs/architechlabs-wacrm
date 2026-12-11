import { describe, it, expect } from 'vitest';
import {
  baseMime,
  downsampleMono,
  encodePcmWav,
  isInstagramNativeAudio,
  pickSupportedAudioMime,
  voiceNoteExtension,
  PREFERRED_RECORDING_MIMES,
  VOICE_SAMPLE_RATE,
} from './voice-audio';

describe('pickSupportedAudioMime', () => {
  it('returns the first supported Instagram-compatible mime', () => {
    const mime = pickSupportedAudioMime((m) => m === 'audio/mp4');
    expect(mime).toBe('audio/mp4');
  });

  it('prefers mp4/aac variants in preference order', () => {
    const mime = pickSupportedAudioMime(
      (m) => m === 'audio/mp4' || m === PREFERRED_RECORDING_MIMES[0]
    );
    expect(mime).toBe(PREFERRED_RECORDING_MIMES[0]);
  });

  it('returns null when nothing supported (e.g. Firefox)', () => {
    expect(pickSupportedAudioMime(() => false)).toBeNull();
  });

  it('treats throwing implementations as unsupported', () => {
    expect(
      pickSupportedAudioMime(() => {
        throw new Error('weird browser');
      })
    ).toBeNull();
  });
});

describe('isInstagramNativeAudio / baseMime', () => {
  it('accepts Instagram-supported containers, stripping codec params', () => {
    expect(isInstagramNativeAudio('audio/mp4;codecs="mp4a.40.2"')).toBe(true);
    expect(isInstagramNativeAudio('audio/aac')).toBe(true);
    expect(isInstagramNativeAudio('audio/wav')).toBe(true);
    expect(isInstagramNativeAudio('audio/x-m4a')).toBe(true);
  });

  it('rejects formats Instagram cannot ingest', () => {
    expect(isInstagramNativeAudio('audio/webm;codecs=opus')).toBe(false);
    expect(isInstagramNativeAudio('audio/ogg')).toBe(false);
    expect(isInstagramNativeAudio('')).toBe(false);
  });

  it('baseMime strips parameters and lowercases', () => {
    expect(baseMime('audio/mp4;codecs="mp4a.40.2"')).toBe('audio/mp4');
    expect(baseMime('Audio/WAV ')).toBe('audio/wav');
  });
});

describe('voiceNoteExtension', () => {
  it('maps mime types to file extensions', () => {
    expect(voiceNoteExtension('audio/wav')).toBe('wav');
    expect(voiceNoteExtension('audio/x-wav')).toBe('wav');
    expect(voiceNoteExtension('audio/mp4;codecs="mp4a.40.2"')).toBe('m4a');
    expect(voiceNoteExtension('audio/aac')).toBe('aac');
    expect(voiceNoteExtension('audio/mpeg')).toBe('mp3');
  });
});

describe('encodePcmWav', () => {
  it('produces a valid RIFF/WAVE header for mono 16-bit PCM', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const wav = encodePcmWav(samples, VOICE_SAMPLE_RATE);

    expect(wav.length).toBe(44 + samples.length * 2);

    const view = new DataView(wav.buffer);
    const readString = (offset: number, length: number) =>
      String.fromCharCode(...wav.slice(offset, offset + length));

    expect(readString(0, 4)).toBe('RIFF');
    expect(readString(8, 4)).toBe('WAVE');
    expect(readString(12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1); // PCM format
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(VOICE_SAMPLE_RATE);
    expect(view.getUint16(34, true)).toBe(16); // bits per sample
    expect(readString(36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(samples.length * 2);
  });

  it('encodes samples as little-endian int16 with correct scaling', () => {
    const samples = new Float32Array([0, 1, -1]);
    const wav = encodePcmWav(samples, 16000);
    const view = new DataView(wav.buffer);

    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(0x7fff); // +full scale
    expect(view.getInt16(48, true)).toBe(-0x8000); // -full scale
  });

  it('clamps out-of-range samples instead of overflowing', () => {
    const samples = new Float32Array([2.5, -3.7]);
    const wav = encodePcmWav(samples, 16000);
    const view = new DataView(wav.buffer);

    expect(view.getInt16(44, true)).toBe(0x7fff);
    expect(view.getInt16(46, true)).toBe(-0x8000);
  });
});

describe('downsampleMono', () => {
  it('returns input unchanged when rates match', () => {
    const samples = new Float32Array([0.1, 0.2, 0.3]);
    expect(downsampleMono(samples, 16000, 16000)).toBe(samples);
  });

  it('reduces the sample count by the rate ratio', () => {
    // 48kHz → 16kHz = 3:1 reduction
    const samples = new Float32Array(4800).fill(0.5);
    const out = downsampleMono(samples, 48000, 16000);
    expect(out.length).toBe(1600);
  });

  it('preserves signal energy for constant input', () => {
    const samples = new Float32Array(900).fill(0.75);
    const out = downsampleMono(samples, 44100, 16000);
    for (const value of out) {
      expect(value).toBeCloseTo(0.75, 5);
    }
  });

  it('handles empty input', () => {
    expect(downsampleMono(new Float32Array(0), 48000, 16000).length).toBe(0);
  });
});
