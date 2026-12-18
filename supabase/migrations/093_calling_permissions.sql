-- ============================================================
-- 093_calling_permissions
--
-- Register WhatsApp voice calling permissions in
-- public.permissions so admins can grant/revoke calling access
-- per user in Settings → User Permissions. Admins and owners
-- automatically receive all non-platform permissions through
-- the existing registry cache-refresh trigger.
--
-- Before this migration, calling was implicitly controlled by
-- inbox.send: anyone who could send messages could also place
-- and receive voice calls. To avoid breaking existing agents,
-- active members whose effective permissions already include
-- inbox.send are backfilled with explicit grant overrides for
-- all three calling permissions. Admins can revoke individual
-- access afterwards in the permission matrix.
-- ============================================================

INSERT INTO public.permissions (key, module, action, name, description, delegable, platform_only)
VALUES
  ('calls.view', 'calls', 'view', 'View Voice Calls', 'Read call history and active call state on granted lines.', true, false),
  ('calls.make', 'calls', 'make', 'Make Voice Calls', 'Start outbound WhatsApp voice calls on granted lines.', true, false),
  ('calls.receive', 'calls', 'receive', 'Receive Voice Calls', 'Answer incoming WhatsApp voice calls on granted lines.', true, false)
ON CONFLICT (key) DO NOTHING;

-- Preserve existing behavior: members who could send messages before this
-- migration keep full calling access until an admin revokes it.
INSERT INTO public.member_permission_overrides (account_id, user_id, permission_key, effect)
SELECT m.account_id, m.user_id, p.permission_key, 'grant'
FROM public.account_members m
CROSS JOIN (
  VALUES ('calls.view'), ('calls.make'), ('calls.receive')
) AS p(permission_key)
WHERE m.membership_role = 'member'
  AND m.status = 'active'
  AND 'inbox.send' = ANY(m.effective_permissions)
ON CONFLICT (account_id, user_id, permission_key) DO NOTHING;

-- The Viewer preset is defined as read-only access (every non-platform
-- 'view' permission), so it must gain calls.view as the registry grows.
-- instagram.view is included here as well: migration 084 registered the
-- instagram module without extending the preset, so fresh and mature
-- databases both converge on the same Viewer permission set here.
-- rbac_role_permission_guard deliberately blocks writes to preset roles,
-- including from migrations, so it is disabled for exactly these inserts
-- and re-enabled immediately after. The separate rbac_role_members_refresh
-- trigger stays enabled and recomputes member caches as usual.
ALTER TABLE public.role_permissions DISABLE TRIGGER rbac_role_permission_guard;
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, p.key
FROM public.organization_roles r
JOIN public.permissions p ON p.key IN ('calls.view', 'instagram.view')
WHERE r.id = '00000000-0000-4000-8000-000000000004'
  AND r.account_id IS NULL
ON CONFLICT (role_id, permission_key) DO NOTHING;
ALTER TABLE public.role_permissions ENABLE TRIGGER rbac_role_permission_guard;
