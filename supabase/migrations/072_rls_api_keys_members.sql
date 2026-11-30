SELECT rbac_private.install('account', 'accounts', 'public.is_active_member(id)', 'false',
  'public.has_permission(id, ''settings.manage'')', 'false');
SELECT rbac_private.module_policies('account', 'api_keys', 'account_id', 'api_keys', 'manage', 'manage', 'manage');
-- API keys have one management capability, not a separate view capability.
DROP POLICY rbac_select ON public.api_keys;
CREATE POLICY rbac_select ON public.api_keys FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'api_keys.manage'));
SELECT rbac_private.install('account', 'account_invitations', 'public.has_permission(account_id, ''members.view'')', 'false', 'false', 'false');
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.account_invitations FROM PUBLIC, anon, authenticated;
SELECT rbac_private.install('account', 'whatsapp_config',
  'public.has_permission(account_id, ''whatsapp.view'') OR public.has_permission(account_id, ''campaigns.send'') OR (public.has_permission(account_id, ''inbox.send'') AND public.can_access_line(account_id, id))',
  'public.has_permission(account_id, ''whatsapp.manage'')', 'public.has_permission(account_id, ''whatsapp.manage'')', 'public.has_permission(account_id, ''whatsapp.manage'')');
SELECT rbac_private.install('account', 'quick_replies', 'public.has_permission(account_id, ''inbox.view'')',
  'public.has_permission(account_id, ''inbox.manage'')', 'public.has_permission(account_id, ''inbox.manage'')', 'public.has_permission(account_id, ''inbox.manage'')');
SELECT rbac_private.install('account', 'member_presence', 'public.is_active_member(account_id)',
  'user_id = auth.uid() AND public.is_active_member(account_id)', 'user_id = auth.uid() AND public.is_active_member(account_id)', 'false');
SELECT rbac_private.install('account', 'notifications',
  'user_id = auth.uid() AND public.is_active_member(account_id) AND (conversation_id IS NULL OR EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = notifications.conversation_id AND public.can_access_line(notifications.account_id, c.whatsapp_config_id)))',
  'false', 'user_id = auth.uid() AND public.is_active_member(account_id)', 'user_id = auth.uid() AND public.is_active_member(account_id)');
-- Role definitions are read-only for organization members (RPC-governed writes).
SELECT rbac_private.install('account', 'organization_roles',
  'account_id IS NULL OR public.is_active_member(account_id)', 'false', 'false', 'false');
SELECT rbac_private.install('account', 'role_permissions',
  'EXISTS (SELECT 1 FROM public.organization_roles r WHERE r.id = role_permissions.role_id AND (r.account_id IS NULL OR public.is_active_member(r.account_id)))',
  'false', 'false', 'false');
SELECT rbac_private.install('account', 'webhook_endpoints', 'public.has_permission(account_id, ''settings.manage'')',
  'public.has_permission(account_id, ''settings.manage'')', 'public.has_permission(account_id, ''settings.manage'')', 'public.has_permission(account_id, ''settings.manage'')');
SELECT rbac_private.install('account', 'audit_log', 'public.has_permission(account_id, ''settings.view'')', 'false', 'false', 'false');
GRANT SELECT ON public.audit_log TO authenticated;

-- Legacy SECURITY DEFINER mutation RPCs must not bypass the new governance.
REVOKE ALL ON FUNCTION public.set_member_role(uuid, public.account_role_enum),
  public.remove_account_member(uuid), public.transfer_account_ownership(uuid)
  FROM PUBLIC, anon, authenticated;
