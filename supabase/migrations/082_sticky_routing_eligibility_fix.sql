-- ============================================================
-- 082_sticky_routing_eligibility_fix
--
-- Fixes sticky-route inbound resolution. The original resolver
-- checked line eligibility in TypeScript by reading a `role`
-- column that does not exist on account_members (the schema uses
-- `membership_role`). The query error made EVERY user fail
-- eligibility, so inbound replies on sticky threads fell through
-- to the unassigned branch, cleared conversations.assigned_agent_id,
-- and the sync trigger deleted the sticky route.
--
-- This migration moves eligibility into the database, mirroring
-- the membership branch of public.can_access_line exactly, so the
-- resolver calls one canonical SQL function instead of
-- reimplementing RBAC in TypeScript.
-- ============================================================

CREATE OR REPLACE FUNCTION public.can_user_access_line(
  p_account_id uuid,
  p_line_id uuid,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.account_members m
    JOIN public.accounts a ON a.id = m.account_id
    WHERE m.account_id = p_account_id
      AND m.user_id = p_user_id
      AND m.status = 'active'
      AND a.status = 'active'
      AND (
        m.membership_role IN ('owner', 'admin')
        OR EXISTS (
          SELECT 1 FROM public.member_line_grants g
          WHERE g.account_id = p_account_id
            AND g.user_id = p_user_id
            AND g.whatsapp_config_id = p_line_id
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION public.can_user_access_line(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_user_access_line(uuid, uuid, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
