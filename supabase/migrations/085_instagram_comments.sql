-- ============================================================
-- 085_instagram_comments
--
-- Instagram post comments inbox: media cache (one row per
-- commented-on post) + comments (threaded one level via
-- parent_ig_comment_id), ingested from the `comments` webhook
-- field. Grouped-by-post UI in /instagram with public replies.
-- ============================================================

-- ------------------------------------------------------------
-- 1. instagram_media (post context cache, one per IG media)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.instagram_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  instagram_config_id UUID NOT NULL REFERENCES public.instagram_config(id) ON DELETE CASCADE,
  ig_media_id TEXT NOT NULL,
  media_product_type TEXT,
  caption TEXT,
  media_url TEXT,
  thumbnail_url TEXT,
  permalink TEXT,
  media_timestamp TIMESTAMPTZ,
  last_comment_at TIMESTAMPTZ,
  last_comment_preview TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT instagram_media_unique_per_config
    UNIQUE (instagram_config_id, ig_media_id)
);

CREATE INDEX IF NOT EXISTS idx_instagram_media_account_activity
  ON public.instagram_media (account_id, last_comment_at DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS idx_instagram_media_config_id
  ON public.instagram_media (instagram_config_id);

-- ------------------------------------------------------------
-- 2. instagram_comments
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.instagram_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  instagram_config_id UUID NOT NULL REFERENCES public.instagram_config(id) ON DELETE CASCADE,
  media_id UUID NOT NULL REFERENCES public.instagram_media(id) ON DELETE CASCADE,
  ig_comment_id TEXT NOT NULL,
  parent_ig_comment_id TEXT,
  from_igsid TEXT,
  from_username TEXT,
  text TEXT,
  commented_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_own BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT instagram_comments_unique_per_config
    UNIQUE (instagram_config_id, ig_comment_id)
);

CREATE INDEX IF NOT EXISTS idx_instagram_comments_media_time
  ON public.instagram_comments (media_id, commented_at ASC);

CREATE INDEX IF NOT EXISTS idx_instagram_comments_account_id
  ON public.instagram_comments (account_id);

CREATE INDEX IF NOT EXISTS idx_instagram_comments_parent
  ON public.instagram_comments (parent_ig_comment_id)
  WHERE parent_ig_comment_id IS NOT NULL;

-- ------------------------------------------------------------
-- 3. Grants & Row Level Security
-- ------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.instagram_media,
  public.instagram_comments
TO authenticated, service_role;

ALTER TABLE public.instagram_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instagram_comments ENABLE ROW LEVEL SECURITY;

-- instagram_media
DROP POLICY IF EXISTS instagram_media_select ON public.instagram_media;
CREATE POLICY instagram_media_select ON public.instagram_media
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'instagram.view'));

DROP POLICY IF EXISTS instagram_media_insert ON public.instagram_media;
CREATE POLICY instagram_media_insert ON public.instagram_media
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_media_update ON public.instagram_media;
CREATE POLICY instagram_media_update ON public.instagram_media
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'instagram.send'))
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_media_delete ON public.instagram_media;
CREATE POLICY instagram_media_delete ON public.instagram_media
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'instagram.manage'));

-- instagram_comments
DROP POLICY IF EXISTS instagram_comments_select ON public.instagram_comments;
CREATE POLICY instagram_comments_select ON public.instagram_comments
  FOR SELECT TO authenticated
  USING (public.has_permission(account_id, 'instagram.view'));

DROP POLICY IF EXISTS instagram_comments_insert ON public.instagram_comments;
CREATE POLICY instagram_comments_insert ON public.instagram_comments
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_comments_update ON public.instagram_comments;
CREATE POLICY instagram_comments_update ON public.instagram_comments
  FOR UPDATE TO authenticated
  USING (public.has_permission(account_id, 'instagram.send'))
  WITH CHECK (public.has_permission(account_id, 'instagram.send'));

DROP POLICY IF EXISTS instagram_comments_delete ON public.instagram_comments;
CREATE POLICY instagram_comments_delete ON public.instagram_comments
  FOR DELETE TO authenticated
  USING (public.has_permission(account_id, 'instagram.manage'));

-- ------------------------------------------------------------
-- 4. Supabase Realtime publication
-- ------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'instagram_media'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.instagram_media;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'instagram_comments'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.instagram_comments;
  END IF;
END $$;
