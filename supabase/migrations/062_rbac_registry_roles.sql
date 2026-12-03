-- SQL snapshot of src/lib/auth/permission-registry.ts. Tested for exact parity.
CREATE TABLE IF NOT EXISTS public.permissions (
  key text PRIMARY KEY,
  module text NOT NULL CHECK (btrim(module) <> ''),
  action text NOT NULL CHECK (btrim(action) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text NOT NULL CHECK (btrim(description) <> ''),
  delegable boolean NOT NULL,
  platform_only boolean NOT NULL DEFAULT false,
  CHECK (key = module || '.' || action),
  CHECK (NOT platform_only OR NOT delegable)
);

CREATE TABLE IF NOT EXISTS public.organization_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES public.accounts(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS organization_roles_account_name_key
  ON public.organization_roles (account_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS organization_roles_preset_name_key
  ON public.organization_roles (lower(name)) WHERE account_id IS NULL;

CREATE TABLE IF NOT EXISTS public.role_permissions (
  role_id uuid NOT NULL REFERENCES public.organization_roles(id) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES public.permissions(key) ON DELETE RESTRICT,
  PRIMARY KEY (role_id, permission_key)
);
CREATE INDEX IF NOT EXISTS role_permissions_permission_idx
  ON public.role_permissions (permission_key, role_id);

INSERT INTO public.permissions (key, module, action, name, description, delegable, platform_only)
SELECT module || '.' || action, module, action, name, description, module <> 'platform', module = 'platform'
FROM (VALUES
  ('dashboard', 'view', 'View Dashboard', 'View organization dashboard summaries.'),
  ('inbox', 'view', 'View Inbox', 'Read conversations and messages on granted lines.'),
  ('inbox', 'send', 'Send Messages', 'Send messages on granted WhatsApp lines.'),
  ('inbox', 'assign', 'Assign Conversations', 'Assign conversations on granted lines.'),
  ('inbox', 'manage', 'Manage Inbox', 'Manage conversation state on granted lines.'),
  ('contacts', 'view', 'View Contacts', 'Read organization contacts and their CRM details.'),
  ('contacts', 'create', 'Create Contacts', 'Add contacts to the organization.'),
  ('contacts', 'edit', 'Edit Contacts', 'Edit organization contacts and their CRM details.'),
  ('contacts', 'delete', 'Delete Contacts', 'Delete contacts from the organization.'),
  ('contacts', 'import', 'Import Contacts', 'Import contacts into the organization.'),
  ('contacts', 'export', 'Export Contacts', 'Export organization contact data.'),
  ('deals', 'view', 'View Deals', 'Read organization pipelines and deals.'),
  ('deals', 'create', 'Create Deals', 'Create organization deals.'),
  ('deals', 'edit', 'Edit Deals', 'Edit organization deals and their pipeline stages.'),
  ('deals', 'delete', 'Delete Deals', 'Delete organization deals.'),
  ('campaigns', 'view', 'View Campaigns', 'Read organization broadcasts and recipients.'),
  ('campaigns', 'create', 'Create Campaigns', 'Create organization broadcast campaigns.'),
  ('campaigns', 'edit', 'Edit Campaigns', 'Edit organization broadcast campaigns.'),
  ('campaigns', 'delete', 'Delete Campaigns', 'Delete organization broadcast campaigns.'),
  ('campaigns', 'send', 'Send Campaigns', 'Launch organization broadcast campaigns.'),
  ('automations', 'view', 'View Automations', 'Read organization automations and flows.'),
  ('automations', 'create', 'Create Automations', 'Create organization automations and flows.'),
  ('automations', 'edit', 'Edit Automations', 'Edit organization automations and flows.'),
  ('automations', 'delete', 'Delete Automations', 'Delete organization automations and flows.'),
  ('templates', 'view', 'View Templates', 'Read organization WhatsApp message templates.'),
  ('templates', 'create', 'Create Templates', 'Create organization message templates.'),
  ('templates', 'edit', 'Edit Templates', 'Edit organization message templates.'),
  ('templates', 'delete', 'Delete Templates', 'Delete organization message templates.'),
  ('templates', 'submit', 'Submit Templates', 'Submit organization templates for approval.'),
  ('ai', 'view', 'View AI Settings', 'Read organization AI configuration and knowledge.'),
  ('ai', 'configure', 'Configure AI', 'Manage organization AI settings and knowledge.'),
  ('whatsapp', 'view', 'View WhatsApp Lines', 'Read organization WhatsApp line metadata.'),
  ('whatsapp', 'manage', 'Manage WhatsApp Lines', 'Manage organization WhatsApp connections.'),
  ('reports', 'view', 'View Reports', 'Read organization analytics and reports.'),
  ('reports', 'export', 'Export Reports', 'Export organization analytics and reports.'),
  ('settings', 'view', 'View Settings', 'Read organization settings and audit history.'),
  ('settings', 'manage', 'Manage Settings', 'Manage organization configuration.'),
  ('api_keys', 'manage', 'Manage API Keys', 'Create and revoke organization API keys.'),
  ('members', 'view', 'View Members', 'Read organization memberships and access grants.'),
  ('members', 'invite', 'Invite Members', 'Invite users within the allowed delegation ceiling.'),
  ('members', 'edit', 'Edit Members', 'Edit organization member details within governance rules.'),
  ('members', 'deactivate', 'Deactivate Members', 'Change member status within governance rules.'),
  ('members', 'permissions', 'Manage Member Permissions', 'Manage roles and grants within the delegation ceiling.'),
  ('platform', 'organizations', 'Manage Organizations', 'Create, suspend and activate organizations through audited RPCs.'),
  ('platform', 'org_admins', 'Appoint Org Admins', 'Appoint organization Admins through audited RPCs.'),
  ('platform', 'global_settings', 'Manage Global Settings', 'Manage platform-wide configuration through audited RPCs.'),
  ('platform', 'registry', 'Manage Permission Registry', 'Manage the platform permission registry through audited RPCs.'),
  ('platform', 'audit', 'View Platform Audit', 'Read platform audit history through audited RPCs.')
) AS seed(module, action, name, description)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.organization_roles (id, account_id, name, description)
SELECT id::uuid, NULL::uuid, name, description
FROM (VALUES
  ('00000000-0000-4000-8000-000000000001', 'Support Agent', 'Inbox support and basic contact editing.'),
  ('00000000-0000-4000-8000-000000000002', 'Sales Manager', 'Contacts, deals and sales conversations.'),
  ('00000000-0000-4000-8000-000000000003', 'Marketing Manager', 'Campaigns, templates, contact import and reports.'),
  ('00000000-0000-4000-8000-000000000004', 'Viewer', 'Read-only access, with inbox visibility requiring line grants.')
) AS seed(id, name, description)
WHERE NOT EXISTS (SELECT 1 FROM public.organization_roles r WHERE r.id = seed.id::uuid);

INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, p.key FROM public.organization_roles r CROSS JOIN public.permissions p
WHERE r.account_id IS NULL AND NOT p.platform_only
  AND (
    (r.id = '00000000-0000-4000-8000-000000000001' AND p.key IN
      ('dashboard.view', 'inbox.view', 'inbox.send', 'inbox.assign', 'contacts.view', 'contacts.edit'))
    OR (r.id = '00000000-0000-4000-8000-000000000002' AND
      (p.module IN ('contacts', 'deals') OR p.key IN ('inbox.view', 'inbox.send', 'campaigns.view')))
    OR (r.id = '00000000-0000-4000-8000-000000000003' AND
      (p.module IN ('campaigns', 'templates', 'reports') OR p.key IN ('contacts.view', 'contacts.import')))
    OR (r.id = '00000000-0000-4000-8000-000000000004' AND p.action = 'view')
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = r.id AND rp.permission_key = p.key
  );

CREATE OR REPLACE FUNCTION public.rbac_guard_role_definition()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF OLD.account_id IS NULL THEN
    RAISE EXCEPTION 'Preset roles are immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.account_id IS DISTINCT FROM OLD.account_id THEN
      RAISE EXCEPTION 'Role identity and organization cannot change' USING ERRCODE = '23514';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.rbac_guard_role_permission()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND EXISTS (
    SELECT 1 FROM public.organization_roles WHERE id = OLD.role_id AND account_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Preset permissions are immutable' USING ERRCODE = '42501';
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF EXISTS (
      SELECT 1 FROM public.organization_roles WHERE id = NEW.role_id AND account_id IS NULL
    ) THEN
      RAISE EXCEPTION 'Preset permissions are immutable' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.permissions WHERE key = NEW.permission_key AND platform_only
    ) THEN
      RAISE EXCEPTION 'Organization roles cannot hold platform permissions' USING ERRCODE = '23514';
    END IF;
    -- Membership assignment takes a shared lock on this role. Updating its
    -- version here serializes concurrent permission edits with assignment.
    UPDATE public.organization_roles SET updated_at = updated_at WHERE id = NEW.role_id;
    RETURN NEW;
  END IF;
  UPDATE public.organization_roles SET updated_at = updated_at WHERE id = OLD.role_id;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.rbac_guard_role_definition() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.rbac_guard_role_permission() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS rbac_role_definition_guard ON public.organization_roles;
CREATE TRIGGER rbac_role_definition_guard
  BEFORE UPDATE OR DELETE ON public.organization_roles
  FOR EACH ROW EXECUTE FUNCTION public.rbac_guard_role_definition();
DROP TRIGGER IF EXISTS rbac_role_permission_guard ON public.role_permissions;
CREATE TRIGGER rbac_role_permission_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.role_permissions
  FOR EACH ROW EXECUTE FUNCTION public.rbac_guard_role_permission();

ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.permissions, public.organization_roles, public.role_permissions
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.permissions, public.organization_roles, public.role_permissions
  TO authenticated, service_role;
DROP POLICY IF EXISTS rbac_registry_read ON public.permissions;
CREATE POLICY rbac_registry_read ON public.permissions FOR SELECT TO authenticated
  USING (NOT platform_only);
-- Tenant role read policies are added after the membership helpers in 063.
