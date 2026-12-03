-- On populated databases this requires the baseline/staging/backup gates.
-- Deliberate identity changes and dependent-row moves are NOT inferred by name.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles)
     AND current_setting('app.rbac.backfill_approved', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'RBAC backfill requires approved baseline, backup and staging rehearsal (app.rbac.backfill_approved)';
  END IF;
END;
$$;

-- Optional operator-approved identity decisions, supplied as JSON arrays of
-- user UUIDs in the applying session before this migration runs:
--   app.rbac.viewer_users   — users placed on the shared preset "Viewer" role
--                             instead of a per-organization migrated role
--   app.rbac.no_line_users  — members receiving no WhatsApp line grants
-- Identity changes are never inferred by name; every exception is explicit.
CREATE TEMPORARY TABLE rbac_viewer_users(user_id uuid PRIMARY KEY);
CREATE TEMPORARY TABLE rbac_no_line_users(user_id uuid PRIMARY KEY);
DO $$
BEGIN
  INSERT INTO rbac_viewer_users
  SELECT x::uuid FROM jsonb_array_elements_text(
    COALESCE(NULLIF(current_setting('app.rbac.viewer_users', true), ''), '[]')::jsonb) x;
  INSERT INTO rbac_no_line_users
  SELECT x::uuid FROM jsonb_array_elements_text(
    COALESCE(NULLIF(current_setting('app.rbac.no_line_users', true), ''), '[]')::jsonb) x;
END $$;

INSERT INTO public.organization_roles(account_id, name, description)
SELECT a.id, seed.name, 'Legacy access snapshot; verify against the approved baseline.'
FROM public.accounts a CROSS JOIN (VALUES ('Agent (migrated)'), ('Viewer (migrated)')) seed(name)
WHERE NOT EXISTS (
  SELECT 1 FROM public.organization_roles r WHERE r.account_id = a.id AND lower(r.name) = lower(seed.name)
);
INSERT INTO public.role_permissions(role_id, permission_key)
SELECT r.id, p.key FROM public.organization_roles r CROSS JOIN public.permissions p
WHERE r.account_id IS NOT NULL AND NOT p.platform_only
  AND (
    (r.name = 'Viewer (migrated)' AND p.action = 'view')
    OR (r.name = 'Agent (migrated)' AND (
      p.action = 'view' OR p.module IN ('inbox', 'contacts', 'deals', 'campaigns', 'automations')
    ))
  )
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x WHERE x.role_id = r.id AND x.permission_key = p.key);

-- Exactly one Owner per organization: the earliest legacy 'owner' row wins;
-- any additional owner rows (should not exist, but data is data) demote to Admin.
INSERT INTO public.account_members(account_id, user_id, membership_role, role_id)
SELECT p.account_id, p.user_id,
  CASE WHEN p.account_role = 'owner' AND p.owner_rn = 1 THEN 'owner'
       WHEN p.account_role IN ('owner', 'admin') THEN 'admin'
       ELSE 'member' END,
  CASE WHEN p.account_role IN ('owner', 'admin') THEN NULL
       WHEN v.user_id IS NOT NULL THEN preset.id
       ELSE r.id END
FROM (
  SELECT pr.*, row_number() OVER (
    PARTITION BY pr.account_id, (pr.account_role = 'owner') ORDER BY pr.created_at
  ) AS owner_rn
  FROM public.profiles pr
) p
LEFT JOIN rbac_viewer_users v ON v.user_id = p.user_id
LEFT JOIN public.organization_roles preset
  ON preset.account_id IS NULL AND preset.name = 'Viewer'
LEFT JOIN public.organization_roles r ON r.account_id = p.account_id
  AND r.name = CASE WHEN p.account_role = 'agent' THEN 'Agent (migrated)' ELSE 'Viewer (migrated)' END
WHERE p.account_id IS NOT NULL
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO public.member_line_grants(account_id, user_id, whatsapp_config_id)
SELECT m.account_id, m.user_id, w.id
FROM public.account_members m JOIN public.whatsapp_config w ON w.account_id = m.account_id
WHERE m.membership_role = 'member'
  AND NOT EXISTS (SELECT 1 FROM rbac_no_line_users n WHERE n.user_id = m.user_id)
ON CONFLICT DO NOTHING;

UPDATE public.account_invitations i SET role_id = r.id
FROM public.organization_roles r
WHERE i.accepted_at IS NULL AND i.role IN ('agent', 'viewer') AND i.role_id IS NULL
  AND r.account_id = i.account_id
  AND r.name = CASE WHEN i.role = 'agent' THEN 'Agent (migrated)' ELSE 'Viewer (migrated)' END;
UPDATE public.account_invitations SET membership_role = 'admin'
WHERE role = 'admin' AND membership_role IS NULL;
INSERT INTO public.invitation_line_grants(account_id, invitation_id, whatsapp_config_id)
SELECT i.account_id, i.id, w.id FROM public.account_invitations i
JOIN public.whatsapp_config w ON w.account_id = i.account_id
WHERE i.accepted_at IS NULL AND i.role IN ('agent', 'viewer')
ON CONFLICT DO NOTHING;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.profiles p LEFT JOIN public.account_members m ON m.user_id = p.user_id
    WHERE p.account_id IS NOT NULL AND (m.user_id IS NULL OR m.account_id <> p.account_id)
  ) THEN
    RAISE EXCEPTION 'RBAC backfill/profile mapping mismatch; do not continue';
  END IF;
END;
$$;
