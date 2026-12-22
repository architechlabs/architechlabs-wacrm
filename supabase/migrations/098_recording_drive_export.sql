-- ============================================================
-- 098_recording_drive_export
--
-- Per-organization Google Drive export for call recordings:
--   * recording_destinations — one row per account + provider with the
--     OAuth tokens (encrypted) and the Drive folder config. Service-role
--     only (RLS enabled, no policies): all access goes through the
--     authenticated /api/integrations/google-drive routes.
--   * voice_calls export tracking columns — status / provider / file id
--     / web link / error / exported_at. Readable through the existing
--     voice_calls SELECT policies (recordings page).
--
-- Idempotent — safe to re-run.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.recording_destinations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('google_drive')),
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'error', 'disabled')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  credentials text,
  connected_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  last_error text,
  last_export_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, provider)
);

ALTER TABLE public.recording_destinations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.voice_calls
  ADD COLUMN IF NOT EXISTS export_status text,
  ADD COLUMN IF NOT EXISTS export_provider text,
  ADD COLUMN IF NOT EXISTS export_file_id text,
  ADD COLUMN IF NOT EXISTS export_url text,
  ADD COLUMN IF NOT EXISTS export_error text,
  ADD COLUMN IF NOT EXISTS exported_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_voice_calls_export_pending
  ON public.voice_calls (account_id)
  WHERE export_status = 'pending';
