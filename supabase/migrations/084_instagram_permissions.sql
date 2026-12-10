-- ============================================================
-- 084_instagram_permissions
--
-- Register Instagram Inbox permissions in public.permissions so
-- admins can grant/revoke Instagram access per user in
-- /settings/scopes. Admins and Platform Owners automatically
-- receive all non-platform permissions.
-- ============================================================

INSERT INTO public.permissions (key, module, action, name, description, delegable, platform_only)
VALUES
  ('instagram.view', 'instagram', 'view', 'View Instagram Inbox', 'Read Instagram DM conversations and messages.', true, false),
  ('instagram.send', 'instagram', 'send', 'Send Instagram Messages', 'Reply to Instagram DM conversations.', true, false),
  ('instagram.manage', 'instagram', 'manage', 'Manage Instagram Connection', 'Connect or disconnect the organization Instagram account.', true, false)
ON CONFLICT (key) DO NOTHING;

-- Update Instagram RLS policies to use the dedicated instagram.* permissions
DROP POLICY IF EXISTS instagram_config_select ON public.instagram_config;
CREATE POLICY instagram_config_select ON public.instagram_config
  FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'instagram.view')
    OR public.has_permission(account_id, 'instagram.manage')
  );

DROP POLICY IF EXISTS instagram_config_insert ON public.instagram_config;
CREATE POLICY instagram_config_insert ON public.instagram_config
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'instagram.manage'));

DROP POLICY IF EXISTS instagram_config_update ON public.instagram_config;
CREATE POLICY instagram_config_update ON public.instagram_config
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'instagram.manage'))
  WITH CHECK (public.has_permission(account_id, 'instagram.manage'));

DROP POLICY IF EXISTS instagram_config_delete ON public.instagram_config;
CREATE POLICY instagram_config_delete ON public.instagram_config
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'instagram.manage'));

DROP POLICY IF EXISTS instagram_contacts_select ON public.instagram_contacts;
CREATE POLICY instagram_contacts_select ON public.instagram_contacts
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'instagram.view'));

DROP POLICY IF EXISTS instagram_contacts_insert ON public.instagram_contacts;
CREATE POLICY instagram_contacts_insert ON public.instagram_contacts
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_contacts_update ON public.instagram_contacts;
CREATE POLICY instagram_contacts_update ON public.instagram_contacts
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'instagram.send'))
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_contacts_delete ON public.instagram_contacts;
CREATE POLICY instagram_contacts_delete ON public.instagram_contacts
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'instagram.manage'));

DROP POLICY IF EXISTS instagram_conversations_select ON public.instagram_conversations;
CREATE POLICY instagram_conversations_select ON public.instagram_conversations
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'instagram.view'));

DROP POLICY IF EXISTS instagram_conversations_insert ON public.instagram_conversations;
CREATE POLICY instagram_conversations_insert ON public.instagram_conversations
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_conversations_update ON public.instagram_conversations;
CREATE POLICY instagram_conversations_update ON public.instagram_conversations
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'instagram.send'))
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_conversations_delete ON public.instagram_conversations;
CREATE POLICY instagram_conversations_delete ON public.instagram_conversations
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'instagram.manage'));

DROP POLICY IF EXISTS instagram_messages_select ON public.instagram_messages;
CREATE POLICY instagram_messages_select ON public.instagram_messages
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'instagram.view'));

DROP POLICY IF EXISTS instagram_messages_insert ON public.instagram_messages;
CREATE POLICY instagram_messages_insert ON public.instagram_messages
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_messages_update ON public.instagram_messages;
CREATE POLICY instagram_messages_update ON public.instagram_messages
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'instagram.send'))
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_messages_delete ON public.instagram_messages;
CREATE POLICY instagram_messages_delete ON public.instagram_messages
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'instagram.manage'));
