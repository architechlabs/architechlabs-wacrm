'use client';

import { PhoneOff, Mic, MicOff, X } from 'lucide-react';
import type { ActiveVoiceCall } from '@/hooks/use-voice-call';
import { cn } from '@/lib/utils';

interface ActiveCallBarProps {
  call: ActiveVoiceCall;
  muted: boolean;
  elapsedSeconds: number;
  onToggleMute: () => void;
  onEndCall: () => void;
  onDismiss: () => void;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function statusLabel(call: ActiveVoiceCall, elapsedSeconds: number): string {
  switch (call.state) {
    case 'connecting':
    case 'queued':
    case 'requesting':
      return 'Connecting…';
    case 'ringing':
      return 'Ringing…';
    case 'active':
      return formatDuration(elapsedSeconds);
    case 'ended':
      return 'Call ended';
    case 'cancelled':
      return 'Call cancelled';
    case 'rejected':
      return call.failureCode
        ? `Failed (${call.failureCode.replace(/_/g, ' ')})`
        : 'Call rejected';
    default:
      return call.state;
  }
}

export function ActiveCallBar({
  call,
  muted,
  elapsedSeconds,
  onToggleMute,
  onEndCall,
  onDismiss,
}: ActiveCallBarProps) {
  const isTerminal =
    call.state === 'ended' || call.state === 'rejected' || call.state === 'cancelled';

  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 border-b border-border px-4 py-2 text-xs',
        call.state === 'active'
          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : isTerminal
            ? 'bg-muted/60 text-muted-foreground'
            : 'bg-primary/10 text-primary',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className={cn(
            'h-2 w-2 flex-shrink-0 rounded-full',
            call.state === 'active'
              ? 'bg-emerald-500'
              : isTerminal
                ? 'bg-muted-foreground'
                : 'animate-pulse bg-primary',
          )}
        />
        <span className="truncate font-medium">
          {call.contactName} ({call.toNumber})
        </span>
        <span className="flex-shrink-0 font-mono">
          {statusLabel(call, elapsedSeconds)}
        </span>
      </div>

      <div className="flex flex-shrink-0 items-center gap-1.5">
        {!isTerminal ? (
          <>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              title={muted ? 'Unmute' : 'Mute'}
              className={cn(
                'inline-flex h-7 w-7 items-center justify-center rounded-md border border-border transition-colors',
                muted
                  ? 'bg-destructive/15 text-destructive'
                  : 'bg-background/80 text-foreground hover:bg-muted',
              )}
            >
              {muted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={onEndCall}
              aria-label="Hang up call"
              title="Hang up"
              className="inline-flex h-7 items-center gap-1 rounded-md bg-destructive px-2.5 text-xs font-medium text-destructive-foreground transition-colors hover:bg-destructive/90"
            >
              <PhoneOff className="h-3.5 w-3.5" />
              <span>End</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss call status"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-muted"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
