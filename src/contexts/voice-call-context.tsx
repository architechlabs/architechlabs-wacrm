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
}

interface VoiceCallContextValue {
  activeCall: ActiveVoiceCall | null;
  incomingCall: IncomingVoiceCall | null;
  muted: boolean;
  elapsedSeconds: number;
  startCall: (params: {
    conversationId: string;
    whatsappConfigId?: string | null;
    contactName: string;
    toNumber: string;
  }) => Promise<void>;
  answerCall: (incoming: IncomingVoiceCall) => Promise<void>;
  declineCall: (incoming: IncomingVoiceCall) => Promise<void>;
  endCall: () => Promise<void>;
  toggleMute: () => void;
  dismissCall: () => void;
}

const VoiceCallContext = createContext<VoiceCallContextValue | null>(null);
const TERMINAL_STATES = new Set(['ended', 'rejected', 'cancelled']);

export function VoiceCallProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const voiceCall = useVoiceCall();
  const [incomingCall, setIncomingCall] = useState<IncomingVoiceCall | null>(null);

  const socketsRef = useRef<Map<string, WebSocket>>(new Map());
  const activeCallRef = useRef<ActiveVoiceCall | null>(null);
  const incomingCallRef = useRef<IncomingVoiceCall | null>(null);

  useEffect(() => {
    activeCallRef.current = voiceCall.activeCall;
  }, [voiceCall.activeCall]);

  useEffect(() => {
    incomingCallRef.current = incomingCall;
  }, [incomingCall]);

  useEffect(() => {
    if (!user) {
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
    const pingTimers = new Map<string, ReturnType<typeof setInterval>>();
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const closeAllSockets = () => {
      for (const t of reconnectTimers.values()) clearTimeout(t);
      reconnectTimers.clear();
      for (const t of pingTimers.values()) clearInterval(t);
      pingTimers.clear();
      for (const ws of socketsRef.current.values()) {
        try {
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
        const oldPing = pingTimers.get(line.lineKey);
        if (oldPing) clearInterval(oldPing);
        const pingId = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send('ping');
            } catch {
              // ignore
            }
          }
        }, 25000);
        pingTimers.set(line.lineKey, pingId);
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          voiceCall.handleInboundBinary(event.data);
          return;
        }
        if (typeof event.data !== 'string' || event.data === 'pong') return;

        let msg: {
          type?: string;
          sessionId?: string;
          lineKey?: string;
          fromNumber?: string;
          reason?: string;
        };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === 'ringing' && msg.sessionId) {
          const busyActive =
            activeCallRef.current && !TERMINAL_STATES.has(activeCallRef.current.state);
          const busyRinging = incomingCallRef.current !== null;
          if (busyActive || busyRinging) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'decline', sessionId: msg.sessionId }));
            }
            return;
          }
          setIncomingCall({
            id: msg.sessionId,
            lineKey: line.lineKey,
            whatsappConfigId: line.whatsappConfigId,
            conversationId: null,
            fromNumber: msg.fromNumber || 'Unknown',
            toNumber: line.displayPhoneNumber || line.verifiedName || 'WhatsApp',
            contactName: null,
            state: 'ringing',
            createdAt: new Date().toISOString(),
          });
          return;
        }

        if (msg.type === 'connected' && msg.sessionId) {
          voiceCall.handleInboundConnected(msg.sessionId);
          return;
        }

        if ((msg.type === 'answered_elsewhere' || msg.type === 'ended') && msg.sessionId) {
          setIncomingCall((prev) => (prev?.id === msg.sessionId ? null : prev));
          voiceCall.handleInboundEnded(
            msg.sessionId,
            msg.type === 'answered_elsewhere' ? 'answered_elsewhere' : msg.reason,
          );
        }
      };

      ws.onclose = () => {
        const pingId = pingTimers.get(line.lineKey);
        if (pingId) {
          clearInterval(pingId);
          pingTimers.delete(line.lineKey);
        }
        if (socketsRef.current.get(line.lineKey) === ws) {
          socketsRef.current.delete(line.lineKey);
        }
        if (cancelled) return;
        const delay = Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));
        const timer = setTimeout(() => {
          if (Date.now() + 60000 >= line.expiresAt) {
            void loadAndConnect();
          } else {
            connectLine(userId, line, attempt + 1);
          }
        }, delay);
        reconnectTimers.set(line.lineKey, timer);
      };
    };

    const loadAndConnect = async () => {
      if (cancelled) return;
      try {
        const res = await fetch('/api/whatsapp/calls/listener-tokens');
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { userId?: string; lines?: ListenerLine[] };
        if (cancelled || !data.userId || !Array.isArray(data.lines)) return;

        closeAllSockets();
        for (const line of data.lines) {
          connectLine(data.userId, line, 0);
        }

        if (data.lines.length > 0) {
          refreshTimer = setTimeout(() => {
            void loadAndConnect();
          }, 45 * 60 * 1000);
        }
      } catch {
        if (!cancelled) {
          refreshTimer = setTimeout(() => {
            void loadAndConnect();
          }, 10000);
        }
      }
    };

    void loadAndConnect();

    return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      closeAllSockets();
    };
  }, [
    user,
    voiceCall.handleInboundBinary,
    voiceCall.handleInboundConnected,
    voiceCall.handleInboundEnded,
  ]);

  const answerCall = useCallback(
    async (incoming: IncomingVoiceCall) => {
      setIncomingCall(null);
      const ws = socketsRef.current.get(incoming.lineKey);
      await voiceCall.answerInboundOnSocket(incoming, ws);
    },
    [voiceCall],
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
        startCall: voiceCall.startCall,
        answerCall,
        declineCall,
        endCall: voiceCall.endCall,
        toggleMute: voiceCall.toggleMute,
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
    throw new Error('useVoiceCallContext must be used inside VoiceCallProvider');
  }
  return ctx;
}
