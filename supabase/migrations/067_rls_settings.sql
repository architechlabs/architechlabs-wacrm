CREATE TABLE IF NOT EXISTS rbac_private.policy_backups (
  group_name text NOT NULL, table_name text NOT NULL, policies jsonb NOT NULL,
  PRIMARY KEY (group_name, table_name)
);
CREATE OR REPLACE FUNCTION rbac_private.install(
  grp text, tbl text, rd text, ins text, upd text, del text
) RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE p record;
BEGIN
  IF to_regclass('public.' || tbl) IS NULL THEN RAISE EXCEPTION 'Missing RBAC policy target: %', tbl; END IF;
  INSERT INTO rbac_private.policy_backups
    SELECT grp, tbl, COALESCE(jsonb_agg(to_jsonb(x)), '[]')
    FROM pg_policies x WHERE schemaname = 'public' AND tablename = tbl
    ON CONFLICT DO NOTHING;
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl
  LOOP EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, tbl); END LOOP;
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('CREATE POLICY rbac_select ON public.%I FOR SELECT TO authenticated USING (%s)', tbl, rd);
  EXECUTE format('CREATE POLICY rbac_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (%s)', tbl, ins);
  EXECUTE format('CREATE POLICY rbac_update ON public.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', tbl, upd, upd);
  EXECUTE format('CREATE POLICY rbac_delete ON public.%I FOR DELETE TO authenticated USING (%s)', tbl, del);
END;
$$;
CREATE OR REPLACE FUNCTION rbac_private.module_policies(
  grp text, tbl text, scope text, module text, ins text DEFAULT 'create', upd text DEFAULT 'edit', del text DEFAULT 'delete'
) RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  PERFORM rbac_private.install(grp, tbl,
    format('public.has_permission((%s), %L)', scope, module || '.view'),
    format('public.has_permission((%s), %L)', scope, module || '.' || ins),
    format('public.has_permission((%s), %L)', scope, module || '.' || upd),
    format('public.has_permission((%s), %L)', scope, module || '.' || del));
END;
$$;
CREATE OR REPLACE FUNCTION rbac_private.restore_policies(grp text)
RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE b record; p record; old jsonb; roles text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rbac_private.policy_backups WHERE group_name = grp) THEN
    RAISE EXCEPTION 'No policy backup for group %', grp;
  END IF;
  FOR b IN SELECT * FROM rbac_private.policy_backups WHERE group_name = grp LOOP
    FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = b.table_name
    LOOP EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, b.table_name); END LOOP;
    FOR old IN SELECT * FROM jsonb_array_elements(b.policies) LOOP
      SELECT string_agg(quote_ident(x), ', ') INTO roles FROM jsonb_array_elements_text(old->'roles') x;
      EXECUTE format('CREATE POLICY %I ON public.%I AS %s FOR %s TO %s%s%s',
        old->>'policyname', b.table_name, old->>'permissive', old->>'cmd', roles,
        CASE WHEN old->>'qual' IS NULL THEN '' ELSE ' USING (' || (old->>'qual') || ')' END,
        CASE WHEN old->>'with_check' IS NULL THEN '' ELSE ' WITH CHECK (' || (old->>'with_check') || ')' END);
    END LOOP;
  END LOOP;
END;
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rbac_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA rbac_private FROM PUBLIC, anon, authenticated, service_role;

-- Table-level DML privileges for the browser role. RLS decides WHICH rows;
-- these grants only decide whether the role may attempt the operation at
-- all. Production historically inherited them from Supabase default
-- privileges (which only cover tables created by the postgres role) — the
-- explicit grants remove that environment dependency. Governance tables
-- are re-restricted immediately after.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
REVOKE INSERT, UPDATE, DELETE ON public.account_members, public.member_permission_overrides,
  public.member_line_grants, public.invitation_line_grants, public.account_invitations,
  public.audit_log, public.permissions, public.organization_roles, public.role_permissions
  FROM authenticated;
REVOKE ALL ON public.platform_owner, public.platform_settings FROM authenticated;

SELECT rbac_private.module_policies('settings', 'tags', 'account_id', 'settings', 'manage', 'manage', 'manage');
SELECT rbac_private.module_policies('settings', 'custom_fields', 'account_id', 'settings', 'manage', 'manage', 'manage');
SELECT rbac_private.install('settings', 'pipelines',
  'public.has_permission(account_id, ''deals.view'')', 'public.has_permission(account_id, ''settings.manage'')',
  'public.has_permission(account_id, ''settings.manage'')', 'public.has_permission(account_id, ''settings.manage'')');
SELECT rbac_private.install('settings', 'pipeline_stages',
  'EXISTS (SELECT 1 FROM public.pipelines p WHERE p.id = pipeline_stages.pipeline_id AND public.has_permission(p.account_id, ''deals.view''))',
  'EXISTS (SELECT 1 FROM public.pipelines p WHERE p.id = pipeline_stages.pipeline_id AND public.has_permission(p.account_id, ''settings.manage''))',
  'EXISTS (SELECT 1 FROM public.pipelines p WHERE p.id = pipeline_stages.pipeline_id AND public.has_permission(p.account_id, ''settings.manage''))',
  'EXISTS (SELECT 1 FROM public.pipelines p WHERE p.id = pipeline_stages.pipeline_id AND public.has_permission(p.account_id, ''settings.manage''))');
SELECT rbac_private.module_policies('settings', 'message_templates', 'account_id', 'templates');
SELECT rbac_private.module_policies('settings', 'ai_configs', 'account_id', 'ai', 'configure', 'configure', 'configure');
SELECT rbac_private.module_policies('settings', 'ai_knowledge_documents', 'account_id', 'ai', 'configure', 'configure', 'configure');
SELECT rbac_private.module_policies('settings', 'ai_knowledge_chunks', 'account_id', 'ai', 'configure', 'configure', 'configure');
SELECT rbac_private.install('settings', 'ai_usage_log', 'public.has_permission(account_id, ''ai.configure'')', 'false', 'false', 'false');
