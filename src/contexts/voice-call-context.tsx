'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  type ReactNode,
} from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import {
  useVoiceCall,
  type ActiveVoiceCall,
  type IncomingVoiceCall,
  type VoiceCallUiState,
} from '@/hooks/use-voice-call';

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

interface VoiceCallRow {
  id: string;
  whatsapp_config_id: string;
  conversation_id: string | null;
  from_number: string;
  to_number: string;
  direction?: string;
  state: VoiceCallUiState;
  created_at: string;
}

export function VoiceCallProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const voiceCall = useVoiceCall();
  const [incomingCall, setIncomingCall] = useState<IncomingVoiceCall | null>(null);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!user) {
      setIncomingCall(null);
      return;
    }

    const supabase = createClient();
    const channel = supabase
      .channel(`incoming-voice-calls:${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'voice_calls',
        },
        (payload) => {
          const row = payload.new as VoiceCallRow | undefined;
          if (!row || row.direction !== 'inbound') return;

          if (row.state === 'ringing') {
            setDismissedIds((prev) => {
              if (prev.has(row.id)) return prev;
              setIncomingCall({
                id: row.id,
                whatsappConfigId: row.whatsapp_config_id,
                conversationId: row.conversation_id,
                fromNumber: row.from_number,
                toNumber: row.to_number,
                contactName: null,
                state: row.state,
                createdAt: row.created_at,
              });
              return prev;
            });
          } else {
            setIncomingCall((prev) => (prev?.id === row.id ? null : prev));
          }
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [user]);

  const answerCall = useCallback(
    async (incoming: IncomingVoiceCall) => {
      setIncomingCall(null);
      await voiceCall.answerIncomingCall(incoming);
    },
    [voiceCall],
  );

  const declineCall = useCallback(
    async (incoming: IncomingVoiceCall) => {
      setDismissedIds((prev) => new Set(prev).add(incoming.id));
      setIncomingCall((prev) => (prev?.id === incoming.id ? null : prev));
      await voiceCall.declineIncomingCall(incoming.id);
    },
    [voiceCall],
  );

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
