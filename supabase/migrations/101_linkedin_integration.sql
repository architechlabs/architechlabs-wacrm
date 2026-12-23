-- ============================================================
-- 100_linkedin_integration
--
-- LinkedIn Company Page integration: one connected organization page
-- per workspace, cached page posts, and post comments/replies.
-- Tokens are AES-256-GCM encrypted by the application before write.
-- ============================================================

-- ------------------------------------------------------------
-- 1. linkedin_config (one per workspace)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.linkedin_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  connected_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  member_urn TEXT,
  member_name TEXT,
  member_email TEXT,
  organization_urn TEXT,
  organization_id TEXT,
  page_name TEXT,
  vanity_name TEXT,
  logo_url TEXT,
  access_token TEXT,
  refresh_token TEXT,
  token_expires_at TIMESTAMPTZ,
  refresh_token_expires_at TIMESTAMPTZ,
  scopes TEXT[] NOT NULL DEFAULT '{}',
  available_pages JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'selecting'
    CHECK (status IN ('selecting', 'connected', 'disconnected', 'error')),
  last_synced_at TIMESTAMPTZ,
  last_error TEXT,
  connected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT linkedin_config_account_id_key UNIQUE (account_id),
  CONSTRAINT linkedin_config_organization_urn_key UNIQUE (organization_urn),
  CONSTRAINT linkedin_config_connected_requires_page
    CHECK (status <> 'connected' OR organization_urn IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_linkedin_config_account_id
  ON public.linkedin_config (account_id);

-- ------------------------------------------------------------
-- 2. linkedin_posts (cached page posts + CRM-published posts)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.linkedin_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  linkedin_config_id UUID NOT NULL REFERENCES public.linkedin_config(id) ON DELETE CASCADE,
  post_urn TEXT NOT NULL,
  author_urn TEXT,
  commentary TEXT,
  content_type TEXT NOT NULL DEFAULT 'text'
    CHECK (content_type IN (
      'text', 'image', 'video', 'document', 'article', 'multi_image', 'poll', 'unknown'
    )),
  visibility TEXT,
  permalink TEXT,
  media_urn TEXT,
  media_url TEXT,
  lifecycle_state TEXT,
  source TEXT NOT NULL DEFAULT 'linkedin'
    CHECK (source IN ('linkedin', 'crm')),
  created_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  comment_count INTEGER NOT NULL DEFAULT 0,
  last_comment_at TIMESTAMPTZ,
  last_comment_preview TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT linkedin_posts_unique_per_config
    UNIQUE (linkedin_config_id, post_urn)
);

CREATE INDEX IF NOT EXISTS idx_linkedin_posts_account_activity
  ON public.linkedin_posts (account_id, last_comment_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_linkedin_posts_config_id
  ON public.linkedin_posts (linkedin_config_id);

-- ------------------------------------------------------------
-- 3. linkedin_comments (post comments + own replies)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.linkedin_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  linkedin_config_id UUID NOT NULL REFERENCES public.linkedin_config(id) ON DELETE CASCADE,
  post_id UUID NOT NULL REFERENCES public.linkedin_posts(id) ON DELETE CASCADE,
  comment_urn TEXT NOT NULL,
  parent_comment_urn TEXT,
  actor_urn TEXT,
  actor_name TEXT,
  text TEXT,
  commented_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_own BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT linkedin_comments_unique_per_config
    UNIQUE (linkedin_config_id, comment_urn)
);

CREATE INDEX IF NOT EXISTS idx_linkedin_comments_post_time
  ON public.linkedin_comments (post_id, commented_at ASC);

CREATE INDEX IF NOT EXISTS idx_linkedin_comments_account_id
  ON public.linkedin_comments (account_id);

CREATE INDEX IF NOT EXISTS idx_linkedin_comments_parent
  ON public.linkedin_comments (parent_comment_urn)
  WHERE parent_comment_urn IS NOT NULL;

-- ------------------------------------------------------------
-- 4. Grants & Row Level Security
-- ------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.linkedin_config,
  public.linkedin_posts,
  public.linkedin_comments
TO authenticated, service_role;

ALTER TABLE public.linkedin_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.linkedin_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.linkedin_comments ENABLE ROW LEVEL SECURITY;

-- linkedin_config
DROP POLICY IF EXISTS linkedin_config_select ON public.linkedin_config;
CREATE POLICY linkedin_config_select ON public.linkedin_config
  FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.view')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_config_insert ON public.linkedin_config;
CREATE POLICY linkedin_config_insert ON public.linkedin_config
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'linkedin.manage'));

DROP POLICY IF EXISTS linkedin_config_update ON public.linkedin_config;
CREATE POLICY linkedin_config_update ON public.linkedin_config
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'linkedin.manage'))
  WITH CHECK (public.has_permission(account_id, 'linkedin.manage'));

DROP POLICY IF EXISTS linkedin_config_delete ON public.linkedin_config;
CREATE POLICY linkedin_config_delete ON public.linkedin_config
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'linkedin.manage'));

-- linkedin_posts
DROP POLICY IF EXISTS linkedin_posts_select ON public.linkedin_posts;
CREATE POLICY linkedin_posts_select ON public.linkedin_posts
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'linkedin.view'));

DROP POLICY IF EXISTS linkedin_posts_insert ON public.linkedin_posts;
CREATE POLICY linkedin_posts_insert ON public.linkedin_posts
  FOR INSERT TO authenticated
  WITH CHECK (
    public.has_permission(account_id, 'linkedin.publish')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_posts_update ON public.linkedin_posts;
CREATE POLICY linkedin_posts_update ON public.linkedin_posts
  FOR UPDATE TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.publish')
    OR public.has_permission(account_id, 'linkedin.manage')
  )
  WITH CHECK (
    public.has_permission(account_id, 'linkedin.publish')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_posts_delete ON public.linkedin_posts;
CREATE POLICY linkedin_posts_delete ON public.linkedin_posts
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'linkedin.manage'));

-- linkedin_comments
DROP POLICY IF EXISTS linkedin_comments_select ON public.linkedin_comments;
CREATE POLICY linkedin_comments_select ON public.linkedin_comments
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'linkedin.view'));

DROP POLICY IF EXISTS linkedin_comments_insert ON public.linkedin_comments;
CREATE POLICY linkedin_comments_insert ON public.linkedin_comments
  FOR INSERT TO authenticated
  WITH CHECK (
    public.has_permission(account_id, 'linkedin.comments')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_comments_update ON public.linkedin_comments;
CREATE POLICY linkedin_comments_update ON public.linkedin_comments
  FOR UPDATE TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.comments')
    OR public.has_permission(account_id, 'linkedin.manage')
  )
  WITH CHECK (
    public.has_permission(account_id, 'linkedin.comments')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_comments_delete ON public.linkedin_comments;
CREATE POLICY linkedin_comments_delete ON public.linkedin_comments
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'linkedin.manage'));

-- ------------------------------------------------------------
-- 5. Realtime
-- ------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'linkedin_posts'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.linkedin_posts;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'linkedin_comments'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.linkedin_comments;
    END IF;
  END IF;
END $$;
