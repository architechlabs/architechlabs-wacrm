-- Read-only input to RBAC Gate A. Run only against the intended project.
-- This is not the complete per-user access baseline, a backup, or approval
-- to apply migrations. Store the resulting report outside the repository.
SELECT
  a.id AS account_id,
  a.name AS organization,
  a.owner_user_id,
  u.email AS owner_email,
  (SELECT count(*) FROM public.profiles p WHERE p.account_id = a.id) AS legacy_members,
  (SELECT count(*) FROM public.profiles p
    WHERE p.account_id = a.id AND p.account_role IN ('owner', 'admin')) AS legacy_admins,
  (SELECT count(*) FROM public.account_invitations i
    WHERE i.account_id = a.id AND i.accepted_at IS NULL AND i.expires_at > now()) AS pending_invitations,
  (SELECT count(*) FROM public.whatsapp_config w WHERE w.account_id = a.id) AS whatsapp_lines,
  (SELECT count(*) FROM public.contacts c
    WHERE c.account_id = a.id AND c.whatsapp_config_id IS NULL) AS contacts_without_line,
  (SELECT count(*) FROM public.conversations c
    WHERE c.account_id = a.id AND c.whatsapp_config_id IS NULL) AS conversations_without_line,
  (SELECT count(*) FROM public.broadcasts b
    WHERE b.account_id = a.id AND b.whatsapp_config_id IS NULL) AS broadcasts_without_line
FROM public.accounts a
JOIN auth.users u ON u.id = a.owner_user_id
ORDER BY a.name, a.id;
