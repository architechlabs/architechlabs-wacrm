-- ============================================================
-- 101_linkedin_permissions
--
-- Register LinkedIn Company Page permissions in public.permissions
-- so admins can grant/revoke LinkedIn access per user. Admins and
-- Platform Owners automatically receive all non-platform permissions
-- through the existing registry cache-refresh trigger.
-- ============================================================

INSERT INTO public.permissions (key, module, action, name, description, delegable, platform_only)
VALUES
  ('linkedin.view', 'linkedin', 'view', 'View LinkedIn', 'Read the connected LinkedIn page, posts and comments.', true, false),
  ('linkedin.comments', 'linkedin', 'comments', 'Reply to LinkedIn Comments', 'Reply publicly to comments on LinkedIn page posts.', true, false),
  ('linkedin.publish', 'linkedin', 'publish', 'Publish LinkedIn Posts', 'Publish text and image posts to the LinkedIn page.', true, false),
  ('linkedin.manage', 'linkedin', 'manage', 'Manage LinkedIn Connection', 'Connect, disconnect and select the organization LinkedIn page.', true, false)
ON CONFLICT (key) DO NOTHING;

-- The Viewer preset is read-only access (every non-platform 'view'
-- permission), so it must gain linkedin.view as the registry grows.
-- rbac_role_permission_guard blocks writes to preset roles, including
-- from migrations, so it is disabled for this insert and re-enabled
-- immediately after.
ALTER TABLE public.role_permissions DISABLE TRIGGER rbac_role_permission_guard;
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, p.key
FROM public.organization_roles r
JOIN public.permissions p ON p.key IN ('linkedin.view')
WHERE r.id = '00000000-0000-4000-8000-000000000004'
  AND r.account_id IS NULL
ON CONFLICT (role_id, permission_key) DO NOTHING;
ALTER TABLE public.role_permissions ENABLE TRIGGER rbac_role_permission_guard;
