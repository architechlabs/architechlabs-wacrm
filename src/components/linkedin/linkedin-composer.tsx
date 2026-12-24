'use client';

import { useEffect, useRef, useState } from 'react';
import { ImageIcon, Loader2, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { LinkedInPost } from '@/types/linkedin';

const MAX_CHARS = 3000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/gif'];

interface LinkedInComposerProps {
  canPublish: boolean;
  isConnected: boolean;
  onPublished: (post: LinkedInPost) => void;
}

export function LinkedInComposer({
  canPublish,
  isConnected,
  onPublished,
}: LinkedInComposerProps) {
  const [text, setText] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (imagePreview) URL.revokeObjectURL(imagePreview);
    };
  }, [imagePreview]);

  const handleImageChange = (file: File | null) => {
    if (!file) {
      setImageFile(null);
      setImagePreview(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const mime = (file.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!ALLOWED_TYPES.includes(mime)) {
      toast.error('Image must be a JPG, PNG or GIF file');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast.error('Image is too large (maximum 5 MB)');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
  };

  const reset = () => {
    setText('');
    setImageFile(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSubmit = async () => {
    const commentary = text.trim();
    if (!commentary || submitting || !canPublish || !isConnected) return;
    if (commentary.length > MAX_CHARS) {
      toast.error(`LinkedIn posts are limited to ${MAX_CHARS} characters`);
      return;
    }

    setSubmitting(true);
    try {
      const form = new FormData();
      form.set('commentary', commentary);
      if (imageFile) form.set('image', imageFile);

      const res = await fetch('/api/linkedin/posts', {
        method: 'POST',
        body: form,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || 'Failed to publish post');
      }
      toast.success('Post published on LinkedIn');
      reset();
      if (data?.post) {
        onPublished(data.post as LinkedInPost);
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to publish post'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const overLimit = text.length > MAX_CHARS;

  return (
    <div className="bg-card border-border rounded-xl border p-5">
      <div>
        <h3 className="text-foreground text-sm font-medium">
          Publish a post
        </h3>
        <p className="text-muted-foreground mt-1 text-xs">
          Publishes immediately as your connected LinkedIn Company Page.
        </p>
      </div>

      <div className="mt-4 space-y-3">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          maxLength={MAX_CHARS}
          placeholder="What do you want to share on your LinkedIn page?"
          className="border-input bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring w-full resize-y rounded-md border px-3 py-2 text-sm focus-visible:ring-1 focus-visible:outline-none"
        />
        <p className="text-muted-foreground text-[11px]">
          Wrap text in **double asterisks** for bold. Hashtags like
          #example become clickable automatically.
        </p>

        {imagePreview && (
          <div className="relative inline-block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={imagePreview}
              alt="Selected image preview"
              className="max-h-48 rounded-lg border object-contain"
            />
            <button
              type="button"
              onClick={() => handleImageChange(null)}
              aria-label="Remove image"
              className="bg-background/90 hover:bg-background absolute top-2 right-2 rounded-full border p-1 shadow-xs"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/gif"
          className="hidden"
          onChange={(e) => handleImageChange(e.target.files?.[0] ?? null)}
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canPublish || !isConnected || submitting}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImageIcon className="mr-1.5 h-3.5 w-3.5" />
              {imageFile ? 'Replace image' : 'Add image'}
            </Button>
            <span className="text-muted-foreground text-[11px]">
              JPG, PNG or GIF · up to 5 MB
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={
                overLimit
                  ? 'text-destructive text-[11px]'
                  : 'text-muted-foreground text-[11px]'
              }
            >
              {text.length}/{MAX_CHARS}
            </span>
            <Button
              type="button"
              disabled={
                !canPublish ||
                !isConnected ||
                submitting ||
                !text.trim() ||
                overLimit
              }
              onClick={() => void handleSubmit()}
            >
              {submitting ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Send className="mr-1.5 h-4 w-4" />
              )}
              Publish
            </Button>
          </div>
        </div>

        {!canPublish && (
          <p className="text-muted-foreground text-xs">
            You need the Publish LinkedIn Posts permission to publish.
          </p>
        )}
      </div>
    </div>
  );
}
