-- ============================================================
-- 081_sticky_conversation_routing
--
-- Sticky conversation routing for shared WhatsApp numbers.
-- When multiple users in an organization share a single WhatsApp
-- line, outbound broadcasts and 1:1 messages bind a sticky route
-- for (account_id, whatsapp_config_id, contact_id) -> user_id.
-- Inbound replies resolve back to that user's inbox, and RLS
-- isolates assigned threads so agents only see their own routed
-- threads plus unassigned threads (admins with inbox.manage
-- retain full line visibility).
-- ============================================================

-- 1. Track which CRM user sent each outbound message so swipe-replies
--    and template button replies can resolve the exact originating user.
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS sent_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_messages_sent_by_user_id
  ON public.messages (sent_by_user_id)
  WHERE sent_by_user_id IS NOT NULL;

-- 2. Sticky route mapping table: one active owner per (org, line, contact).
CREATE TABLE IF NOT EXISTS public.conversation_sticky_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  whatsapp_config_id UUID NOT NULL REFERENCES public.whatsapp_config(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('broadcast', 'direct', 'manual', 'reply_context')),
  source_broadcast_id UUID REFERENCES public.broadcasts(id) ON DELETE SET NULL,
  source_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sticky_routes_account_line_contact
  ON public.conversation_sticky_routes (account_id, whatsapp_config_id, contact_id);

CREATE INDEX IF NOT EXISTS idx_sticky_routes_account_line_user
  ON public.conversation_sticky_routes (account_id, whatsapp_config_id, user_id);

CREATE INDEX IF NOT EXISTS idx_sticky_routes_conversation
  ON public.conversation_sticky_routes (conversation_id)
  WHERE conversation_id IS NOT NULL;

ALTER TABLE public.conversation_sticky_routes ENABLE ROW LEVEL SECURITY;

-- 3. Helper: can the current authenticated user see a conversation based on
--    sticky routing / assignment?
--    - Unassigned (NULL): visible to any user with access to the line.
--    - Assigned to auth.uid(): visible to that user.
--    - Managers (inbox.manage): retain full visibility across the line.
CREATE OR REPLACE FUNCTION public.can_access_conversation_route(
  p_account_id UUID,
  p_assigned_agent_id UUID
) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT
    p_assigned_agent_id IS NULL
    OR p_assigned_agent_id = auth.uid()
    OR public.has_permission(p_account_id, 'inbox.manage');
$$;

REVOKE ALL ON FUNCTION public.can_access_conversation_route(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_conversation_route(UUID, UUID) TO authenticated, service_role;

-- 4. RLS for conversation_sticky_routes.
SELECT rbac_private.install('inbox', 'conversation_sticky_routes',
  'public.has_permission(account_id, ''inbox.view'') AND public.can_access_line(account_id, whatsapp_config_id) AND public.can_access_conversation_route(account_id, user_id)',
  'public.has_permission(account_id, ''inbox.manage'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.manage'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.manage'') AND public.can_access_line(account_id, whatsapp_config_id)');

-- 5. Tighten conversations / messages / message_reactions RLS to enforce
--    sticky route isolation alongside existing line grants.
SELECT rbac_private.install('inbox', 'conversations',
  'public.has_permission(account_id, ''inbox.view'') AND public.can_access_line(account_id, whatsapp_config_id) AND public.can_access_conversation_route(account_id, assigned_agent_id)',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, whatsapp_config_id)',
  '(public.has_permission(account_id, ''inbox.manage'') OR public.has_permission(account_id, ''inbox.assign'') OR public.has_permission(account_id, ''inbox.send'')) AND public.can_access_line(account_id, whatsapp_config_id) AND public.can_access_conversation_route(account_id, assigned_agent_id)',
  'public.has_permission(account_id, ''inbox.manage'') AND public.can_access_line(account_id, whatsapp_config_id)');

SELECT rbac_private.install('inbox', 'messages',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.view'') AND public.can_access_line(c.account_id, c.whatsapp_config_id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_line(c.account_id, c.whatsapp_config_id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.manage'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.manage'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))');

SELECT rbac_private.install('inbox', 'message_reactions',
  'EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.view'') AND public.can_access_line(c.account_id, c.whatsapp_config_id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_line(c.account_id, c.whatsapp_config_id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_line(c.account_id, c.whatsapp_config_id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_line(c.account_id, c.whatsapp_config_id) AND public.can_access_conversation_route(c.account_id, c.assigned_agent_id))');

-- 6. Atomic helper to upsert a sticky route and sync conversations.assigned_agent_id.
CREATE OR REPLACE FUNCTION public.upsert_sticky_route(
  p_account_id UUID,
  p_whatsapp_config_id UUID,
  p_contact_id UUID,
  p_conversation_id UUID,
  p_user_id UUID,
  p_source TEXT,
  p_source_broadcast_id UUID DEFAULT NULL,
  p_source_message_id UUID DEFAULT NULL,
  p_expires_at TIMESTAMPTZ DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF p_account_id IS NULL OR p_whatsapp_config_id IS NULL OR p_contact_id IS NULL OR p_user_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.conversation_sticky_routes (
    account_id,
    whatsapp_config_id,
    contact_id,
    conversation_id,
    user_id,
    source,
    source_broadcast_id,
    source_message_id,
    expires_at,
    updated_at
  ) VALUES (
    p_account_id,
    p_whatsapp_config_id,
    p_contact_id,
    p_conversation_id,
    p_user_id,
    p_source,
    p_source_broadcast_id,
    p_source_message_id,
    p_expires_at,
    now()
  )
  ON CONFLICT (account_id, whatsapp_config_id, contact_id)
  DO UPDATE SET
    conversation_id = COALESCE(EXCLUDED.conversation_id, public.conversation_sticky_routes.conversation_id),
    user_id = EXCLUDED.user_id,
    source = EXCLUDED.source,
    source_broadcast_id = EXCLUDED.source_broadcast_id,
    source_message_id = EXCLUDED.source_message_id,
    expires_at = EXCLUDED.expires_at,
    updated_at = now();

  IF p_conversation_id IS NOT NULL THEN
    UPDATE public.conversations
    SET assigned_agent_id = p_user_id,
        updated_at = now()
    WHERE id = p_conversation_id
      AND account_id = p_account_id
      AND assigned_agent_id IS DISTINCT FROM p_user_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_sticky_route(UUID, UUID, UUID, UUID, UUID, TEXT, UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_sticky_route(UUID, UUID, UUID, UUID, UUID, TEXT, UUID, UUID, TIMESTAMPTZ) TO service_role;

-- 7. Keep conversation_sticky_routes in sync when a manager manually
--    reassigns or unassigns a conversation in the Inbox UI.
CREATE OR REPLACE FUNCTION public.sync_sticky_route_on_conversation_assign()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.whatsapp_config_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.assigned_agent_id IS NULL THEN
    DELETE FROM public.conversation_sticky_routes
    WHERE account_id = NEW.account_id
      AND whatsapp_config_id = NEW.whatsapp_config_id
      AND contact_id = NEW.contact_id;
  ELSIF NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id THEN
    INSERT INTO public.conversation_sticky_routes (
      account_id, whatsapp_config_id, contact_id, conversation_id, user_id, source, updated_at
    ) VALUES (
      NEW.account_id, NEW.whatsapp_config_id, NEW.contact_id, NEW.id, NEW.assigned_agent_id, 'manual', now()
    )
    ON CONFLICT (account_id, whatsapp_config_id, contact_id)
    DO UPDATE SET
      conversation_id = EXCLUDED.conversation_id,
      user_id = EXCLUDED.user_id,
      source = CASE
        WHEN public.conversation_sticky_routes.user_id = EXCLUDED.user_id
          THEN public.conversation_sticky_routes.source
        ELSE 'manual'
      END,
      updated_at = now();
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_sticky_route_on_conversation_assign() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS sync_sticky_route_on_assign ON public.conversations;
CREATE TRIGGER sync_sticky_route_on_assign
  AFTER UPDATE OF assigned_agent_id ON public.conversations
  FOR EACH ROW
  WHEN (NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id)
  EXECUTE FUNCTION public.sync_sticky_route_on_conversation_assign();

-- 8. Update broadcast_claim_and_reserve so queued broadcasts record
--    sent_by_user_id and bind the sticky route to the broadcast creator.
CREATE OR REPLACE FUNCTION public.broadcast_claim_and_reserve(
  p_account_id uuid, p_broadcast_id uuid, p_recipient_id uuid, p_content_text text
) RETURNS TABLE(outcome text, message_id uuid, conversation_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_claim text; v_contact uuid; v_line uuid; v_user uuid; v_template text;
  v_conversation uuid; v_message uuid;
BEGIN
  v_claim := public.claim_broadcast_recipient(p_account_id, p_broadcast_id, p_recipient_id);
  IF v_claim <> 'claimed' THEN RETURN QUERY SELECT v_claim, NULL::uuid, NULL::uuid; RETURN; END IF;
  SELECT r.contact_id, b.whatsapp_config_id, b.user_id, b.template_name
    INTO v_contact, v_line, v_user, v_template
  FROM public.broadcast_recipients r JOIN public.broadcasts b ON b.id = r.broadcast_id
  WHERE r.id = p_recipient_id AND b.id = p_broadcast_id AND b.account_id = p_account_id;
  IF v_contact IS NULL OR v_line IS NULL THEN RAISE EXCEPTION 'Broadcast recipient has no contact or line'; END IF;
  SELECT c.id INTO v_conversation FROM public.conversations c
    WHERE c.account_id = p_account_id AND c.whatsapp_config_id = v_line AND c.contact_id = v_contact
    ORDER BY c.created_at, c.id LIMIT 1;
  IF v_conversation IS NULL THEN
    INSERT INTO public.conversations(account_id,user_id,contact_id,whatsapp_config_id,assigned_agent_id)
      VALUES(p_account_id,v_user,v_contact,v_line,v_user) ON CONFLICT DO NOTHING RETURNING id INTO v_conversation;
    IF v_conversation IS NULL THEN
      SELECT c.id INTO v_conversation FROM public.conversations c
        WHERE c.account_id = p_account_id AND c.whatsapp_config_id = v_line AND c.contact_id = v_contact
        ORDER BY c.created_at, c.id LIMIT 1;
    END IF;
  END IF;
  IF v_conversation IS NULL THEN RAISE EXCEPTION 'Could not resolve broadcast conversation'; END IF;
  INSERT INTO public.messages(conversation_id,sender_type,content_type,content_text,template_name,status,broadcast_id,sent_by_user_id)
    VALUES(v_conversation,'agent','template',p_content_text,v_template,'sending',p_broadcast_id,v_user)
    RETURNING id INTO v_message;
  IF v_user IS NOT NULL THEN
    PERFORM public.upsert_sticky_route(
      p_account_id, v_line, v_contact, v_conversation, v_user, 'broadcast', p_broadcast_id, v_message, NULL
    );
  END IF;
  RETURN QUERY SELECT 'claimed'::text, v_message, v_conversation;
END $$;
REVOKE ALL ON FUNCTION public.broadcast_claim_and_reserve(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.broadcast_claim_and_reserve(uuid,uuid,uuid,text) TO service_role;

NOTIFY pgrst, 'reload schema';
