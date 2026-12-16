'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { toast } from 'sonner';

export type VoiceCallUiState =
  | 'idle'
  | 'connecting'
  | 'queued'
  | 'requesting'
  | 'ringing'
  | 'active'
  | 'ended'
  | 'rejected'
  | 'cancelled'
  | 'uncertain';

export interface ActiveVoiceCall {
  runId: string;
  conversationId: string | null;
  contactName: string;
  toNumber: string;
  direction?: 'outbound' | 'inbound';
  state: VoiceCallUiState;
  failureCode: string | null;
  startedAt: number;
  answeredAt: number | null;
}

export interface IncomingVoiceCall {
  id: string;
  whatsappConfigId: string;
  conversationId: string | null;
  fromNumber: string;
  toNumber: string;
  contactName: string | null;
  state: VoiceCallUiState;
  createdAt: string;
}

const TARGET_SAMPLE_RATE = 8000;
const FRAME_SAMPLES = 160; // 20ms at 8kHz = 160 samples = 320 bytes PCM16LE
const TERMINAL_STATES = new Set<VoiceCallUiState>(['ended', 'rejected', 'cancelled']);

function downsampleToInt16(
  input: Float32Array,
  inputRate: number,
  targetRate: number,
): Int16Array {
  if (inputRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.floor((i + 1) * ratio), input.length);
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const avg = end > start ? sum / (end - start) : 0;
    const s = Math.max(-1, Math.min(1, avg));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export function useVoiceCall() {
  const [activeCall, setActiveCall] = useState<ActiveVoiceCall | null>(null);
  const [muted, setMuted] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const mutedRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playTimeRef = useRef(0);
  const pcmBufferRef = useRef<number[]>([]);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const cleanupMedia = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        wsRef.current.close(1000, 'Call ended');
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    pcmBufferRef.current = [];
    playTimeRef.current = 0;
  }, []);

  useEffect(() => {
    return () => cleanupMedia();
  }, [cleanupMedia]);

  // Live duration ticker while call is active
  useEffect(() => {
    if (!activeCall || activeCall.state !== 'active') {
      setElapsedSeconds(0);
      return;
    }
    const base = activeCall.answeredAt ?? Date.now();
    const tick = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - base) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [activeCall?.state, activeCall?.answeredAt]);

  const startCall = useCallback(
    async (params: {
      conversationId: string;
      whatsappConfigId?: string | null;
      contactName: string;
      toNumber: string;
    }) => {
      if (activeCall && !TERMINAL_STATES.has(activeCall.state)) {
        toast.error('Another voice call is already in progress.');
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        toast.error('Microphone permission is required to make a voice call.');
        return;
      }

      setMuted(false);
      setActiveCall({
        runId: '',
        conversationId: params.conversationId,
        contactName: params.contactName,
        toNumber: params.toNumber,
        state: 'connecting',
        failureCode: null,
        startedAt: Date.now(),
        answeredAt: null,
      });

      try {
        const res = await fetch('/api/whatsapp/calls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversation_id: params.conversationId,
            whatsapp_config_id: params.whatsappConfigId ?? undefined,
          }),
        });
        const data = (await res.json()) as {
          call?: { id: string; state: VoiceCallUiState; failure_code?: string | null };
          wsToken?: string;
          userId?: string;
          error?: string;
          code?: string;
        };

        if (!res.ok || !data.call || !data.wsToken || !data.userId) {
          stream.getTracks().forEach((t) => t.stop());
          setActiveCall(null);
          toast.error(data.error || 'Could not start voice call.');
          return;
        }

        const runId = data.call.id;
        setActiveCall((prev) =>
          prev
            ? {
                ...prev,
                runId,
                state: data.call!.state || 'queued',
                failureCode: data.call!.failure_code ?? null,
              }
            : null,
        );

        mediaStreamRef.current = stream;
        const audioCtx = new AudioContext();
        audioCtxRef.current = audioCtx;
        playTimeRef.current = audioCtx.currentTime;

        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${wsProto}//${window.location.host}/ws/agent-call?runId=${encodeURIComponent(runId)}&userId=${encodeURIComponent(data.userId)}&token=${encodeURIComponent(data.wsToken)}`;
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) {
            const ctx = audioCtxRef.current;
            if (!ctx || event.data.byteLength < 2) return;
            const int16 = new Int16Array(event.data);
            const float32 = new Float32Array(int16.length);
            for (let i = 0; i < int16.length; i++) {
              float32[i] = int16[i] / 0x8000;
            }
            const buf = ctx.createBuffer(1, float32.length, TARGET_SAMPLE_RATE);
            buf.getChannelData(0).set(float32);
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            const startAt = Math.max(ctx.currentTime, playTimeRef.current);
            src.start(startAt);
            playTimeRef.current = startAt + buf.duration;
          } else if (typeof event.data === 'string') {
            try {
              const msg = JSON.parse(event.data) as { type?: string };
              if (msg.type === 'simson_disconnected') {
                cleanupMedia();
                setActiveCall((prev) => (prev ? { ...prev, state: 'ended' } : null));
              }
            } catch {
              // ignore
            }
          }
        };

        ws.onopen = () => {
          const source = audioCtx.createMediaStreamSource(stream);
          const processor = audioCtx.createScriptProcessor(2048, 1, 1);
          processorRef.current = processor;

          processor.onaudioprocess = (e) => {
            if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
            const input = e.inputBuffer.getChannelData(0);
            const samples = downsampleToInt16(input, audioCtx.sampleRate, TARGET_SAMPLE_RATE);
            const buf = pcmBufferRef.current;
            for (let i = 0; i < samples.length; i++) {
              buf.push(mutedRef.current ? 0 : samples[i]);
            }
            while (buf.length >= FRAME_SAMPLES) {
              const frame = new Int16Array(buf.splice(0, FRAME_SAMPLES));
              wsRef.current.send(frame.buffer);
            }
          };

          source.connect(processor);
          processor.connect(audioCtx.destination);
        };

        // Poll call status to catch transitions even if webhook is delayed
        pollTimerRef.current = setInterval(async () => {
          try {
            const r = await fetch(`/api/whatsapp/calls/${encodeURIComponent(runId)}?refresh=1`);
            if (!r.ok) return;
            const d = (await r.json()) as {
              call?: { state: VoiceCallUiState; failure_code?: string | null };
            };
            if (!d.call) return;
            const nextState = d.call.state;
            setActiveCall((prev) => {
              if (!prev || prev.runId !== runId) return prev;
              return {
                ...prev,
                state: nextState,
                failureCode: d.call!.failure_code ?? prev.failureCode,
                answeredAt:
                  nextState === 'active' && !prev.answeredAt ? Date.now() : prev.answeredAt,
              };
            });
            if (TERMINAL_STATES.has(nextState)) {
              if (d.call.failure_code) {
                toast.error(`Call ended: ${d.call.failure_code.replace(/_/g, ' ')}`);
              }
              cleanupMedia();
            }
          } catch {
            // ignore transient poll errors
          }
        }, 2500);
      } catch {
        stream.getTracks().forEach((t) => t.stop());
        cleanupMedia();
        setActiveCall(null);
        toast.error('Failed to start voice call.');
      }
    },
    [activeCall, cleanupMedia],
  );

  const answerIncomingCall = useCallback(
    async (incoming: IncomingVoiceCall) => {
      if (activeCall && !TERMINAL_STATES.has(activeCall.state)) {
        toast.error('Another voice call is already in progress.');
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        toast.error('Microphone permission is required to answer a voice call.');
        return;
      }

      setMuted(false);
      setActiveCall({
        runId: incoming.id,
        conversationId: incoming.conversationId,
        contactName: incoming.contactName || incoming.fromNumber,
        toNumber: incoming.fromNumber,
        direction: 'inbound',
        state: 'connecting',
        failureCode: null,
        startedAt: Date.now(),
        answeredAt: null,
      });

      try {
        const res = await fetch(
          `/api/whatsapp/calls/${encodeURIComponent(incoming.id)}/answer`,
          { method: 'POST' },
        );
        const data = (await res.json()) as {
          call?: { id: string; state: VoiceCallUiState };
          wsToken?: string;
          userId?: string;
          roomKey?: string;
          error?: string;
        };

        if (!res.ok || !data.call || !data.wsToken || !data.userId || !data.roomKey) {
          stream.getTracks().forEach((t) => t.stop());
          setActiveCall(null);
          toast.error(data.error || 'Call is no longer available.');
          return;
        }

        const runId = data.call.id;
        setActiveCall((prev) =>
          prev
            ? {
                ...prev,
                runId,
                state: 'active',
                answeredAt: Date.now(),
              }
            : null,
        );

        mediaStreamRef.current = stream;
        const audioCtx = new AudioContext();
        audioCtxRef.current = audioCtx;
        playTimeRef.current = audioCtx.currentTime;

        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${wsProto}//${window.location.host}/ws/agent-call?runId=${encodeURIComponent(runId)}&roomKey=${encodeURIComponent(data.roomKey)}&userId=${encodeURIComponent(data.userId)}&token=${encodeURIComponent(data.wsToken)}`;
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) {
            const ctx = audioCtxRef.current;
            if (!ctx || event.data.byteLength < 2) return;
            const int16 = new Int16Array(event.data);
            const float32 = new Float32Array(int16.length);
            for (let i = 0; i < int16.length; i++) {
              float32[i] = int16[i] / 0x8000;
            }
            const buf = ctx.createBuffer(1, float32.length, TARGET_SAMPLE_RATE);
            buf.getChannelData(0).set(float32);
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            const startAt = Math.max(ctx.currentTime, playTimeRef.current);
            src.start(startAt);
            playTimeRef.current = startAt + buf.duration;
          } else if (typeof event.data === 'string') {
            try {
              const msg = JSON.parse(event.data) as { type?: string };
              if (msg.type === 'simson_disconnected') {
                cleanupMedia();
                setActiveCall((prev) => (prev ? { ...prev, state: 'ended' } : null));
              }
            } catch {
              // ignore
            }
          }
        };

        ws.onopen = () => {
          const source = audioCtx.createMediaStreamSource(stream);
          const processor = audioCtx.createScriptProcessor(2048, 1, 1);
          processorRef.current = processor;

          processor.onaudioprocess = (e) => {
            if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
            const input = e.inputBuffer.getChannelData(0);
            const samples = downsampleToInt16(input, audioCtx.sampleRate, TARGET_SAMPLE_RATE);
            const buf = pcmBufferRef.current;
            for (let i = 0; i < samples.length; i++) {
              buf.push(mutedRef.current ? 0 : samples[i]);
            }
            while (buf.length >= FRAME_SAMPLES) {
              const frame = new Int16Array(buf.splice(0, FRAME_SAMPLES));
              wsRef.current.send(frame.buffer);
            }
          };

          source.connect(processor);
          processor.connect(audioCtx.destination);
        };
      } catch {
        stream.getTracks().forEach((t) => t.stop());
        cleanupMedia();
        setActiveCall(null);
        toast.error('Failed to answer voice call.');
      }
    },
    [activeCall, cleanupMedia],
  );

  const declineIncomingCall = useCallback(async (callId: string) => {
    try {
      await fetch(`/api/whatsapp/calls/${encodeURIComponent(callId)}/decline`, {
        method: 'POST',
      });
    } catch {
      // ignore
    }
  }, []);

  const endCall = useCallback(async () => {
    const runId = activeCall?.runId;
    const direction = activeCall?.direction;
    cleanupMedia();
    setActiveCall(null);
    if (runId && direction !== 'inbound') {
      try {
        await fetch(`/api/whatsapp/calls/${encodeURIComponent(runId)}`, {
          method: 'DELETE',
        });
      } catch {
        // ignore
      }
    }
  }, [activeCall?.runId, activeCall?.direction, cleanupMedia]);

  const toggleMute = useCallback(() => {
    setMuted((m) => !m);
  }, []);

  const dismissCall = useCallback(() => {
    cleanupMedia();
    setActiveCall(null);
  }, [cleanupMedia]);

  return {
    activeCall,
    muted,
    elapsedSeconds,
    startCall,
    answerIncomingCall,
    declineIncomingCall,
    endCall,
    toggleMute,
    dismissCall,
  };
}
