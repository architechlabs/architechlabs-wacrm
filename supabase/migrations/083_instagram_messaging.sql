-- ============================================================
-- 083_instagram_messaging
--
-- Dedicated Instagram Messaging (DM) tables for the separate
-- Instagram Inbox (/instagram), connected via Instagram Login
-- OAuth (one Instagram Business/Creator account per workspace).
-- ============================================================

-- ------------------------------------------------------------
-- 1. instagram_config (one per workspace)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.instagram_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ig_user_id TEXT NOT NULL,
  username TEXT,
  name TEXT,
  profile_picture_url TEXT,
  access_token TEXT NOT NULL,
  token_expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'connected'
    CHECK (status IN ('connected', 'disconnected', 'error')),
  connected_at TIMESTAMPTZ DEFAULT now(),
  subscribed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT instagram_config_account_id_key UNIQUE (account_id),
  CONSTRAINT instagram_config_ig_user_id_key UNIQUE (ig_user_id)
);

CREATE INDEX IF NOT EXISTS idx_instagram_config_account_id
  ON public.instagram_config (account_id);

-- ------------------------------------------------------------
-- 2. instagram_contacts (IGSID-scoped per workspace)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.instagram_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  igsid TEXT NOT NULL,
  username TEXT,
  name TEXT,
  profile_picture_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT instagram_contacts_account_igsid_key UNIQUE (account_id, igsid)
);

CREATE INDEX IF NOT EXISTS idx_instagram_contacts_account_id
  ON public.instagram_contacts (account_id);

-- ------------------------------------------------------------
-- 3. instagram_conversations
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.instagram_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  instagram_config_id UUID NOT NULL REFERENCES public.instagram_config(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.instagram_contacts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'closed')),
  last_message_at TIMESTAMPTZ,
  last_message_preview TEXT,
  last_inbound_at TIMESTAMPTZ,
  unread_count INTEGER NOT NULL DEFAULT 0,
  assigned_to UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT instagram_conversations_unique_thread
    UNIQUE (account_id, instagram_config_id, contact_id)
);

CREATE INDEX IF NOT EXISTS idx_instagram_conversations_account_last_msg
  ON public.instagram_conversations (account_id, last_message_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_instagram_conversations_contact_id
  ON public.instagram_conversations (contact_id);

-- ------------------------------------------------------------
-- 4. instagram_messages
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.instagram_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.instagram_conversations(id) ON DELETE CASCADE,
  ig_message_id TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  content_type TEXT NOT NULL DEFAULT 'text'
    CHECK (content_type IN ('text', 'image', 'video', 'audio', 'file', 'unsupported')),
  content_text TEXT,
  media_url TEXT,
  media_mime_type TEXT,
  status TEXT NOT NULL DEFAULT 'sent'
    CHECK (status IN ('sent', 'delivered', 'read', 'failed')),
  error_message TEXT,
  sent_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_instagram_messages_ig_message_id
  ON public.instagram_messages (ig_message_id)
  WHERE ig_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_instagram_messages_conversation_created
  ON public.instagram_messages (conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_instagram_messages_account_id
  ON public.instagram_messages (account_id);

-- ------------------------------------------------------------
-- 5. Grants & Row Level Security
-- ------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.instagram_config,
  public.instagram_contacts,
  public.instagram_conversations,
  public.instagram_messages
TO authenticated, service_role;

ALTER TABLE public.instagram_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_messages ENABLE ROW LEVEL SECURITY;

-- instagram_config: anyone with inbox.view or settings.view can see status,
-- settings.manage can create/update/delete.
DROP POLICY IF EXISTS instagram_config_select ON public.instagram_config;
CREATE POLICY instagram_config_select ON public.instagram_config
  FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'inbox.view')
    OR public.has_permission(account_id, 'settings.view')
    OR public.has_permission(account_id, 'settings.manage')
  );

DROP POLICY IF EXISTS instagram_config_insert ON public.instagram_config;
CREATE POLICY instagram_config_insert ON public.instagram_config
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'settings.manage'));

DROP POLICY IF EXISTS instagram_config_update ON public.instagram_config;
CREATE POLICY instagram_config_update ON public.instagram_config
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'settings.manage'))
  WITH CHECK (public.has_permission(account_id, 'settings.manage'));

DROP POLICY IF EXISTS instagram_config_delete ON public.instagram_config;
CREATE POLICY instagram_config_delete ON public.instagram_config
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'settings.manage'));

-- instagram_contacts
DROP POLICY IF EXISTS instagram_contacts_select ON public.instagram_contacts;
CREATE POLICY instagram_contacts_select ON public.instagram_contacts
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'inbox.view'));

DROP POLICY IF EXISTS instagram_contacts_insert ON public.instagram_contacts;
CREATE POLICY instagram_contacts_insert ON public.instagram_contacts
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'inbox.send'));

DROP POLICY IF EXISTS instagram_contacts_update ON public.instagram_contacts;
CREATE POLICY instagram_contacts_update ON public.instagram_contacts
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'inbox.send'))
  WITH CHECK (public.has_permission(account_id, 'inbox.send'));

DROP POLICY IF EXISTS instagram_contacts_delete ON public.instagram_contacts;
CREATE POLICY instagram_contacts_delete ON public.instagram_contacts
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'settings.manage'));

-- instagram_conversations
DROP POLICY IF EXISTS instagram_conversations_select ON public.instagram_conversations;
CREATE POLICY instagram_conversations_select ON public.instagram_conversations
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'inbox.view'));

DROP POLICY IF EXISTS instagram_conversations_insert ON public.instagram_conversations;
CREATE POLICY instagram_conversations_insert ON public.instagram_conversations
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'inbox.send'));

DROP POLICY IF EXISTS instagram_conversations_update ON public.instagram_conversations;
CREATE POLICY instagram_conversations_update ON public.instagram_conversations
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'inbox.send'))
  WITH CHECK (public.has_permission(account_id, 'inbox.send'));

DROP POLICY IF EXISTS instagram_conversations_delete ON public.instagram_conversations;
CREATE POLICY instagram_conversations_delete ON public.instagram_conversations
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'settings.manage'));

-- instagram_messages
DROP POLICY IF EXISTS instagram_messages_select ON public.instagram_messages;
CREATE POLICY instagram_messages_select ON public.instagram_messages
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'inbox.view'));

DROP POLICY IF EXISTS instagram_messages_insert ON public.instagram_messages;
CREATE POLICY instagram_messages_insert ON public.instagram_messages
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'inbox.send'));

DROP POLICY IF EXISTS instagram_messages_update ON public.instagram_messages;
CREATE POLICY instagram_messages_update ON public.instagram_messages
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'inbox.send'))
  WITH CHECK (public.has_permission(account_id, 'inbox.send'));

DROP POLICY IF EXISTS instagram_messages_delete ON public.instagram_messages;
CREATE POLICY instagram_messages_delete ON public.instagram_messages
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'settings.manage'));

-- ------------------------------------------------------------
-- 6. Supabase Realtime publication
-- ------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'instagram_conversations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.instagram_conversations;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'instagram_messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.instagram_messages;
  END IF;
END $$;
