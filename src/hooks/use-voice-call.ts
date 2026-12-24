'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { acceptsVoiceState } from '@/lib/simson/voice-state';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';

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
  /** Set for calls on a phone number; unset means WhatsApp. */
  channel?: 'phone';
  state: VoiceCallUiState;
  failureCode: string | null;
  startedAt: number;
  answeredAt: number | null;
}

export interface IncomingVoiceCall {
  id: string;
  lineKey: string;
  whatsappConfigId: string;
  channel?: 'phone';
  conversationId: string | null;
  fromNumber: string;
  toNumber: string;
  contactName: string | null;
  state: VoiceCallUiState;
  createdAt: string;
}

const workletURL = '/simson-audio-v1.js?v=2';
const terminal = new Set(['ended', 'rejected', 'cancelled']);
type Session = {
  ctx: AudioContext;
  node?: AudioWorkletNode;
  micSource?: MediaStreamAudioSourceNode;
  recordDest?: MediaStreamAudioDestinationNode;
  recorder?: MediaRecorder;
  recordChunks?: Blob[];
  recordingStartedAt?: number;
  stream?: MediaStream;
  ws?: WebSocket;
  id: string;
  inbound: boolean;
  ready: boolean;
  releaseAudio?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
};

function pickRecordingMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const type of [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

async function uploadRecording(
  runId: string,
  blob: Blob,
  durationSeconds: number
) {
  try {
    const form = new FormData();
    form.append('file', blob, `call-${runId}`);
    form.append(
      'duration_seconds',
      String(Math.max(0, Math.round(durationSeconds)))
    );
    const res = await fetch(
      `/api/whatsapp/calls/${encodeURIComponent(runId)}/recording`,
      { method: 'POST', body: form }
    );
    if (!res.ok) throw new Error();
    toast.success('Call recording saved.');
  } catch {
    toast.error('Could not save the call recording.');
  }
}

/** Stop an active MediaRecorder and upload the result (best-effort). */
function stopRecorder(s: Session, notify: (on: boolean) => void) {
  const rec = s.recorder;
  if (!rec) return;
  s.recorder = undefined;
  const startedAt = s.recordingStartedAt ?? Date.now();
  s.recordingStartedAt = undefined;
  const chunks = s.recordChunks ?? [];
  s.recordChunks = undefined;
  const mime = rec.mimeType || 'audio/webm';
  rec.onstop = () => {
    const blob = new Blob(chunks, { type: mime });
    const duration = (Date.now() - startedAt) / 1000;
    if (blob.size > 0 && duration >= 1 && s.id) {
      void uploadRecording(s.id, blob, duration);
    }
  };
  try {
    rec.stop();
  } catch {
    // already stopped
  }
  notify(false);
}

function send(ws: WebSocket | undefined, type: string, sessionId?: string) {
  if (ws?.readyState === WebSocket.OPEN)
    ws.send(JSON.stringify({ type, sessionId }));
}
async function cancelRun(id: string) {
  try {
    const r = await fetch('/api/whatsapp/calls/' + encodeURIComponent(id), {
      method: 'DELETE',
      keepalive: true,
    });
    if (!r.ok) throw new Error();
  } catch {
    toast.error(
      'Could not confirm hangup. Check call activity before redialing.'
    );
  }
}

export function useVoiceCall() {
  const [activeCall, setActiveCall] = useState<ActiveVoiceCall | null>(null);
  const [muted, setMuted] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [recording, setRecording] = useState(false);
  const live = useRef<Session | null>(null);
  const silenced = useRef(false);

  // Only prefetch the public processor. Microphone capture and AudioContext
  // creation stay inside the user's Call or Answer gesture.
  useEffect(() => {
    const preload = document.createElement('link');
    preload.rel = 'prefetch';
    preload.as = 'script';
    preload.crossOrigin = 'anonymous';
    preload.href = workletURL;
    document.head.appendChild(preload);
    return () => { preload.remove(); };
  }, []);

  const finish = useCallback((s: Session, cancel = false) => {
    if (live.current !== s) return;
    live.current = null;
    // Stop an in-flight recording first so the final chunks are captured
    // and uploaded before the audio graph is torn down.
    if (s.recorder) stopRecorder(s, setRecording);
    clearTimeout(s.timer);
    clearTimeout(s.deadline);
    s.releaseAudio?.();
    if (s.node) {
      s.node.port.close();
      s.node.disconnect();
    }
    s.micSource?.disconnect();
    s.stream?.getTracks().forEach((t) => t.stop());
    void s.ctx.close().catch(() => {});
    if (s.inbound) {
      if (cancel) send(s.ws, s.ready ? 'hangup' : 'decline', s.id);
    } else {
      if (cancel && s.id) void cancelRun(s.id);
      if (cancel) send(s.ws, 'stop');
      s.ws?.close(1000, 'Call ended');
    }
    setActiveCall((prev) =>
      cancel ? null : prev ? { ...prev, state: 'ended' } : null
    );
  }, []);
  useEffect(
    () => () => {
      if (live.current) finish(live.current, true);
    },
    [finish]
  );

  const answeredAt = activeCall?.answeredAt;
  useEffect(() => {
    if (!answeredAt || activeCall?.state !== 'active') {
      return;
    }
    const tick = () =>
      setElapsedSeconds(
        Math.max(0, Math.floor((Date.now() - answeredAt) / 1000))
      );

    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [answeredAt, activeCall?.state]);

  const applyOutboundState = useCallback(
    (
      runId: string,
      state: VoiceCallUiState,
      failureCode: string | null,
      answeredAtIso?: string | null
    ) => {
      const parsedAnswered = answeredAtIso ? Date.parse(answeredAtIso) : NaN;
      setActiveCall((prev) => {
        if (!prev || (prev.runId && prev.runId !== runId)) return prev;
        if (prev.direction !== 'outbound' || !acceptsVoiceState(prev.state, state))
          return prev;
        return {
          ...prev,
          runId,
          state,
          failureCode,
          answeredAt:
            state === 'active'
              ? (Number.isFinite(parsedAnswered) ? parsedAnswered : prev.answeredAt ?? Date.now())
              : prev.answeredAt,
        };
      });
    },
    []
  );

  // Late contact-name resolution for inbound calls: the caller lookup in
  // the DO can finish after the agent already answered, so the name has
  // to patch the active call card directly.
  const setInboundContactName = useCallback(
    (sessionId: string, contactName: string) => {
      setActiveCall((prev) =>
        prev &&
        prev.direction === 'inbound' &&
        prev.runId === sessionId
          ? { ...prev, contactName }
          : prev
      );
    },
    []
  );

  const activeOutboundRunId =
    activeCall?.direction === 'outbound' &&
    activeCall.runId &&
    !terminal.has(activeCall.state)
      ? activeCall.runId
      : null;

  useEffect(() => {
    if (!activeOutboundRunId) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`voice-call-${activeOutboundRunId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'voice_calls',
          filter: `id=eq.${activeOutboundRunId}`,
        },
        (payload) => {
          const row = payload.new as {
            id?: string;
            state?: VoiceCallUiState;
            failure_code?: string | null;
            answered_at?: string | null;
          };
          if (!row?.id || !row.state) return;
          const s = live.current;
          if (!s || s.inbound || s.id !== row.id) return;
          if (s && s.id === row.id) {
            if (terminal.has(row.state)) {
              finish(s);
              if (row.failure_code) {
                toast.error(voiceFailureLabel(row.failure_code));
              }
            } else if (row.state === 'active' && !s.ready && !s.deadline) {
              s.deadline = setTimeout(() => {
                if (live.current === s) {
                  finish(s, true);
                  toast.error(
                    'Audio connection lost. Check the network before redialing.'
                  );
                }
              }, 5000);
            }
          }
          applyOutboundState(
            row.id,
            row.state,
            row.failure_code ?? null,
            row.answered_at
          );
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [activeOutboundRunId, applyOutboundState, finish]);

  const prepare = useCallback(
    async (call: ActiveVoiceCall, listener?: WebSocket) => {
      if (live.current) {
        toast.error('Another call is in progress.');
        return;
      }
      const inbound = call.direction === 'inbound';
      let ctx: AudioContext;
      try {
        ctx = new AudioContext({ latencyHint: 'interactive' });
      } catch {
        toast.error('Browser audio is unavailable.');
        return;
      }
      const s: Session = {
        ctx,
        inbound,
        ready: false,
        id: call.runId,
        ws: listener,
      };
      live.current = s;
      silenced.current = false;
      setMuted(false);
      setElapsedSeconds(0);
      setActiveCall(call);
      try {
        const mic = navigator.mediaDevices
          .getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          })
          .then((stream) => {
            if (live.current !== s) stream.getTracks().forEach((t) => t.stop());
            else s.stream = stream;
          });
        await Promise.all([
          mic,
          ctx.resume(),
          ctx.audioWorklet.addModule(workletURL),
        ]);
        if (live.current !== s || !s.stream) return;
        const track = s.stream.getAudioTracks()[0];
        if (!track || track.readyState !== 'live' || ctx.state !== 'running')
          throw new Error('Audio not ready');
        const resume = () => {
          if (live.current === s && ctx.state !== 'running' && ctx.state !== 'closed')
            void ctx.resume().catch(() => {});
        };
        const interrupted = () => {
          if (live.current !== s || ctx.state === 'running') return;
          resume();
          toast.warning('Call audio paused. Tap to resume.', {
            id: 'simson-audio-paused',
            action: { label: 'Resume audio', onClick: resume },
          });
        };
        const micLost = () => {
          if (live.current !== s) return;
          finish(s, true);
          toast.error('Microphone disconnected. Reconnect it before redialing.');
        };
        track.addEventListener('ended', micLost);
        ctx.onstatechange = () => {
          if (ctx.state === 'running') toast.dismiss('simson-audio-paused');
          else interrupted();
        };
        document.addEventListener('visibilitychange', resume);
        window.addEventListener('pointerdown', resume);
        s.releaseAudio = () => {
          ctx.onstatechange = null;
          track.removeEventListener('ended', micLost);
          document.removeEventListener('visibilitychange', resume);
          window.removeEventListener('pointerdown', resume);
          toast.dismiss('simson-audio-paused');
        };
        const node = new AudioWorkletNode(ctx, 'simson-audio', {
          outputChannelCount: [1],
          channelCount: 1,
          channelCountMode: 'explicit',
        });
        s.node = node;
        node.onprocessorerror = () => {
          if (live.current === s) {
            finish(s, true);
            toast.error('Audio processing stopped.');
          }
        };
        node.port.onmessage = ({
          data,
        }: {
          data: { pcm: ArrayBuffer; time: number };
        }) => {
          const ws = s.ws;
          if (
            live.current !== s ||
            !s.ready ||
            ws?.readyState !== WebSocket.OPEN
          )
            return;
          // Never flush old microphone audio in a burst after a stalled tab.
          if (ctx.currentTime - data.time > 0.06 || ws.bufferedAmount >= 960)
            return;
          if (silenced.current) new Uint8Array(data.pcm).fill(0);
          ws.send(data.pcm);
        };
        const micSource = ctx.createMediaStreamSource(s.stream);
        s.micSource = micSource;
        micSource.connect(node);
        node.connect(ctx.destination);
        // Recording tap: mix the microphone with the remote party's audio
        // (the worklet's output) — Web Audio sums both inputs.
        const recordDest = ctx.createMediaStreamDestination();
        micSource.connect(recordDest);
        node.connect(recordDest);
        s.recordDest = recordDest;
        return s;
      } catch {
        if (live.current === s) {
          finish(s, true);
          toast.error('Check microphone permission and browser audio support.');
        }
      }
    },
    [finish]
  );

  const play = useCallback((data: ArrayBuffer, ws: WebSocket) => {
    const s = live.current;
    if (
      s?.ready &&
      s.ws === ws &&
      s.ctx.state === 'running' &&
      data.byteLength === 320
    )
      s.node?.port.postMessage(data, [data]);
  }, []);

  const startCall = useCallback(
    async (params: {
      conversationId?: string | null;
      phone?: string;
      name?: string;
      contactId?: string;
      whatsappConfigId?: string | null;
      /** Call from this phone number instead of a WhatsApp line. */
      phoneLineId?: string;
      contactName: string;
      toNumber: string;
    }): Promise<string | null> => {
      const s = await prepare({
        runId: '',
        conversationId: params.conversationId ?? null,
        contactName: params.contactName,
        toNumber: params.toNumber,
        direction: 'outbound',
        channel: params.phoneLineId ? 'phone' : undefined,
        state: 'connecting',
        failureCode: null,
        startedAt: Date.now(),
        answeredAt: null,
      });
      if (!s || live.current !== s) return null;
      setActiveCall((prev) =>
        prev && live.current === s ? { ...prev, state: 'queued' } : prev
      );
      try {
        const res = await fetch('/api/whatsapp/calls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversation_id: params.conversationId ?? undefined,
            phone: params.phone,
            name: params.name,
            contact_id: params.contactId,
            whatsapp_config_id: params.whatsappConfigId ?? undefined,
            phone_line_id: params.phoneLineId,
          }),
        });
        const d = await res.json();
        s.id = d.call?.id || '';
        const resolvedConversationId: string | null =
          d.call?.conversation_id ?? null;
        if (live.current !== s) {
          if (s.id) void cancelRun(s.id);
          return null;
        }
        if (
          !res.ok ||
          !s.id ||
          !d.wsToken ||
          !d.userId ||
          terminal.has(d.call.state)
        ) {
          finish(s, !!s.id && !terminal.has(d.call.state));
          toast.error(
            d.error || d.call?.failure_code || 'Could not start the call.'
          );
          return null;
        }
        applyOutboundState(
          s.id,
          d.call.state,
          d.call.failure_code,
          d.call.answered_at
        );
        let isActive = d.call.state === 'active';
        const url = new URL('/ws/agent-call', location.href);
        url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        url.search = new URLSearchParams({
          runId: s.id,
          roomKey: s.id,
          userId: d.userId,
          token: d.wsToken,
        }).toString();
        const ws = new WebSocket(url);
        s.ws = ws;
        ws.binaryType = 'arraybuffer';
        const fail = (message?: string) => {
          if (live.current !== s) return;
          finish(s, true);
          toast.error(
            typeof message === 'string'
              ? message
              : 'Audio connection lost. Check the network before redialing.'
          );
        };
        const onSocketFail = () => fail();
        ws.onclose = onSocketFail;
        ws.onerror = onSocketFail;
        s.deadline = setTimeout(
          () => fail('Could not connect to call audio room. Please try again.'),
          10000
        );
        ws.onopen = () => {
          clearTimeout(s.deadline);
          s.deadline = setTimeout(
            () =>
              fail(
                'Voice bridge did not connect in time. Check the Simson media bridge and try again.'
              ),
            15000
          );
        };
        ws.onmessage = (e) => {
          if (live.current !== s) return;
          if (e.data instanceof ArrayBuffer) {
            play(e.data, ws);
            return;
          }
          let msg;
          try {
            msg = JSON.parse(e.data);
          } catch {
            return;
          }
          if (msg.type === 'simson_connected') {
            if (s.ctx.state !== 'running') void s.ctx.resume().catch(() => {});
            s.ready = true;
            // Only advance the card once both authenticated sockets are ready.
            applyOutboundState(s.id, 'requesting', null);
            clearTimeout(s.deadline);
          }
          if (msg.type === 'simson_disconnected') {
            finish(s);
            void fetch('/api/whatsapp/calls/' + s.id + '?refresh=1')
              .then((r) => (r.ok ? r.json() : null))
              .then((data) => {
                if (live.current) return;
                if (data?.call) {
                  applyOutboundState(
                    s.id,
                    data.call.state || 'ended',
                    data.call.failure_code ?? null,
                    data.call.answered_at
                  );
                }
                if (data?.call?.failure_code)
                  toast.error(
                    voiceFailureLabel(data.call.failure_code)
                  );
              })
              .catch(() => {});
          }
        };
        let checks = 0;
        const poll = async () => {
          if (live.current !== s) return;
          try {
            const r = await fetch(
              '/api/whatsapp/calls/' + s.id + '?refresh=1',
              { signal: AbortSignal.timeout(8000) }
            );
            const { call } = await r.json();
            if (live.current !== s) return;
            if ([401, 403, 404].includes(r.status)) {
              fail();
              return;
            }
            if (r.ok && call?.id === s.id) {
              isActive ||= call.state === 'active';
              if (terminal.has(call.state)) {
                finish(s);
                if (call.failure_code)
                  toast.error(voiceFailureLabel(call.failure_code));
              } else if (call.state === 'active' && !s.ready) {
                if (!s.deadline) s.deadline = setTimeout(() => fail(), 5000);
              }
              applyOutboundState(
                s.id,
                call.state,
                call.failure_code,
                call.answered_at
              );
            }
          } catch {
            /* transient status failure, media can continue */
          }
          if (live.current === s) {
            checks++;
            // Check quickly while it can still be ringing, so pickup shows at once.
            s.timer = setTimeout(poll, isActive ? 5000 : checks < 60 ? 700 : 1800);
          }
        };
        s.timer = setTimeout(poll, 300);
        return resolvedConversationId;
      } catch {
        if (live.current === s) {
          finish(s, true);
          toast.error('Could not start the call.');
        }
        return null;
      }
    },
    [prepare, finish, play, applyOutboundState]
  );

  const answerInboundOnSocket = useCallback(
    async (incoming: IncomingVoiceCall, ws?: WebSocket) => {
      if (ws?.readyState !== WebSocket.OPEN) {
        toast.error('Call is no longer available.');
        return;
      }
      const s = await prepare(
        {
          runId: incoming.id,
          conversationId: incoming.conversationId,
          contactName: incoming.contactName || incoming.fromNumber,
          toNumber: incoming.fromNumber,
          direction: 'inbound',
          channel: incoming.channel,
          state: 'connecting',
          failureCode: null,
          startedAt: Date.now(),
          answeredAt: null,
        },
        ws
      );
      if (!s || live.current !== s) return;
      if (ws.readyState !== WebSocket.OPEN) {
        finish(s);
        return;
      }
      send(ws, 'answer', s.id);
      s.deadline = setTimeout(() => {
        if (live.current === s && !s.ready) finish(s, true);
      }, 8000);
    },
    [prepare, finish]
  );

  const handleInboundConnected = useCallback((id: string) => {
    const s = live.current;
    if (!s?.inbound || s.id !== id) return;
    clearTimeout(s.deadline);
    s.ready = true;
    setActiveCall((prev) =>
      prev ? { ...prev, state: 'active', answeredAt: Date.now() } : null
    );
  }, []);
  const handleInboundEnded = useCallback(
    (id: string, reason?: string) => {
      const s = live.current;
      if (!s?.inbound || s.id !== id) return;
      finish(s);
      if (reason === 'answered_elsewhere')
        toast.info('Another agent answered.');
    },
    [finish]
  );
  const disconnect = useCallback(
    (ws: WebSocket) => {
      const s = live.current;
      if (s?.inbound && s.ws === ws) finish(s);
    },
    [finish]
  );
  const endCall = useCallback(async () => {
    if (live.current) finish(live.current, true);
    else setActiveCall(null);
  }, [finish]);
  const toggleMute = useCallback(() => {
    silenced.current = !silenced.current;
    setMuted(silenced.current);
  }, []);
  const startRecording = useCallback(() => {
    const s = live.current;
    if (!s || s.recorder || !s.recordDest) return;
    if (!s.ready || s.ctx.state !== 'running') {
      toast.error('Recording can start once the call is connected.');
      return;
    }
    const mime = pickRecordingMime();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(
        s.recordDest.stream,
        mime ? { mimeType: mime } : undefined
      );
    } catch {
      toast.error('Call recording is not supported in this browser.');
      return;
    }
    const chunks: Blob[] = [];
    s.recordChunks = chunks;
    rec.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    s.recorder = rec;
    s.recordingStartedAt = Date.now();
    rec.start(1000);
    setRecording(true);
  }, []);
  const stopRecording = useCallback(() => {
    const s = live.current;
    if (s) stopRecorder(s, setRecording);
  }, []);
  return {
    activeCall,
    muted,
    elapsedSeconds,
    recording,
    startCall,
    answerInboundOnSocket,
    handleInboundBinary: play,
    handleInboundConnected,
    handleInboundEnded,
    disconnect,
    endCall,
    toggleMute,
    startRecording,
    stopRecording,
    setInboundContactName,
    dismissCall: endCall,
  };
}

export function voiceFailureLabel(code: string) {
  if (code === 'browser_audio_not_configured')
    return 'This number is not set up for browser calling yet.';
  if (code === 'submission_not_found') return 'Simson did not receive this call. The recipient was not dialed.';
  if (code === 'whatsapp_permission_required')
    return 'This person has not allowed calls from this WhatsApp number yet, so the call was not placed.';
  if (code === 'whatsapp_payment_issue')
    return 'Meta refused the call because of a payment problem. Fix billing for this number in WhatsApp Manager.';
  if (code === 'call_rejected')
    return 'The call was rejected before pickup. Check this sender in Simson Call activity for the reason.';
  return String(code).replaceAll('_', ' ');
}
