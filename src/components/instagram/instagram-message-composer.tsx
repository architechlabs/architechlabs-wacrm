'use client';

import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2, Mic, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { createClient } from '@/lib/supabase/client';
import { MIRROR_BUCKET } from '@/lib/whatsapp/mirror-inbound-media';
import { useVoiceRecorder } from '@/hooks/use-voice-recorder';
import type { InstagramMessage } from '@/types/instagram';

interface InstagramMessageComposerProps {
  conversationId: string;
  accountId: string;
  disabled?: boolean;
  disabledReason?: string;
  onMessageSent: (message: InstagramMessage) => void;
}

function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

export function InstagramMessageComposer({
  conversationId,
  accountId,
  disabled = false,
  disabledReason,
  onMessageSent,
}: InstagramMessageComposerProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const voice = useVoiceRecorder();
  const pendingVoiceSendRef = useRef(false);
  const [voiceSending, setVoiceSending] = useState(false);

  const sendText = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending || disabled) return;

    setSending(true);
    try {
      const res = await fetch('/api/instagram/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversation_id: conversationId,
          message_type: 'text',
          content_text: trimmed,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to send message');
      }
      setText('');
      if (data?.message) {
        onMessageSent(data.message as InstagramMessage);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  const sendAudioBlob = async (blob: Blob, extension: string, mimeType: string) => {
    const supabase = createClient();
    const path = `account-${accountId}/instagram-outbound/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;

    const { error: uploadErr } = await supabase.storage
      .from(MIRROR_BUCKET)
      .upload(path, blob, { contentType: mimeType, upsert: false });

    if (uploadErr) throw new Error(uploadErr.message);

    const { data: urlData } = supabase.storage
      .from(MIRROR_BUCKET)
      .getPublicUrl(path);

    const res = await fetch('/api/instagram/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversation_id: conversationId,
        message_type: 'audio',
        media_url: urlData.publicUrl,
        media_mime_type: mimeType,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(data?.error || 'Failed to send voice note');
    }
    if (data?.message) {
      onMessageSent(data.message as InstagramMessage);
    }
  };

  // Chain recording → processed preview → upload + send when the user
  // confirmed with the send button while recording.
  useEffect(() => {
    if (
      voice.state !== 'preview' ||
      !voice.recording ||
      !pendingVoiceSendRef.current
    ) {
      return;
    }
    pendingVoiceSendRef.current = false;
    const { blob, extension, mimeType } = voice.recording;
    setVoiceSending(true);
    void sendAudioBlob(blob, extension, mimeType)
      .then(() => {
        voice.reset();
      })
      .catch((err) => {
        toast.error(
          err instanceof Error ? err.message : 'Failed to send voice note'
        );
        voice.reset();
      })
      .finally(() => setVoiceSending(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.state, voice.recording]);

  useEffect(() => {
    if (voice.error) {
      toast.error(voice.error);
    }
  }, [voice.error]);

  const handleMicClick = () => {
    if (disabled || sending || uploading || voiceSending) return;
    void voice.start();
  };

  const handleVoiceSend = () => {
    pendingVoiceSendRef.current = true;
    voice.stop();
  };

  const handleVoiceCancel = () => {
    pendingVoiceSendRef.current = false;
    voice.cancel();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || disabled) return;

    const mime = file.type.toLowerCase();
    const mediaType = mime.startsWith('image/')
      ? 'image'
      : mime.startsWith('video/')
        ? 'video'
        : mime.startsWith('audio/')
          ? 'audio'
          : null;

    if (!mediaType) {
      toast.error('Instagram DMs support image, video, and audio attachments.');
      return;
    }

    setUploading(true);
    try {
      const supabase = createClient();
      const ext = file.name.split('.').pop() || 'bin';
      const path = `account-${accountId}/instagram-outbound/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

      const { error: uploadErr } = await supabase.storage
        .from(MIRROR_BUCKET)
        .upload(path, file, { contentType: file.type, upsert: false });

      if (uploadErr) throw new Error(uploadErr.message);

      const { data: urlData } = supabase.storage
        .from(MIRROR_BUCKET)
        .getPublicUrl(path);

      const res = await fetch('/api/instagram/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversation_id: conversationId,
          message_type: mediaType,
          media_url: urlData.publicUrl,
          media_mime_type: file.type,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to send media');
      }
      if (data?.message) {
        onMessageSent(data.message as InstagramMessage);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to send media');
    } finally {
      setUploading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendText();
    }
  };

  const isRecording = voice.state === 'recording';
  const isVoiceBusy = voiceSending || voice.state === 'preview';

  return (
    <div className="border-border bg-card border-t p-3">
      {disabled && disabledReason && (
        <p className="text-muted-foreground mb-2 text-xs">{disabledReason}</p>
      )}

      {isRecording || isVoiceBusy ? (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={handleVoiceCancel}
            disabled={isVoiceBusy}
            title="Discard recording"
          >
            <Trash2 className="h-4 w-4" />
          </Button>

          <div className="border-input bg-background flex flex-1 items-center gap-2.5 rounded-md border px-3 py-2">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
            </span>
            <span className="text-foreground text-sm font-medium tabular-nums">
              {formatElapsed(voice.elapsedSeconds)}
            </span>
            <span className="text-muted-foreground truncate text-xs">
              {isVoiceBusy ? 'Sending voice note...' : 'Recording voice note'}
            </span>
          </div>

          <Button
            type="button"
            size="icon"
            onClick={handleVoiceSend}
            disabled={isVoiceBusy}
            title="Send voice note"
          >
            {isVoiceBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </Button>
        </div>
      ) : (
        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,video/*,audio/*"
            className="hidden"
            onChange={handleFileChange}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={disabled || uploading || sending}
            onClick={() => fileInputRef.current?.click()}
            title="Attach image, video, or audio"
          >
            {uploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ImagePlus className="h-4 w-4" />
            )}
          </Button>

          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={disabled || sending}
            rows={1}
            placeholder={
              disabled
                ? 'Reply unavailable'
                : 'Write an Instagram DM... (Enter to send)'
            }
            className="border-input bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring flex-1 resize-none rounded-md border px-3 py-2 text-sm focus-visible:ring-1 focus-visible:outline-none disabled:opacity-50"
          />

          {text.trim() ? (
            <Button
              type="button"
              size="icon"
              disabled={disabled || sending}
              onClick={() => void sendText()}
              title="Send message"
            >
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="icon"
              disabled={disabled || sending || uploading}
              onClick={handleMicClick}
              title="Record a voice note"
            >
              <Mic className="h-4 w-4" />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
