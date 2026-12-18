'use client';

import { useEffect, useState } from 'react';
import { Mic, X } from 'lucide-react';
import { toast } from 'sonner';
import { usePermission } from '@/hooks/use-permission';

const DISMISS_KEY = 'wacrm_mic_preflight_dismissed';

export function VoiceCallSetupBanner() {
  const canMakeCalls = usePermission('calls.make');
  const canReceiveCalls = usePermission('calls.receive');
  const usesCalling = canMakeCalls || canReceiveCalls;
  const [visible, setVisible] = useState(false);
  const [requesting, setRequesting] = useState(false);

  useEffect(() => {
    if (!usesCalling) return;
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
    if (sessionStorage.getItem(DISMISS_KEY) === '1') return;

    let active = true;
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (!active) return;
          if (status.state === 'prompt') {
            setVisible(true);
          }
          status.onchange = () => {
            if (status.state !== 'prompt') {
              setVisible(false);
            }
          };
        })
        .catch(() => {
          // Permissions API not supported for microphone on this browser
        });
    }

    return () => {
      active = false;
    };
  }, [usesCalling]);

  if (!visible) return null;

  const handleEnable = async () => {
    setRequesting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setVisible(false);
      toast.success('Microphone enabled for WhatsApp voice calls.');
    } catch {
      toast.error('Microphone permission was denied.');
    } finally {
      setRequesting(false);
    }
  };

  const handleDismiss = () => {
    sessionStorage.setItem(DISMISS_KEY, '1');
    setVisible(false);
  };

  return (
    <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/50 px-4 py-2 text-xs text-foreground">
      <div className="flex items-center gap-2">
        <Mic className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
        <span>Enable microphone access so you can answer incoming WhatsApp calls immediately.</span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void handleEnable()}
          disabled={requesting}
          className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
        >
          {requesting ? 'Requesting…' : 'Enable microphone'}
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss microphone setup banner"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
