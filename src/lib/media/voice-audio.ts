/**
 * Voice-note audio helpers for recording in the browser and sending to
 * Instagram. Instagram accepts only aac/m4a/wav/mp4 — browsers record
 * mp4 natively in most cases (Chrome 120+, Edge, Safari) but Firefox
 * only produces webm/opus, so unsupported recordings are decoded and
 * re-encoded client-side as 16kHz mono PCM WAV.
 *
 * The pure parts (MIME preference list, WAV encoding, downsampling) are
 * environment-agnostic and unit-tested in Node.
 */

/** Instagram-compatible recording MIME types, best first. */
export const PREFERRED_RECORDING_MIMES = [
  'audio/mp4;codecs="mp4a.40.2"',
  'audio/mp4',
  'audio/aac',
  'audio/x-m4a',
] as const;

/** MIME types Instagram accepts without re-encoding. */
const INSTAGRAM_NATIVE_MIMES = new Set([
  'audio/mp4',
  'audio/aac',
  'audio/x-m4a',
  'audio/m4a',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mpeg',
  'audio/mp3',
]);

export const VOICE_SAMPLE_RATE = 16000;

type IsTypeSupported = (mimeType: string) => boolean;

/**
 * Pick the first Instagram-compatible MIME the browser can record.
 * Pass `MediaRecorder.isTypeSupported` in the browser; tests inject fakes.
 */
export function pickSupportedAudioMime(
  isTypeSupported: IsTypeSupported
): string | null {
  for (const mime of PREFERRED_RECORDING_MIMES) {
    try {
      if (isTypeSupported(mime)) return mime;
    } catch {
      // Some implementations throw for malformed probing — treat as unsupported
    }
  }
  return null;
}

/** Strip codec parameters: `audio/mp4;codecs="mp4a.40.2"` → `audio/mp4`. */
export function baseMime(mimeType: string): string {
  return mimeType.split(';')[0].trim().toLowerCase();
}

/** True when Instagram accepts this recording as-is (no WAV re-encode). */
export function isInstagramNativeAudio(mimeType: string): boolean {
  return INSTAGRAM_NATIVE_MIMES.has(baseMime(mimeType));
}

/** File extension for an outgoing voice-note blob. */
export function voiceNoteExtension(mimeType: string): string {
  const base = baseMime(mimeType);
  if (base === 'audio/wav' || base === 'audio/x-wav' || base === 'audio/wave') {
    return 'wav';
  }
  if (base === 'audio/aac') return 'aac';
  if (base === 'audio/mpeg' || base === 'audio/mp3') return 'mp3';
  return 'm4a';
}

/**
 * Downsample mono float samples to the target rate with linear interpolation.
 * Voice notes don't need audiophile quality — intelligibility is what matters.
 */
export function downsampleMono(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number
): Float32Array {
  if (sourceRate === targetRate || samples.length === 0) {
    return samples;
  }
  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[Math.min(idx, samples.length - 1)];
    const b = samples[Math.min(idx + 1, samples.length - 1)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/**
 * Encode mono Float32 PCM samples as a 16-bit PCM WAV file.
 * Returns the complete file bytes (44-byte header + PCM payload).
 */
export function encodePcmWav(
  samples: Float32Array,
  sampleRate: number
): Uint8Array {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true); // byte rate
  view.setUint16(32, bytesPerSample, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    // PCM 16-bit signed little-endian; negative values scale by 0x8000,
    // positive by 0x7fff to avoid asymmetric clipping distortion.
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Decode an arbitrary recorded audio blob and re-encode it as a 16kHz
 * mono WAV blob. Browser-only — requires AudioContext.
 */
export async function blobToWavBlob(recorded: Blob): Promise<Blob> {
  const arrayBuffer = await recorded.arrayBuffer();
  const AudioContextCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioContextCtor) {
    throw new Error('AudioContext is not available in this browser');
  }
  const ctx = new AudioContextCtor();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer);

    // Downmix all channels to mono
    const mono = new Float32Array(decoded.length);
    const channels = decoded.numberOfChannels;
    for (let ch = 0; ch < channels; ch++) {
      const channelData = decoded.getChannelData(ch);
      for (let i = 0; i < decoded.length; i++) {
        mono[i] += channelData[i] / channels;
      }
    }

    const downsampled = downsampleMono(
      mono,
      decoded.sampleRate,
      VOICE_SAMPLE_RATE
    );
    const wavBytes = encodePcmWav(downsampled, VOICE_SAMPLE_RATE);
    return new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  } finally {
    void ctx.close().catch(() => undefined);
  }
}
