-- ============================================================
-- 088_whatsapp_groups
--
-- Meta WhatsApp Cloud API Groups API support for the unified
-- WhatsApp Inbox (/inbox):
--   1. whatsapp_groups
--   2. whatsapp_group_participants
--   3. whatsapp_group_join_requests
--   4. conversations.group_id + nullable contact_id
--   5. messages.sender_wa_id + sender_name (group sender attribution)
--   6. RBAC RLS policies & updated conversation update guard
-- ============================================================

-- ------------------------------------------------------------
-- 1. whatsapp_groups
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  whatsapp_config_id UUID NOT NULL REFERENCES public.whatsapp_config(id) ON DELETE CASCADE,
  meta_group_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  description TEXT,
  invite_link TEXT,
  join_approval_mode TEXT NOT NULL DEFAULT 'auto_approve'
    CHECK (join_approval_mode IN ('approval_required', 'auto_approve')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'deleted')),
  profile_picture_url TEXT,
  total_participant_count INTEGER NOT NULL DEFAULT 0,
  created_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_groups_unique_meta_id
    UNIQUE (account_id, whatsapp_config_id, meta_group_id)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_groups_account_config
  ON public.whatsapp_groups (account_id, whatsapp_config_id);

CREATE INDEX IF NOT EXISTS idx_whatsapp_groups_meta_group_id
  ON public.whatsapp_groups (meta_group_id);

-- ------------------------------------------------------------
-- 2. whatsapp_group_participants
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_group_participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.whatsapp_groups(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  wa_id TEXT NOT NULL,
  contact_id UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'member'
    CHECK (role IN ('admin', 'member')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_group_participants_unique_member
    UNIQUE (group_id, wa_id)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_group_participants_group_id
  ON public.whatsapp_group_participants (group_id);

CREATE INDEX IF NOT EXISTS idx_whatsapp_group_participants_account_id
  ON public.whatsapp_group_participants (account_id);

-- ------------------------------------------------------------
-- 3. whatsapp_group_join_requests
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.whatsapp_group_join_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.whatsapp_groups(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  wa_id TEXT NOT NULL,
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'canceled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_group_join_requests_unique_req
    UNIQUE (group_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_group_join_requests_group_status
  ON public.whatsapp_group_join_requests (group_id, status);

-- ------------------------------------------------------------
-- 4. Extend conversations for group threads
-- ------------------------------------------------------------
ALTER TABLE public.conversations
  ALTER COLUMN contact_id DROP NOT NULL;

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES public.whatsapp_groups(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'conversations_contact_or_group_xor'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_contact_or_group_xor
      CHECK ((contact_id IS NOT NULL) <> (group_id IS NOT NULL));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_unique_group
  ON public.conversations (account_id, whatsapp_config_id, group_id)
  WHERE group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_group_id
  ON public.conversations (group_id)
  WHERE group_id IS NOT NULL;

-- Update conversation update guard so nullable contact_id and group_id
-- are compared with IS DISTINCT FROM.
CREATE OR REPLACE FUNCTION public.rbac_guard_conversation_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN
    IF NEW.account_id <> OLD.account_id
      OR NEW.contact_id IS DISTINCT FROM OLD.contact_id
      OR NEW.group_id IS DISTINCT FROM OLD.group_id
      OR NEW.whatsapp_config_id IS DISTINCT FROM OLD.whatsapp_config_id
      OR NEW.user_id <> OLD.user_id THEN
      RAISE EXCEPTION 'Conversation identity and line cannot change directly' USING ERRCODE = '42501';
    END IF;
    IF NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id
      AND NOT public.has_permission(OLD.account_id, 'inbox.assign') THEN
      RAISE EXCEPTION 'inbox.assign is required' USING ERRCODE = '42501';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['updated_at','assigned_agent_id','last_message_text','last_message_at','unread_count'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['updated_at','assigned_agent_id','last_message_text','last_message_at','unread_count'])
      AND NOT public.has_permission(OLD.account_id, 'inbox.manage') THEN
      RAISE EXCEPTION 'inbox.manage is required' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rbac_guard_conversation_update() FROM PUBLIC, anon, authenticated, service_role;

-- ------------------------------------------------------------
-- 5. Extend messages for group sender attribution
-- ------------------------------------------------------------
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS sender_wa_id TEXT,
  ADD COLUMN IF NOT EXISTS sender_name TEXT;

-- ------------------------------------------------------------
-- 6. Grants & RBAC Row Level Security
-- ------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.whatsapp_groups,
  public.whatsapp_group_participants,
  public.whatsapp_group_join_requests
TO authenticated, service_role;

ALTER TABLE public.whatsapp_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_group_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_group_join_requests ENABLE ROW LEVEL SECURITY;

SELECT rbac_private.install('inbox', 'whatsapp_groups',
  'public.has_permission(account_id, ''inbox.view'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.manage'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.manage'') AND public.can_access_line(account_id, whatsapp_config_id)');

SELECT rbac_private.install('inbox', 'whatsapp_group_participants',
  'EXISTS (SELECT 1 FROM public.whatsapp_groups g WHERE g.id = whatsapp_group_participants.group_id AND public.has_permission(g.account_id, ''inbox.view'') AND public.can_access_line(g.account_id, g.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.whatsapp_groups g WHERE g.id = whatsapp_group_participants.group_id AND public.has_permission(g.account_id, ''inbox.manage'') AND public.can_access_line(g.account_id, g.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.whatsapp_groups g WHERE g.id = whatsapp_group_participants.group_id AND public.has_permission(g.account_id, ''inbox.manage'') AND public.can_access_line(g.account_id, g.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.whatsapp_groups g WHERE g.id = whatsapp_group_participants.group_id AND public.has_permission(g.account_id, ''inbox.manage'') AND public.can_access_line(g.account_id, g.whatsapp_config_id))');

SELECT rbac_private.install('inbox', 'whatsapp_group_join_requests',
  'EXISTS (SELECT 1 FROM public.whatsapp_groups g WHERE g.id = whatsapp_group_join_requests.group_id AND public.has_permission(g.account_id, ''inbox.view'') AND public.can_access_line(g.account_id, g.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.whatsapp_groups g WHERE g.id = whatsapp_group_join_requests.group_id AND public.has_permission(g.account_id, ''inbox.manage'') AND public.can_access_line(g.account_id, g.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.whatsapp_groups g WHERE g.id = whatsapp_group_join_requests.group_id AND public.has_permission(g.account_id, ''inbox.manage'') AND public.can_access_line(g.account_id, g.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.whatsapp_groups g WHERE g.id = whatsapp_group_join_requests.group_id AND public.has_permission(g.account_id, ''inbox.manage'') AND public.can_access_line(g.account_id, g.whatsapp_config_id))');
