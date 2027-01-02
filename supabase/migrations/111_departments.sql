-- ============================================================
-- 111_departments
--
-- First-class departments (Sales / Support / Product / Engineering)
-- with members carrying an escalation level (1–3), plus nullable
-- department_id on conversations and voice_calls.
--
-- This is the Phase 1 foundation for the routing + SLA work:
--   * departments          — per-account routing groups (name, slug, color)
--   * department_members   — who belongs to a department + their level
--   * conversations.department_id / voice_calls.department_id
--                          — the department a chat/call was routed to
--
-- RLS follows the `tags` pattern (067_rls_settings.sql): read needs
-- settings.view, write needs settings.manage. Members are constrained
-- to real account_members rows via composite FK, so deleting a member
-- cascades out of their departments; deleting a department cascades
-- its member rows and unlinks conversations/calls (SET NULL).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  color text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT departments_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT departments_slug_shape CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,39}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS departments_account_slug_key
  ON public.departments (account_id, lower(slug));
CREATE UNIQUE INDEX IF NOT EXISTS departments_account_name_key
  ON public.departments (account_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_departments_account_id
  ON public.departments (account_id);

CREATE TABLE IF NOT EXISTS public.department_members (
  account_id uuid NOT NULL,
  department_id uuid NOT NULL,
  user_id uuid NOT NULL,
  level smallint NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (department_id, user_id),
  FOREIGN KEY (account_id, department_id)
    REFERENCES public.departments(account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, user_id)
    REFERENCES public.account_members(account_id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_department_members_account_user
  ON public.department_members (account_id, user_id);
CREATE INDEX IF NOT EXISTS idx_department_members_account_department
  ON public.department_members (account_id, department_id);

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS department_id uuid
  REFERENCES public.departments(id) ON DELETE SET NULL;
ALTER TABLE public.voice_calls
  ADD COLUMN IF NOT EXISTS department_id uuid
  REFERENCES public.departments(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_department
  ON public.conversations (department_id) WHERE department_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_voice_calls_department
  ON public.voice_calls (department_id) WHERE department_id IS NOT NULL;

DROP TRIGGER IF EXISTS set_updated_at ON public.departments;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.departments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS set_updated_at ON public.department_members;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.department_members
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.departments, public.department_members TO authenticated;
GRANT ALL ON public.departments, public.department_members TO service_role;

SELECT rbac_private.module_policies('settings', 'departments', 'account_id', 'settings', 'manage', 'manage', 'manage');
SELECT rbac_private.module_policies('settings', 'department_members', 'account_id', 'settings', 'manage', 'manage', 'manage');
