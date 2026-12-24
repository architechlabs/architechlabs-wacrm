'use client';

import { Mic, MicOff, X, Phone, Square } from 'lucide-react';
import { voiceFailureLabel, type ActiveVoiceCall } from '@/hooks/use-voice-call';
import { usePermission } from '@/hooks/use-permission';
import { cn } from '@/lib/utils';
import { DraggableCallCard } from './draggable-call-card';

interface ActiveCallBarProps {
  call: ActiveVoiceCall;
  muted: boolean;
  elapsedSeconds: number;
  recording: boolean;
  onToggleMute: () => void;
  onToggleRecording: () => void;
  onEndCall: () => void;
  onDismiss: () => void;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// The status line is one truncated row; the full sentence goes in the toast.
const shortFailures: Record<string, string> = {
  call_rejected: 'Could not connect',
  whatsapp_permission_required: 'Calls not allowed by this person',
  whatsapp_payment_issue: 'Meta payment problem',
};

function statusLabel(call: ActiveVoiceCall, elapsedSeconds: number): string {
  switch (call.state) {
    case 'connecting':
      return 'Preparing audio…';
    case 'queued':
      return 'Connecting audio…';
    case 'requesting':
      return 'Dialing…';
    case 'ringing':
      return call.direction === 'outbound' && call.channel !== 'phone'
        ? 'Calling on WhatsApp…'
        : 'Ringing…';
    case 'active':
      return formatDuration(elapsedSeconds);
    case 'ended':
      if (call.failureCode && shortFailures[call.failureCode])
        return shortFailures[call.failureCode];
      return call.failureCode
        ? `Ended (${voiceFailureLabel(call.failureCode)})`
        : 'Call ended';
    case 'cancelled':
      return 'Call cancelled';
    case 'rejected':
      if (call.failureCode && shortFailures[call.failureCode])
        return shortFailures[call.failureCode];
      return call.failureCode
        ? `Failed (${voiceFailureLabel(call.failureCode)})`
        : 'Call rejected';
    case 'uncertain':
      return 'Call status uncertain';
    default:
      return call.state;
  }
}

function getInitials(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function ActiveCallBar({
  call,
  muted,
  elapsedSeconds,
  recording,
  onToggleMute,
  onToggleRecording,
  onEndCall,
  onDismiss,
}: ActiveCallBarProps) {
  const canRecord = usePermission('calls.recordings');
  const isTerminal =
    call.state === 'ended' || call.state === 'rejected' || call.state === 'cancelled';
  const initials = getInitials(call.contactName);

  return (
    <DraggableCallCard ariaLabel="Active voice call">
      <div className="flex items-center gap-3">
        <div className="relative flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-emerald-600/25 text-sm font-semibold text-emerald-300 ring-1 ring-white/10">
          {initials || <Phone className="h-4 w-4" />}
          {!isTerminal && (
            <span
              className={cn(
                'absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-[#1f2428]',
                call.state === 'active' ? 'bg-emerald-500' : 'animate-pulse bg-amber-400',
              )}
            />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">
            {call.contactName || call.toNumber}
          </p>
          <p className="truncate text-xs text-zinc-400">
            {statusLabel(call, elapsedSeconds)}
            {recording && !isTerminal ? ' · Recording' : ''}
          </p>
        </div>
      </div>

      <div className="mt-3.5 flex items-center justify-between gap-2">
        {!isTerminal ? (
          <>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              title={muted ? 'Unmute' : 'Mute'}
              className={cn(
                'inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors',
                muted
                  ? 'bg-white text-[#1f2428] hover:bg-zinc-200'
                  : 'bg-white/10 text-white hover:bg-white/20',
              )}
            >
              {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              <span>{muted ? 'Unmute' : 'Mute'}</span>
            </button>
            {canRecord && (
              <button
                type="button"
                onClick={onToggleRecording}
                disabled={call.state !== 'active' && !recording}
                aria-label={recording ? 'Stop recording' : 'Record call'}
                title={
                  recording
                    ? 'Stop recording'
                    : call.state === 'active'
                      ? 'Record call'
                      : 'Recording starts once the call is connected'
                }
                className={cn(
                  'inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors disabled:opacity-40',
                  recording
                    ? 'bg-[#e51937] text-white hover:bg-[#cc1530]'
                    : 'bg-white/10 text-white hover:bg-white/20',
                )}
              >
                {recording ? (
                  <Square className="h-3 w-3 fill-current" />
                ) : (
                  <span
                    className="h-2.5 w-2.5 rounded-full bg-[#e51937] ring-2 ring-[#e51937]/30"
                    aria-hidden="true"
                  />
                )}
                <span>{recording ? 'Stop' : 'Record'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onEndCall}
              aria-label="End call"
              title="End call"
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#e51937] px-3.5 text-xs font-medium text-white transition-colors hover:bg-[#cc1530]"
            >
              <Phone className="h-4 w-4 rotate-[135deg]" />
              <span>End</span>
            </button>
          </>
        ) : (
          <div className="flex w-full justify-end">
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss call status"
              className="inline-flex h-8 items-center gap-1 rounded-full bg-white/10 px-3 text-xs font-medium text-white transition-colors hover:bg-white/20"
            >
              <X className="h-3.5 w-3.5" />
              <span>Dismiss</span>
            </button>
          </div>
        )}
      </div>
    </DraggableCallCard>
  );
}
