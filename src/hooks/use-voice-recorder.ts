'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  blobToWavBlob,
  isInstagramNativeAudio,
  pickSupportedAudioMime,
  voiceNoteExtension,
} from '@/lib/media/voice-audio';

export type VoiceRecorderState = 'idle' | 'recording' | 'preview';

export interface VoiceRecording {
  blob: Blob;
  mimeType: string;
  extension: string;
  previewUrl: string;
  durationSeconds: number;
}

interface UseVoiceRecorderResult {
  state: VoiceRecorderState;
  elapsedSeconds: number;
  recording: VoiceRecording | null;
  error: string | null;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
  reset: () => void;
}

/**
 * Voice-note recording state machine: idle → recording → preview.
 * Picks an Instagram-compatible container when the browser supports one,
 * otherwise re-encodes the recording as WAV on stop.
 */
export function useVoiceRecorder(): UseVoiceRecorderResult {
  const [state, setState] = useState<VoiceRecorderState>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [recording, setRecording] = useState<VoiceRecording | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef<number>(0);
  const previewUrlRef = useRef<string | null>(null);

  const cleanup = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // already stopped
      }
    }
    recorderRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }, []);

  // Release mic + object URLs when the component unmounts
  useEffect(() => cleanup, [cleanup]);

  const reset = useCallback(() => {
    cleanup();
    setRecording(null);
    setElapsedSeconds(0);
    setState('idle');
  }, [cleanup]);

  const cancel = useCallback(() => {
    chunksRef.current = [];
    reset();
  }, [reset]);

  const start = useCallback(async () => {
    setError(null);
    if (state === 'recording') return;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError('Voice recording is not supported in this browser.');
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const denied =
        err instanceof DOMException &&
        (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      setError(
        denied
          ? 'Microphone permission denied. Allow mic access to record voice notes.'
          : 'Could not access the microphone.'
      );
      return;
    }

    streamRef.current = stream;
    chunksRef.current = [];

    const mimeType = pickSupportedAudioMime((mime) =>
      MediaRecorder.isTypeSupported(mime)
    );

    let recorder: MediaRecorder;
    try {
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
    } catch {
      // Fall back to browser default when explicit mime construction fails
      try {
        recorder = new MediaRecorder(stream);
      } catch {
        setError('Voice recording is not supported in this browser.');
        for (const track of stream.getTracks()) track.stop();
        streamRef.current = null;
        return;
      }
    }

    recorderRef.current = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onstop = () => {
      const chunks = chunksRef.current;
      chunksRef.current = [];
      const durationSeconds = Math.max(
        1,
        Math.round((Date.now() - startedAtRef.current) / 1000)
      );
      const recordedMime = recorder.mimeType || mimeType || 'audio/webm';
      const rawBlob = new Blob(chunks, { type: recordedMime });

      void (async () => {
        try {
          if (rawBlob.size === 0) {
            setError('Nothing was recorded. Try again.');
            setState('idle');
            return;
          }

          let finalBlob = rawBlob;
          let finalMime = recordedMime;
          if (!isInstagramNativeAudio(recordedMime)) {
            finalBlob = await blobToWavBlob(rawBlob);
            finalMime = 'audio/wav';
          }

          if (previewUrlRef.current) {
            URL.revokeObjectURL(previewUrlRef.current);
          }
          const previewUrl = URL.createObjectURL(finalBlob);
          previewUrlRef.current = previewUrl;

          setRecording({
            blob: finalBlob,
            mimeType: finalMime,
            extension: voiceNoteExtension(finalMime),
            previewUrl,
            durationSeconds,
          });
          setState('preview');
        } catch {
          setError('Could not process the recording. Try again.');
          setState('idle');
        }
      })();
    };

    startedAtRef.current = Date.now();
    setElapsedSeconds(0);
    timerRef.current = setInterval(() => {
      setElapsedSeconds(
        Math.floor((Date.now() - startedAtRef.current) / 1000)
      );
    }, 1000);

    recorder.start(250);
    setState('recording');
  }, [state]);

  const stop = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
  }, []);

  return {
    state,
    elapsedSeconds,
    recording,
    error,
    start,
    stop,
    cancel,
    reset,
  };
}
