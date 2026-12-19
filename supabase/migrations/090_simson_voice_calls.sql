-- Migration 090: Simson Developer Calling API voice_calls + webhook deduplication
-- Adds browser-based WhatsApp voice call tracking (`voice_calls`) and
-- at-least-once webhook deduplication (`simson_webhook_events`).

CREATE TABLE IF NOT EXISTS public.voice_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  whatsapp_config_id UUID NOT NULL REFERENCES public.whatsapp_config(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  initiated_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  from_number TEXT NOT NULL,
  to_number TEXT NOT NULL,
  media_source TEXT NOT NULL,
  simson_call_id TEXT,
  state TEXT NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'requesting', 'ringing', 'active', 'ended', 'rejected', 'cancelled', 'uncertain')),
  failure_code TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_voice_calls_conversation_created
  ON public.voice_calls (conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_voice_calls_account_state
  ON public.voice_calls (account_id, state);

CREATE INDEX IF NOT EXISTS idx_voice_calls_simson_call_id
  ON public.voice_calls (simson_call_id)
  WHERE simson_call_id IS NOT NULL;

ALTER TABLE public.voice_calls ENABLE ROW LEVEL SECURITY;

SELECT rbac_private.install(
  'inbox',
  'voice_calls',
  'public.has_permission(account_id, ''inbox.view'')',
  'public.has_permission(account_id, ''inbox.send'')',
  'public.has_permission(account_id, ''inbox.send'')',
  'public.has_permission(account_id, ''inbox.send'')'
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.voice_calls TO authenticated;
GRANT ALL ON public.voice_calls TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'voice_calls'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.voice_calls;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.simson_webhook_events (
  event_id UUID PRIMARY KEY,
  event_type TEXT NOT NULL,
  run_id UUID,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.simson_webhook_events ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.simson_webhook_events TO service_role;
