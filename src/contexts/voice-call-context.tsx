'use client';

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
} from 'react';
import { useAuth } from '@/hooks/use-auth';
import { usePermission } from '@/hooks/use-permission';
import {
  useVoiceCall,
  type ActiveVoiceCall,
  type IncomingVoiceCall,
} from '@/hooks/use-voice-call';

interface ListenerLine {
  whatsappConfigId: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  lineKey: string;
  token: string;
  expiresAt: number;
  channel?: 'phone';
}

interface VoiceCallContextValue {
  activeCall: ActiveVoiceCall | null;
  incomingCall: IncomingVoiceCall | null;
  muted: boolean;
  elapsedSeconds: number;
  recording: boolean;
  startCall: (params: {
    conversationId?: string | null;
    phone?: string;
    name?: string;
    contactId?: string;
    whatsappConfigId?: string | null;
    phoneLineId?: string;
    contactName: string;
    toNumber: string;
  }) => Promise<string | null>;
  answerCall: (incoming: IncomingVoiceCall) => Promise<void>;
  declineCall: (incoming: IncomingVoiceCall) => Promise<void>;
  endCall: () => Promise<void>;
  toggleMute: () => void;
  startRecording: () => void;
  stopRecording: () => void;
  dismissCall: () => void;
}

const VoiceCallContext = createContext<VoiceCallContextValue | null>(null);
const TERMINAL_STATES = new Set(['ended', 'rejected', 'cancelled']);

export function VoiceCallProvider({ children }: { children: ReactNode }) {
  const { user, accountId } = useAuth();
  const userId = user?.id;
  // Incoming-call listener sockets are only opened for members allowed to
  // answer calls. Without this gate every signed-in user polled the
  // listener-token endpoint and looped on 403 retries.
  const canReceiveCalls = usePermission('calls.receive');
  const voiceCall = useVoiceCall();
  const [incomingCall, setIncomingCall] = useState<IncomingVoiceCall | null>(
    null
  );

  const socketsRef = useRef<Map<string, WebSocket>>(new Map());
  const activeCallRef = useRef<ActiveVoiceCall | null>(null);
  const incomingCallRef = useRef<IncomingVoiceCall | null>(null);

  useEffect(() => {
    activeCallRef.current = voiceCall.activeCall;
  }, [voiceCall.activeCall]);

  useEffect(() => {
    incomingCallRef.current = incomingCall;
  }, [incomingCall]);

  const {
    disconnect,
    endCall,
    handleInboundBinary,
    handleInboundConnected,
    handleInboundEnded,
    setInboundContactName,
  } = voiceCall;
  useEffect(() => {
    if (!userId || !accountId || !canReceiveCalls) {
      setIncomingCall(null);
      for (const ws of socketsRef.current.values()) {
        try {
          ws.close(1000, 'Signed out');
        } catch {
          // ignore
        }
      }
      socketsRef.current.clear();
      return;
    }

    let cancelled = false;
    const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const probes = new Map<WebSocket, ReturnType<typeof setTimeout>>();
    const acknowledge = (ws: WebSocket) => {
      clearTimeout(probes.get(ws));
      probes.delete(ws);
    };
    const probe = (ws: WebSocket) => {
      if (ws.readyState !== WebSocket.OPEN || probes.has(ws)) return;
      try {
        ws.send('ping');
        probes.set(ws, setTimeout(() => {
          probes.delete(ws);
          // Any traffic, including call audio, counts as a response.
          if (!cancelled && document.visibilityState === 'visible' &&
              ws.readyState === WebSocket.OPEN)
            ws.close(4000, 'Listener heartbeat expired');
        }, 8000));
      } catch {
        ws.close();
      }
    };
    const pingTimers = new Map<string, ReturnType<typeof setInterval>>();
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const closeAllSockets = () => {
      for (const ws of probes.keys()) acknowledge(ws);
      for (const t of reconnectTimers.values()) clearTimeout(t);
      reconnectTimers.clear();
      for (const t of pingTimers.values()) clearInterval(t);
      pingTimers.clear();
      for (const ws of socketsRef.current.values()) {
        try {
          disconnect(ws);
          ws.close(1000, 'Reconnect');
        } catch {
          // ignore
        }
      }
      socketsRef.current.clear();
    };

    const connectLine = (userId: string, line: ListenerLine, attempt = 0) => {
      if (cancelled) return;
      const existing = socketsRef.current.get(line.lineKey);
      if (existing) {
        try {
          existing.close(1000, 'Replacing');
        } catch {
          // ignore
        }
      }

      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProto}//${window.location.host}/ws/agent-listen?lineKey=${encodeURIComponent(line.lineKey)}&userId=${encodeURIComponent(userId)}&token=${encodeURIComponent(line.token)}`;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      socketsRef.current.set(line.lineKey, ws);

      ws.onopen = () => {
        attempt = 0;
        clearTimeout(reconnectTimers.get(line.lineKey));
        reconnectTimers.delete(line.lineKey);
        const oldPing = pingTimers.get(line.lineKey);
        if (oldPing) clearInterval(oldPing);
        const pingId = setInterval(() => probe(ws), 25000);
        pingTimers.set(line.lineKey, pingId);
      };

      ws.onmessage = (event) => {
        acknowledge(ws);
        if (cancelled || socketsRef.current.get(line.lineKey) !== ws) return;
        if (event.data instanceof ArrayBuffer) {
          handleInboundBinary(event.data, ws);
          return;
        }
        if (typeof event.data !== 'string' || event.data === 'pong') return;

        let msg: {
          type?: string;
          sessionId?: string;
          lineKey?: string;
          fromNumber?: string;
          contactName?: string;
          reason?: string;
        };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        // The DO resolves the caller's contact right after the ring goes
        // out; the name arrives as a follow-up and replaces the number on
        // the ringing card (or on the active call card if already answered).
        if (msg.type === 'caller_contact' && msg.sessionId && msg.contactName) {
          if (incomingCallRef.current?.id === msg.sessionId) {
            const next = {
              ...incomingCallRef.current,
              contactName: msg.contactName,
            };
            incomingCallRef.current = next;
            setIncomingCall(next);
          } else if (activeCallRef.current?.runId === msg.sessionId) {
            setInboundContactName(msg.sessionId, msg.contactName);
          }
          return;
        }

        if (msg.type === 'ringing' && msg.sessionId) {
          const busyActive =
            activeCallRef.current &&
            !TERMINAL_STATES.has(activeCallRef.current.state);
          const busyRinging = incomingCallRef.current !== null;
          if (busyActive || busyRinging) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({ type: 'decline', sessionId: msg.sessionId })
              );
            }
            return;
          }
          incomingCallRef.current = {
            id: msg.sessionId,
            lineKey: line.lineKey,
            whatsappConfigId: line.whatsappConfigId,
            channel: line.channel,
            conversationId: null,
            fromNumber: msg.fromNumber || 'Unknown',
            toNumber:
              line.displayPhoneNumber || line.verifiedName || 'WhatsApp',
            contactName: null,
            state: 'ringing',
            createdAt: new Date().toISOString(),
          };
          setIncomingCall(incomingCallRef.current);
          return;
        }

        if (msg.type === 'connected' && msg.sessionId) {
          handleInboundConnected(msg.sessionId);
          return;
        }

        if (
          (msg.type === 'answered_elsewhere' || msg.type === 'ended') &&
          msg.sessionId
        ) {
          if (incomingCallRef.current?.id === msg.sessionId) incomingCallRef.current = null;
          setIncomingCall((prev) => (prev?.id === msg.sessionId ? null : prev));
          handleInboundEnded(
            msg.sessionId,
            msg.type === 'answered_elsewhere'
              ? 'answered_elsewhere'
              : msg.reason
          );
        }
      };

      ws.onclose = () => {
        acknowledge(ws);
        if (cancelled || socketsRef.current.get(line.lineKey) !== ws) return;
        disconnect(ws);
        setIncomingCall((prev) =>
          prev?.lineKey === line.lineKey ? null : prev
        );
        const pingId = pingTimers.get(line.lineKey);
        if (pingId) {
          clearInterval(pingId);
          pingTimers.delete(line.lineKey);
        }
        if (socketsRef.current.get(line.lineKey) === ws) {
          socketsRef.current.delete(line.lineKey);
        }
        if (cancelled) return;
        const delay = Math.min(5000, 350 * 2 ** Math.min(attempt, 7));
        const timer = setTimeout(() => {
          if (cancelled || socketsRef.current.has(line.lineKey)) return;
          if (Date.now() + 60000 >= line.expiresAt) {
            void loadAndConnect();
          } else {
            connectLine(userId, line, attempt + 1);
          }
        }, delay);
        reconnectTimers.set(line.lineKey, timer);
      };
    };

    let loading = false;
    const loadAndConnect = async () => {
      if (cancelled || loading) return;
      loading = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      try {
        const res = await fetch('/api/whatsapp/calls/listener-tokens', { signal: AbortSignal.timeout(10000) });
        if (cancelled) return;
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) closeAllSockets();
          throw new Error('Listener authorization unavailable');
        }
        const data = (await res.json()) as {
          userId?: string;
          lines?: ListenerLine[];
        };
        if (cancelled || !data.userId || !Array.isArray(data.lines)) return;

        if (data.userId !== userId) {
          closeAllSockets();
          return;
        }
        for (const [key, timer] of reconnectTimers) {
          if (!data.lines.some((line) => line.lineKey === key)) {
            clearTimeout(timer);
            reconnectTimers.delete(key);
          }
        }
        for (const [key, socket] of socketsRef.current) {
          if (!data.lines.some((line) => line.lineKey === key)) {
            const ping = pingTimers.get(key);
            if (ping) clearInterval(ping);
            pingTimers.delete(key);
            socketsRef.current.delete(key);
            disconnect(socket);
            socket.close(1000, 'Line access removed');
          }
        }
        for (const line of data.lines) {
          if (socketsRef.current.has(line.lineKey)) continue;
          connectLine(data.userId, line, 0);
        }

        if (refreshTimer) clearTimeout(refreshTimer);
        {
          refreshTimer = setTimeout(
            () => {
              void loadAndConnect();
            },
            data.lines.length ? 2 * 60 * 1000 : 30000
          );
        }
      } catch {
        if (!cancelled) {
          refreshTimer = setTimeout(() => {
            void loadAndConnect();
          }, 10000);
        }
      } finally {
        loading = false;
      }
    };

    const recover = () => {
      if (document.visibilityState !== 'visible' || cancelled) return;
      for (const ws of socketsRef.current.values()) {
        acknowledge(ws);
        probe(ws);
      }
      // A synced line can be new even while another line is online.
      void loadAndConnect();
    };
    window.addEventListener('online', recover);
    document.addEventListener('visibilitychange', recover);
    void loadAndConnect();

    return () => {
      cancelled = true;
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', recover);
      void endCall();
      setIncomingCall(null);
      if (refreshTimer) clearTimeout(refreshTimer);
      closeAllSockets();
    };
  }, [
    userId,
    accountId,
    canReceiveCalls,
    endCall,
    disconnect,
    handleInboundBinary,
    handleInboundConnected,
    handleInboundEnded,
    setInboundContactName,
  ]);

  const answerCall = useCallback(
    async (incoming: IncomingVoiceCall) => {
      setIncomingCall(null);
      const ws = socketsRef.current.get(incoming.lineKey);
      await voiceCall.answerInboundOnSocket(incoming, ws);
    },
    [voiceCall]
  );

  const declineCall = useCallback(async (incoming: IncomingVoiceCall) => {
    setIncomingCall((prev) => (prev?.id === incoming.id ? null : prev));
    const ws = socketsRef.current.get(incoming.lineKey);
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'decline', sessionId: incoming.id }));
      } catch {
        // ignore
      }
    }
  }, []);

  return (
    <VoiceCallContext.Provider
      value={{
        activeCall: voiceCall.activeCall,
        incomingCall,
        muted: voiceCall.muted,
        elapsedSeconds: voiceCall.elapsedSeconds,
        recording: voiceCall.recording,
        startCall: voiceCall.startCall,
        answerCall,
        declineCall,
        endCall: voiceCall.endCall,
        toggleMute: voiceCall.toggleMute,
        startRecording: voiceCall.startRecording,
        stopRecording: voiceCall.stopRecording,
        dismissCall: voiceCall.dismissCall,
      }}
    >
      {children}
    </VoiceCallContext.Provider>
  );
}

export function useVoiceCallContext(): VoiceCallContextValue {
  const ctx = useContext(VoiceCallContext);
  if (!ctx) {
    throw new Error(
      'useVoiceCallContext must be used inside VoiceCallProvider'
    );
  }
  return ctx;
}
