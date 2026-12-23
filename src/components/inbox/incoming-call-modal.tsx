'use client';

import { useEffect } from 'react';
import { Phone, PhoneOff } from 'lucide-react';
import type { IncomingVoiceCall } from '@/hooks/use-voice-call';
import { DraggableCallCard } from './draggable-call-card';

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
    <DraggableCallCard
      role="alertdialog"
      ariaLabel="Incoming voice call"
    >
      <div className="flex items-center gap-3">
        <div className="relative flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-[#00a884]/25 text-[#00a884] ring-1 ring-[#00a884]/40">
          <Phone className="h-5 w-5" />
          <span className="absolute -right-0.5 -bottom-0.5 h-3 w-3 animate-ping rounded-full bg-[#00a884]" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">
            {call.contactName || call.fromNumber}
          </p>
          <p className="truncate text-xs text-zinc-400">
            {call.channel === 'phone'
              ? `Incoming call to ${call.toNumber}`
              : `Incoming WhatsApp call · ${call.toNumber}`}
          </p>
        </div>
      </div>

      <div className="mt-3.5 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => onDecline(call)}
          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#e51937] px-4 text-xs font-medium text-white transition-colors hover:bg-[#cc1530]"
        >
          <PhoneOff className="h-3.5 w-3.5" />
          <span>Decline</span>
        </button>
        <button
          type="button"
          onClick={() => onAccept(call)}
          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#00a884] px-4 text-xs font-medium text-white transition-colors hover:bg-[#008f70]"
        >
          <Phone className="h-3.5 w-3.5" />
          <span>Accept</span>
        </button>
      </div>
    </DraggableCallCard>
  );
}
