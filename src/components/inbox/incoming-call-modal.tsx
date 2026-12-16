'use client';

import { useEffect } from 'react';
import { Phone, PhoneOff } from 'lucide-react';
import type { IncomingVoiceCall } from '@/hooks/use-voice-call';

interface IncomingCallModalProps {
  call: IncomingVoiceCall;
  onAccept: (call: IncomingVoiceCall) => void;
  onDecline: (call: IncomingVoiceCall) => void;
}

export function IncomingCallModal({
  call,
  onAccept,
  onDecline,
}: IncomingCallModalProps) {
  // Play a gentle Web Audio ringtone while ringing (best-effort; browsers may
  // block audio until the user has interacted with the page).
  useEffect(() => {
    let ctx: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const ringOnce = () => {
      try {
        if (!ctx) ctx = new AudioContext();
        if (ctx.state === 'suspended') void ctx.resume();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 440;
        gain.gain.setValueAtTime(0.06, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.55);
      } catch {
        // ignore autoplay restrictions
      }
    };

    ringOnce();
    timer = setInterval(ringOnce, 2000);

    return () => {
      if (timer) clearInterval(timer);
      if (ctx) void ctx.close().catch(() => {});
    };
  }, [call.id]);

  return (
    <div
      role="alertdialog"
      aria-label="Incoming WhatsApp voice call"
      className="fixed right-5 bottom-5 z-50 w-80 rounded-xl border border-border bg-card p-4 shadow-xl"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
            Incoming WhatsApp call
          </p>
          <p className="mt-0.5 truncate text-sm font-semibold text-foreground">
            {call.contactName || call.fromNumber}
          </p>
          {call.contactName && (
            <p className="truncate text-xs text-muted-foreground">{call.fromNumber}</p>
          )}
          <p className="mt-1 truncate text-[11px] text-muted-foreground">
            Line: {call.toNumber}
          </p>
        </div>
        <span className="mt-1 h-2.5 w-2.5 flex-shrink-0 animate-ping rounded-full bg-emerald-500" />
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => onDecline(call)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted"
        >
          <PhoneOff className="h-3.5 w-3.5 text-destructive" />
          <span>Decline</span>
        </button>
        <button
          type="button"
          onClick={() => onAccept(call)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-emerald-600 px-3 text-xs font-medium text-white transition-colors hover:bg-emerald-700"
        >
          <Phone className="h-3.5 w-3.5" />
          <span>Accept</span>
        </button>
      </div>
    </div>
  );
}
