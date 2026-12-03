SELECT rbac_private.install('inbox', 'conversations',
  'public.has_permission(account_id, ''inbox.view'') AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, whatsapp_config_id)',
  '(public.has_permission(account_id, ''inbox.manage'') OR public.has_permission(account_id, ''inbox.assign'') OR public.has_permission(account_id, ''inbox.send'')) AND public.can_access_line(account_id, whatsapp_config_id)',
  'public.has_permission(account_id, ''inbox.manage'') AND public.can_access_line(account_id, whatsapp_config_id)');
SELECT rbac_private.install('inbox', 'messages',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.view'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.manage'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))',
  'EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = messages.conversation_id AND public.has_permission(c.account_id, ''inbox.manage'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))');
SELECT rbac_private.install('inbox', 'message_reactions',
  'EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.view'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))',
  'actor_id = auth.uid() AND EXISTS (SELECT 1 FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id WHERE m.id = message_reactions.message_id AND public.has_permission(c.account_id, ''inbox.send'') AND public.can_access_line(c.account_id, c.whatsapp_config_id))');

CREATE OR REPLACE FUNCTION public.rbac_guard_conversation_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role') THEN
    IF NEW.account_id <> OLD.account_id OR NEW.contact_id <> OLD.contact_id
      OR NEW.whatsapp_config_id IS DISTINCT FROM OLD.whatsapp_config_id OR NEW.user_id <> OLD.user_id THEN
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
DROP TRIGGER IF EXISTS rbac_conversation_update ON public.conversations;
CREATE TRIGGER rbac_conversation_update BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.rbac_guard_conversation_update();

-- Preserve public inbox RPC signatures while retiring their legacy check.
DO $$
DECLARE fn regprocedure; definition text;
BEGIN
  FOR fn IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('get_inbox_conversations_page', 'get_inbox_company_options', 'sync_waba_template')
  LOOP
    definition := pg_get_functiondef(fn);
    definition := replace(definition, 'public.is_account_member(p_account_id)', 'public.has_permission(p_account_id, ''inbox.view'')');
    definition := replace(definition, 'public.is_account_member(v_account, ''admin'')', 'public.has_permission(v_account, ''templates.edit'')');
    EXECUTE definition;
  END LOOP;
END;
$$;
