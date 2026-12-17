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
  lineKey: string;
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
  const inboundListenerWsRef = useRef<WebSocket | null>(null);
  const inboundSessionIdRef = useRef<string | null>(null);
  const inboundConnectedRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playTimeRef = useRef(0);
  const pcmBufferRef = useRef<number[]>([]);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const cleanupAudio = useCallback(() => {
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
    pcmBufferRef.current = [];
    playTimeRef.current = 0;
    inboundListenerWsRef.current = null;
    inboundSessionIdRef.current = null;
    inboundConnectedRef.current = false;
  }, []);

  const cleanupMedia = useCallback(() => {
    cleanupAudio();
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
  }, [cleanupAudio]);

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

  const playPcmFrame = useCallback((data: ArrayBuffer) => {
    const ctx = audioCtxRef.current;
    if (!ctx || data.byteLength < 2) return;
    const int16 = new Int16Array(data);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 0x8000;
    }
    const buf = ctx.createBuffer(1, float32.length, TARGET_SAMPLE_RATE);
    buf.getChannelData(0).set(float32);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    const maxLead = ctx.currentTime + 0.2;
    const baseTime = playTimeRef.current > maxLead ? ctx.currentTime + 0.04 : playTimeRef.current;
    const startAt = Math.max(ctx.currentTime, baseTime);
    src.start(startAt);
    playTimeRef.current = startAt + buf.duration;
  }, []);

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

      // Create and resume AudioContext synchronously inside the user click gesture
      // so Chrome does not suspend audio capture/playback after the async API call.
      const audioCtx = new AudioContext();
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => {});
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
      } catch {
        void audioCtx.close().catch(() => {});
        toast.error('Microphone permission is required to make a voice call.');
        return;
      }

      setMuted(false);
      setActiveCall({
        runId: '',
        conversationId: params.conversationId,
        contactName: params.contactName,
        toNumber: params.toNumber,
        direction: 'outbound',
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
          roomKey?: string;
          error?: string;
          code?: string;
        };

        if (!res.ok || !data.call || !data.wsToken || !data.userId) {
          stream.getTracks().forEach((t) => t.stop());
          void audioCtx.close().catch(() => {});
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
        audioCtxRef.current = audioCtx;
        playTimeRef.current = audioCtx.currentTime;

        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const roomKey = data.roomKey || runId;
        const wsUrl = `${wsProto}//${window.location.host}/ws/agent-call?runId=${encodeURIComponent(runId)}&roomKey=${encodeURIComponent(roomKey)}&userId=${encodeURIComponent(data.userId)}&token=${encodeURIComponent(data.wsToken)}`;
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) {
            playPcmFrame(event.data);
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
          const processor = audioCtx.createScriptProcessor(1024, 1, 1);
          processorRef.current = processor;

          processor.onaudioprocess = (e) => {
            if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
            if (wsRef.current.bufferedAmount >= 3200) return;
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
    [activeCall, cleanupMedia, playPcmFrame],
  );

  const answerInboundOnSocket = useCallback(
    async (incoming: IncomingVoiceCall, listenerWs: WebSocket | undefined) => {
      if (activeCall && !TERMINAL_STATES.has(activeCall.state)) {
        toast.error('Another voice call is already in progress.');
        return;
      }
      if (!listenerWs || listenerWs.readyState !== WebSocket.OPEN) {
        toast.error('Call connection is not ready. Please try again.');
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

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
      } catch {
        if (listenerWs.readyState === WebSocket.OPEN) {
          listenerWs.send(JSON.stringify({ type: 'decline', sessionId: incoming.id }));
        }
        setActiveCall(null);
        toast.error('Microphone permission is required to answer a voice call.');
        return;
      }

      if (listenerWs.readyState !== WebSocket.OPEN) {
        stream.getTracks().forEach((t) => t.stop());
        setActiveCall(null);
        toast.error('Call is no longer available.');
        return;
      }

      try {
        mediaStreamRef.current = stream;
        const audioCtx = new AudioContext();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }
        audioCtxRef.current = audioCtx;
        playTimeRef.current = audioCtx.currentTime;
        inboundListenerWsRef.current = listenerWs;
        inboundSessionIdRef.current = incoming.id;
        inboundConnectedRef.current = false;

        const source = audioCtx.createMediaStreamSource(stream);
        const processor = audioCtx.createScriptProcessor(2048, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (e) => {
          const ws = inboundListenerWsRef.current;
          if (!ws || ws.readyState !== WebSocket.OPEN || !inboundConnectedRef.current) return;
          if (ws.bufferedAmount >= 3200) return;
          const input = e.inputBuffer.getChannelData(0);
          const samples = downsampleToInt16(input, audioCtx.sampleRate, TARGET_SAMPLE_RATE);
          const buf = pcmBufferRef.current;
          for (let i = 0; i < samples.length; i++) {
            buf.push(mutedRef.current ? 0 : samples[i]);
          }
          while (buf.length >= FRAME_SAMPLES) {
            const frame = new Int16Array(buf.splice(0, FRAME_SAMPLES));
            ws.send(frame.buffer);
          }
        };

        source.connect(processor);
        processor.connect(audioCtx.destination);

        listenerWs.send(JSON.stringify({ type: 'answer', sessionId: incoming.id }));
      } catch {
        stream.getTracks().forEach((t) => t.stop());
        cleanupAudio();
        if (listenerWs.readyState === WebSocket.OPEN) {
          listenerWs.send(JSON.stringify({ type: 'decline', sessionId: incoming.id }));
        }
        setActiveCall(null);
        toast.error('Failed to initialize audio for incoming call.');
      }
    },
    [activeCall, cleanupAudio],
  );

  const handleInboundBinary = useCallback(
    (data: ArrayBuffer) => {
      if (!inboundConnectedRef.current) return;
      playPcmFrame(data);
    },
    [playPcmFrame],
  );

  const handleInboundConnected = useCallback((sessionId: string) => {
    if (inboundSessionIdRef.current !== sessionId) return;
    inboundConnectedRef.current = true;
    setActiveCall((prev) =>
      prev && prev.runId === sessionId
        ? {
            ...prev,
            state: 'active',
            answeredAt: Date.now(),
          }
        : prev,
    );
  }, []);

  const handleInboundEnded = useCallback(
    (sessionId: string, reason?: string) => {
      if (inboundSessionIdRef.current !== sessionId) return;
      cleanupAudio();
      if (reason === 'answered_elsewhere') {
        toast.info('Call was answered by another agent.');
        setActiveCall(null);
      } else {
        setActiveCall((prev) =>
          prev && prev.runId === sessionId ? { ...prev, state: 'ended' } : prev,
        );
      }
    },
    [cleanupAudio],
  );

  const endCall = useCallback(async () => {
    const runId = activeCall?.runId;
    const direction = activeCall?.direction;
    if (direction === 'inbound') {
      const ws = inboundListenerWsRef.current;
      const sessionId = inboundSessionIdRef.current;
      if (ws && ws.readyState === WebSocket.OPEN && sessionId) {
        try {
          ws.send(JSON.stringify({ type: 'hangup', sessionId }));
        } catch {
          // ignore
        }
      }
      cleanupAudio();
      setActiveCall(null);
      return;
    }

    cleanupMedia();
    setActiveCall(null);
    if (runId) {
      try {
        await fetch(`/api/whatsapp/calls/${encodeURIComponent(runId)}`, {
          method: 'DELETE',
        });
      } catch {
        // ignore
      }
    }
  }, [activeCall?.runId, activeCall?.direction, cleanupAudio, cleanupMedia]);

  const toggleMute = useCallback(() => {
    setMuted((m) => !m);
  }, []);

  const dismissCall = useCallback(() => {
    if (activeCall?.direction === 'inbound') {
      cleanupAudio();
    } else {
      cleanupMedia();
    }
    setActiveCall(null);
  }, [activeCall?.direction, cleanupAudio, cleanupMedia]);

  return {
    activeCall,
    muted,
    elapsedSeconds,
    startCall,
    answerInboundOnSocket,
    handleInboundBinary,
    handleInboundConnected,
    handleInboundEnded,
    endCall,
    toggleMute,
    dismissCall,
  };
}
