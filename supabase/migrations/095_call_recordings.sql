-- ============================================================
-- 095_call_recordings
--
-- Manual per-call voice recording (inbound + outbound):
--   * recording metadata on public.voice_calls
--   * private `call-recordings` storage bucket — served only through
--     the authenticated /api/whatsapp/calls/[runId]/recording route
--     (no storage.objects policies: service role only)
--   * `calls.recordings` permission ("Listen to Call Recordings") in
--     the Voice Calling RBAC group. Owners/admins receive it
--     automatically through the registry trigger; members stay
--     default-deny until granted in the permission matrix.
--
-- Idempotent — safe to re-run.
-- ============================================================

ALTER TABLE public.voice_calls
  ADD COLUMN IF NOT EXISTS recording_path text,
  ADD COLUMN IF NOT EXISTS recording_mime text,
  ADD COLUMN IF NOT EXISTS recording_size_bytes bigint,
  ADD COLUMN IF NOT EXISTS recording_duration_seconds integer,
  ADD COLUMN IF NOT EXISTS recorded_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recorded_at timestamptz;

-- ============================================================
-- 1. Private call-recordings storage bucket
-- ============================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'call-recordings',
  'call-recordings',
  FALSE,
  104857600, -- 100 MB (Opus audio, many hours)
  ARRAY['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav']
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ============================================================
-- 2. Voice Calling permission: call recordings
-- ============================================================
INSERT INTO public.permissions (key, module, action, name, description, delegable, platform_only)
VALUES
  ('calls.recordings', 'calls', 'recordings', 'Listen to Call Recordings', 'Record, listen to and download recorded WhatsApp voice calls.', true, false)
ON CONFLICT (key) DO NOTHING;
