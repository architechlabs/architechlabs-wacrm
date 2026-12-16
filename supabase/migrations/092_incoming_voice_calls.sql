-- Migration 092: Incoming WhatsApp browser voice calling (multi-line)
-- Extends voice_calls for inbound calls, maps Simson inbound media routes to
-- whatsapp_config lines, and scopes voice_calls RLS by can_access_line so
-- Supabase Realtime only rings agents authorized for the called line.

ALTER TABLE public.voice_calls
  ADD COLUMN IF NOT EXISTS direction TEXT NOT NULL DEFAULT 'outbound'
    CHECK (direction IN ('outbound', 'inbound')),
  ADD COLUMN IF NOT EXISTS answered_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS simson_media_session_id TEXT,
  ADD COLUMN IF NOT EXISTS simson_media_route_id TEXT;

ALTER TABLE public.voice_calls
  ALTER COLUMN conversation_id DROP NOT NULL,
  ALTER COLUMN contact_id DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_calls_simson_media_session_id
  ON public.voice_calls (simson_media_session_id)
  WHERE simson_media_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_voice_calls_account_direction_state
  ON public.voice_calls (account_id, direction, state)
  WHERE state = 'ringing';

ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS simson_inbound_media_route_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_config_simson_inbound_media_route
  ON public.whatsapp_config (simson_inbound_media_route_id)
  WHERE simson_inbound_media_route_id IS NOT NULL;

-- Tighten voice_calls RLS to enforce line-level access (can_access_line)
-- so Realtime broadcasts incoming call rings only to agents with access to that line.
SELECT rbac_private.install(
  'inbox',
  'voice_calls',
  'public.has_permission(account_id, ''inbox.view'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, whatsapp_config_id)'
);
