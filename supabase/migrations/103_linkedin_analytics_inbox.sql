-- ============================================================
-- 103_linkedin_analytics_inbox
--
-- LinkedIn analytics snapshots + comments-inbox upgrades:
--   * post assignment to teammates
--   * internal team-only notes on posts
--   * daily page/follower/share metrics and per-post metrics
--   * commenters can update posts (assign/mark read) and read
--     posts/comments they work on
-- ============================================================

-- ------------------------------------------------------------
-- 1. linkedin_posts assignment + linkedin_config analytics cursor
-- ------------------------------------------------------------
ALTER TABLE public.linkedin_posts
  ADD COLUMN IF NOT EXISTS assigned_to_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_linkedin_posts_account_assignee
  ON public.linkedin_posts (account_id, assigned_to_user_id);

ALTER TABLE public.linkedin_config
  ADD COLUMN IF NOT EXISTS last_analytics_synced_at TIMESTAMPTZ;

-- ------------------------------------------------------------
-- 2. linkedin_post_notes (internal, team-only)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.linkedin_post_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  post_id UUID NOT NULL REFERENCES public.linkedin_posts(id) ON DELETE CASCADE,
  author_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  body TEXT NOT NULL CHECK (btrim(body) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_linkedin_post_notes_post_created
  ON public.linkedin_post_notes (post_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_linkedin_post_notes_account_id
  ON public.linkedin_post_notes (account_id);

-- ------------------------------------------------------------
-- 3. linkedin_metrics_daily (daily page/follower/share snapshots)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.linkedin_metrics_daily (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  linkedin_config_id UUID NOT NULL REFERENCES public.linkedin_config(id) ON DELETE CASCADE,
  metric_date DATE NOT NULL,
  followers_total INTEGER,
  follower_gain INTEGER NOT NULL DEFAULT 0,
  page_views INTEGER NOT NULL DEFAULT 0,
  unique_page_views INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  unique_impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  engagement DOUBLE PRECISION NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT linkedin_metrics_daily_unique
    UNIQUE (linkedin_config_id, metric_date)
);

CREATE INDEX IF NOT EXISTS idx_linkedin_metrics_daily_account_date
  ON public.linkedin_metrics_daily (account_id, metric_date DESC);

-- ------------------------------------------------------------
-- 4. linkedin_post_metrics (lifetime per-post statistics)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.linkedin_post_metrics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  linkedin_config_id UUID NOT NULL REFERENCES public.linkedin_config(id) ON DELETE CASCADE,
  post_id UUID NOT NULL REFERENCES public.linkedin_posts(id) ON DELETE CASCADE,
  impressions INTEGER NOT NULL DEFAULT 0,
  unique_impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  engagement DOUBLE PRECISION NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT linkedin_post_metrics_post_id_key UNIQUE (post_id)
);

CREATE INDEX IF NOT EXISTS idx_linkedin_post_metrics_account_id
  ON public.linkedin_post_metrics (account_id);

-- ------------------------------------------------------------
-- 5. Grants & RLS
-- ------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.linkedin_post_notes
TO authenticated, service_role;

-- Analytics snapshots are read-only for authenticated users; writes are
-- service-role only (analytics sync route / worker).
GRANT SELECT ON
  public.linkedin_metrics_daily,
  public.linkedin_post_metrics
TO authenticated;
GRANT ALL ON
  public.linkedin_metrics_daily,
  public.linkedin_post_metrics
TO service_role;

ALTER TABLE public.linkedin_post_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.linkedin_metrics_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.linkedin_post_metrics ENABLE ROW LEVEL SECURITY;

-- linkedin_post_notes
DROP POLICY IF EXISTS linkedin_post_notes_select ON public.linkedin_post_notes;
CREATE POLICY linkedin_post_notes_select ON public.linkedin_post_notes
  FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.view')
    OR public.has_permission(account_id, 'linkedin.comments')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_post_notes_insert ON public.linkedin_post_notes;
CREATE POLICY linkedin_post_notes_insert ON public.linkedin_post_notes
  FOR INSERT TO authenticated
  WITH CHECK (
    author_user_id = auth.uid()
    AND (
      public.has_permission(account_id, 'linkedin.comments')
      OR public.has_permission(account_id, 'linkedin.manage')
    )
  );

DROP POLICY IF EXISTS linkedin_post_notes_update ON public.linkedin_post_notes;
CREATE POLICY linkedin_post_notes_update ON public.linkedin_post_notes
  FOR UPDATE TO authenticated
  USING (
    (
      author_user_id = auth.uid()
      AND public.has_permission(account_id, 'linkedin.comments')
    )
    OR public.has_permission(account_id, 'linkedin.manage')
  )
  WITH CHECK (
    (
      author_user_id = auth.uid()
      AND public.has_permission(account_id, 'linkedin.comments')
    )
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_post_notes_delete ON public.linkedin_post_notes;
CREATE POLICY linkedin_post_notes_delete ON public.linkedin_post_notes
  FOR DELETE TO authenticated
  USING (
    (
      author_user_id = auth.uid()
      AND public.has_permission(account_id, 'linkedin.comments')
    )
    OR public.has_permission(account_id, 'linkedin.manage')
  );

-- linkedin_metrics_daily
DROP POLICY IF EXISTS linkedin_metrics_daily_select ON public.linkedin_metrics_daily;
CREATE POLICY linkedin_metrics_daily_select ON public.linkedin_metrics_daily
  FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.view')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

-- linkedin_post_metrics
DROP POLICY IF EXISTS linkedin_post_metrics_select ON public.linkedin_post_metrics;
CREATE POLICY linkedin_post_metrics_select ON public.linkedin_post_metrics
  FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.view')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

-- ------------------------------------------------------------
-- 6. Widen LinkedIn inbox read/update policies for agents
-- ------------------------------------------------------------
DROP POLICY IF EXISTS linkedin_posts_select ON public.linkedin_posts;
CREATE POLICY linkedin_posts_select ON public.linkedin_posts
  FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.view')
    OR public.has_permission(account_id, 'linkedin.comments')
    OR public.has_permission(account_id, 'linkedin.publish')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_posts_update ON public.linkedin_posts;
CREATE POLICY linkedin_posts_update ON public.linkedin_posts
  FOR UPDATE TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.comments')
    OR public.has_permission(account_id, 'linkedin.publish')
    OR public.has_permission(account_id, 'linkedin.manage')
  )
  WITH CHECK (
    public.has_permission(account_id, 'linkedin.comments')
    OR public.has_permission(account_id, 'linkedin.publish')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

DROP POLICY IF EXISTS linkedin_comments_select ON public.linkedin_comments;
CREATE POLICY linkedin_comments_select ON public.linkedin_comments
  FOR SELECT TO authenticated
  USING (
    public.has_permission(account_id, 'linkedin.view')
    OR public.has_permission(account_id, 'linkedin.comments')
    OR public.has_permission(account_id, 'linkedin.manage')
  );

-- ------------------------------------------------------------
-- 7. Realtime for internal notes
-- ------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'linkedin_post_notes'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.linkedin_post_notes;
    END IF;
  END IF;
END $$;
