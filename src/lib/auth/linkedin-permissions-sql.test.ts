import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const id = (n: number) =>
  `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const orgA = id(1),
  orgB = id(2),
  orgC = id(3),
  orgD = id(4);
const adminA = id(11),
  viewerA = id(12),
  commenterA = id(13),
  publisherA = id(14),
  managerA = id(15),
  adminB = id(16);
const roleViewer = id(21),
  roleCommenter = id(22),
  rolePublisher = id(23),
  roleManager = id(24);
const configA = id(31),
  configB = id(32);
const postA = id(41),
  postB = id(42);
const commentA = id(51),
  commentB = id(52);
const noteA = id(61),
  noteB = id(62),
  noteA2 = id(63);
const metricA = id(71),
  metricB = id(72),
  postMetricA = id(73),
  postMetricB = id(74);

const ORG_A_URN = 'urn:li:organization:111';
const ORG_B_URN = 'urn:li:organization:222';

describe('LinkedIn migrations 101-103: permissions, constraints and RLS', () => {
  let db: PGlite;

  async function fails(run: () => Promise<unknown>, code?: string) {
    await db.exec('SAVEPOINT expected_failure');
    let error: unknown;
    try {
      await run();
    } catch (caught) {
      error = caught;
    }
    await db.exec(
      'ROLLBACK TO SAVEPOINT expected_failure; RELEASE SAVEPOINT expected_failure'
    );
    expect(error).toBeInstanceOf(Error);
    if (code) expect(error).toMatchObject({ code });
  }

  async function asUser<T>(user: string, run: () => Promise<T>): Promise<T> {
    await db.exec('BEGIN');
    try {
      await db.exec('SET LOCAL ROLE authenticated');
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [
        user,
      ]);
      return await run();
    } finally {
      await db.exec('ROLLBACK');
    }
  }

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
      CREATE TABLE accounts (
        id uuid PRIMARY KEY, name text NOT NULL,
        owner_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE profiles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid UNIQUE REFERENCES auth.users(id),
        account_id uuid NOT NULL REFERENCES accounts(id), account_role text NOT NULL,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE whatsapp_config (
        id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id), phone_number_id text UNIQUE
      );
      CREATE TABLE account_invitations (
        id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id), token_hash text UNIQUE,
        role text NOT NULL CHECK (role IN ('admin', 'agent', 'viewer')),
        created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
        expires_at timestamptz NOT NULL, accepted_at timestamptz,
        accepted_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL
      );
      CREATE FUNCTION is_account_member(target_account_id uuid) RETURNS boolean
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
          SELECT EXISTS (SELECT 1 FROM profiles WHERE user_id = auth.uid() AND account_id = target_account_id)
        $$;
      ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
      ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
      CREATE POLICY legacy_accounts ON accounts FOR SELECT TO authenticated USING (is_account_member(id));
      CREATE POLICY legacy_accounts_update ON accounts FOR UPDATE TO authenticated USING (is_account_member(id));
      CREATE POLICY legacy_profiles ON profiles FOR SELECT TO authenticated USING (user_id = auth.uid());
      GRANT SELECT ON accounts, profiles TO authenticated;
      GRANT UPDATE ON accounts TO authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
    `);

    for (const file of [
      '060_rbac_platform_owner.sql',
      '061_rbac_org_status_audit.sql',
      '062_rbac_registry_roles.sql',
      '063_rbac_membership_grants.sql',
      '101_linkedin_integration.sql',
      '102_linkedin_permissions.sql',
      '103_linkedin_analytics_inbox.sql',
    ]) {
      await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
    }

    await db.query('INSERT INTO auth.users SELECT unnest($1::uuid[])', [
      [adminA, viewerA, commenterA, publisherA, managerA, adminB],
    ]);
    await db.query(
      `INSERT INTO accounts(id, name, owner_user_id) VALUES
       ($1, 'Org A', $2), ($3, 'Org B', $4), ($5, 'Org C', NULL), ($6, 'Org D', NULL)`,
      [orgA, adminA, orgB, adminB, orgC, orgD]
    );

    await db.query(
      `INSERT INTO organization_roles(id, account_id, name) VALUES
       ($1, $5, 'Viewer'), ($2, $5, 'Commenter'), ($3, $5, 'Publisher'), ($4, $5, 'Manager')`,
      [roleViewer, roleCommenter, rolePublisher, roleManager, orgA]
    );
    await db.query(
      `INSERT INTO role_permissions(role_id, permission_key) VALUES
       ($1, 'linkedin.view'),
       ($2, 'linkedin.view'), ($2, 'linkedin.comments'),
       ($3, 'linkedin.view'), ($3, 'linkedin.publish'),
       ($4, 'linkedin.view'), ($4, 'linkedin.comments'),
       ($4, 'linkedin.publish'), ($4, 'linkedin.manage')`,
      [roleViewer, roleCommenter, rolePublisher, roleManager]
    );
    await db.query(
      `INSERT INTO account_members(account_id, user_id, membership_role, role_id, status) VALUES
       ($1, $3, 'admin', NULL, 'active'),
       ($1, $4, 'member', $8, 'active'),
       ($1, $5, 'member', $9, 'active'),
       ($1, $6, 'member', $10, 'active'),
       ($1, $7, 'member', $11, 'active'),
       ($2, $12, 'admin', NULL, 'active')`,
      [
        orgA,
        orgB,
        adminA,
        viewerA,
        commenterA,
        publisherA,
        managerA,
        roleViewer,
        roleCommenter,
        rolePublisher,
        roleManager,
        adminB,
      ]
    );

    await db.query(
      `INSERT INTO linkedin_config(id, account_id, status, organization_urn, organization_id, page_name) VALUES
       ($1, $3, 'connected', $5, '111', 'Org A Page'),
       ($2, $4, 'connected', $6, '222', 'Org B Page')`,
      [configA, configB, orgA, orgB, ORG_A_URN, ORG_B_URN]
    );
    await db.query(
      `INSERT INTO linkedin_posts(id, account_id, linkedin_config_id, post_urn, commentary) VALUES
       ($1, $3, $5, 'urn:li:share:a', 'Post A'),
       ($2, $4, $6, 'urn:li:share:b', 'Post B')`,
      [postA, postB, orgA, orgB, configA, configB]
    );
    await db.query(
      `INSERT INTO linkedin_comments(id, account_id, linkedin_config_id, post_id, comment_urn, text) VALUES
       ($1, $3, $5, $7, 'urn:li:comment:a', 'Comment A'),
       ($2, $4, $6, $8, 'urn:li:comment:b', 'Comment B')`,
      [commentA, commentB, orgA, orgB, configA, configB, postA, postB]
    );
    await db.query(
      `INSERT INTO linkedin_post_notes(id, account_id, post_id, author_user_id, body) VALUES
       ($1, $4, $6, $7, 'Note A'),
       ($2, $5, $8, $9, 'Note B'),
       ($3, $4, $6, $10, 'Viewer note')`,
      [noteA, noteB, noteA2, orgA, orgB, postA, commenterA, postB, adminB, viewerA]
    );
    await db.query(
      `INSERT INTO linkedin_metrics_daily(id, account_id, linkedin_config_id, metric_date, impressions) VALUES
       ($1, $3, $5, '2026-12-01', 100),
       ($2, $4, $6, '2026-12-01', 50)`,
      [metricA, metricB, orgA, orgB, configA, configB]
    );
    await db.query(
      `INSERT INTO linkedin_post_metrics(id, account_id, linkedin_config_id, post_id, impressions) VALUES
       ($1, $3, $5, $7, 40),
       ($2, $4, $6, $8, 20)`,
      [postMetricA, postMetricB, orgA, orgB, configA, configB, postA, postB]
    );
  }, 30000);

  afterAll(async () => {
    await db?.close();
  });

  it('registers the four LinkedIn permissions and extends the Viewer preset', async () => {
    const rows = (
      await db.query<{
        key: string;
        module: string;
        action: string;
        delegable: boolean;
        platform_only: boolean;
      }>(
        "SELECT key, module, action, delegable, platform_only FROM permissions WHERE module = 'linkedin' ORDER BY key"
      )
    ).rows;
    expect(rows).toEqual([
      {
        key: 'linkedin.comments',
        module: 'linkedin',
        action: 'comments',
        delegable: true,
        platform_only: false,
      },
      {
        key: 'linkedin.manage',
        module: 'linkedin',
        action: 'manage',
        delegable: true,
        platform_only: false,
      },
      {
        key: 'linkedin.publish',
        module: 'linkedin',
        action: 'publish',
        delegable: true,
        platform_only: false,
      },
      {
        key: 'linkedin.view',
        module: 'linkedin',
        action: 'view',
        delegable: true,
        platform_only: false,
      },
    ]);

    const viewer = (
      await db.query<{ permission_key: string }>(
        `SELECT permission_key FROM role_permissions
         WHERE role_id = '00000000-0000-4000-8000-000000000004'
           AND permission_key = 'linkedin.view'`
      )
    ).rows;
    expect(viewer).toHaveLength(1);
  });

  it('enforces one config per account, unique page claims and connected-page check', async () => {
    await db.exec('BEGIN');
    try {
      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_config(account_id, status, organization_urn)
             VALUES ($1, 'selecting', 'urn:li:organization:333')`,
            [orgA]
          ),
        '23505'
      );
      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_config(account_id, status, organization_urn)
             VALUES ($1, 'selecting', $2)`,
            [orgC, ORG_A_URN]
          ),
        '23505'
      );
      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_config(account_id, status)
             VALUES ($1, 'connected')`,
            [orgD]
          ),
        '23514'
      );
      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_comments(account_id, linkedin_config_id, post_id, comment_urn)
             VALUES ($1, $2, $3, 'urn:li:comment:a')`,
            [orgA, configA, postA]
          ),
        '23505'
      );
    } finally {
      await db.exec('ROLLBACK');
    }
  });

  it('lets viewers read their account only and rejects writes', async () => {
    await asUser(viewerA, async () => {
      const posts = await db.query<{ id: string }>(
        'SELECT id FROM linkedin_posts ORDER BY post_urn'
      );
      expect(posts.rows).toEqual([{ id: postA }]);

      const configs = await db.query<{ id: string }>(
        'SELECT id FROM linkedin_config ORDER BY organization_urn'
      );
      expect(configs.rows).toEqual([{ id: configA }]);

      const comments = await db.query<{ id: string }>(
        'SELECT id FROM linkedin_comments ORDER BY comment_urn'
      );
      expect(comments.rows).toEqual([{ id: commentA }]);

      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_posts(account_id, linkedin_config_id, post_urn)
             VALUES ($1, $2, 'urn:li:share:new')`,
            [orgA, configA]
          ),
        '42501'
      );
      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_comments(account_id, linkedin_config_id, post_id, comment_urn)
             VALUES ($1, $2, $3, 'urn:li:comment:new')`,
            [orgA, configA, postA]
          ),
        '42501'
      );
      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_config(account_id, status, organization_urn)
             VALUES ($1, 'selecting', 'urn:li:organization:999')`,
            [orgA]
          ),
        '42501'
      );

      const updatedPost = await db.query<{ id: string }>(
        "UPDATE linkedin_posts SET commentary = 'hacked' WHERE id = $1 RETURNING id",
        [postA]
      );
      expect(updatedPost.rows).toEqual([]);

      const updatedConfig = await db.query<{ id: string }>(
        "UPDATE linkedin_config SET page_name = 'hacked' WHERE id = $1 RETURNING id",
        [configA]
      );
      expect(updatedConfig.rows).toEqual([]);

      const deletedPost = await db.query<{ id: string }>(
        'DELETE FROM linkedin_posts WHERE id = $1 RETURNING id',
        [postA]
      );
      expect(deletedPost.rows).toEqual([]);
    });
  });

  it('lets publishers create and update posts but not comments or delete', async () => {
    await asUser(publisherA, async () => {
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO linkedin_posts(account_id, linkedin_config_id, post_urn, commentary)
         VALUES ($1, $2, 'urn:li:share:p1', 'Published') RETURNING id`,
        [orgA, configA]
      );
      expect(inserted.rows).toHaveLength(1);

      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_posts(account_id, linkedin_config_id, post_urn)
             VALUES ($1, $2, 'urn:li:share:pb')`,
            [orgB, configB]
          ),
        '42501'
      );

      const updated = await db.query<{ id: string }>(
        "UPDATE linkedin_posts SET commentary = 'Updated' WHERE id = $1 RETURNING id",
        [postA]
      );
      expect(updated.rows).toEqual([{ id: postA }]);

      const deleted = await db.query<{ id: string }>(
        'DELETE FROM linkedin_posts WHERE id = $1 RETURNING id',
        [postA]
      );
      expect(deleted.rows).toEqual([]);

      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_comments(account_id, linkedin_config_id, post_id, comment_urn)
             VALUES ($1, $2, $3, 'urn:li:comment:pub')`,
            [orgA, configA, postA]
          ),
        '42501'
      );
    });
  });

  it('lets commenters reply and update comments but not publish or delete', async () => {
    await asUser(commenterA, async () => {
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO linkedin_comments(account_id, linkedin_config_id, post_id, comment_urn, parent_comment_urn, actor_urn, text, is_own)
         VALUES ($1, $2, $3, 'urn:li:comment:reply', 'urn:li:comment:a', 'urn:li:organization:111', 'Reply', true)
         RETURNING id`,
        [orgA, configA, postA]
      );
      expect(inserted.rows).toHaveLength(1);

      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_comments(account_id, linkedin_config_id, post_id, comment_urn)
             VALUES ($1, $2, $3, 'urn:li:comment:other')`,
            [orgB, configB, postB]
          ),
        '42501'
      );

      const updated = await db.query<{ id: string }>(
        'UPDATE linkedin_comments SET read_at = now() WHERE id = $1 RETURNING id',
        [commentA]
      );
      expect(updated.rows).toEqual([{ id: commentA }]);

      const deleted = await db.query<{ id: string }>(
        'DELETE FROM linkedin_comments WHERE id = $1 RETURNING id',
        [commentA]
      );
      expect(deleted.rows).toEqual([]);

      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_posts(account_id, linkedin_config_id, post_urn)
             VALUES ($1, $2, 'urn:li:share:c')`,
            [orgA, configA]
          ),
        '42501'
      );
    });
  });

  it('lets managers update the connection and delete rows within their account only', async () => {
    await asUser(managerA, async () => {
      const updated = await db.query<{ id: string }>(
        'UPDATE linkedin_config SET last_synced_at = now() WHERE id = $1 RETURNING id',
        [configA]
      );
      expect(updated.rows).toEqual([{ id: configA }]);

      const crossAccount = await db.query<{ id: string }>(
        "UPDATE linkedin_config SET page_name = 'hacked' WHERE id = $1 RETURNING id",
        [configB]
      );
      expect(crossAccount.rows).toEqual([]);

      const deleted = await db.query<{ id: string }>(
        'DELETE FROM linkedin_comments WHERE id = $1 RETURNING id',
        [commentA]
      );
      expect(deleted.rows).toEqual([{ id: commentA }]);
    });
  });

  it('lets commenters assign posts and update read state within their account only', async () => {
    await asUser(commenterA, async () => {
      const assigned = await db.query<{ id: string }>(
        'UPDATE linkedin_posts SET assigned_to_user_id = $2, assigned_at = now() WHERE id = $1 RETURNING id',
        [postA, commenterA]
      );
      expect(assigned.rows).toEqual([{ id: postA }]);

      const crossAccount = await db.query<{ id: string }>(
        'UPDATE linkedin_posts SET unread_count = 0 WHERE id = $1 RETURNING id',
        [postB]
      );
      expect(crossAccount.rows).toEqual([]);
    });

    await asUser(viewerA, async () => {
      const viewerUpdate = await db.query<{ id: string }>(
        'UPDATE linkedin_posts SET unread_count = 0 WHERE id = $1 RETURNING id',
        [postA]
      );
      expect(viewerUpdate.rows).toEqual([]);
    });
  });

  it('enforces internal note permissions', async () => {
    await asUser(viewerA, async () => {
      const visible = await db.query<{ id: string }>(
        'SELECT id FROM linkedin_post_notes ORDER BY id'
      );
      expect(visible.rows.map((r) => r.id).sort()).toEqual(
        [noteA, noteA2].sort()
      );

      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_post_notes(account_id, post_id, author_user_id, body)
             VALUES ($1, $2, $3, 'Viewer note')`,
            [orgA, postA, viewerA]
          ),
        '42501'
      );

      const deleted = await db.query<{ id: string }>(
        'DELETE FROM linkedin_post_notes WHERE id = $1 RETURNING id',
        [noteA]
      );
      expect(deleted.rows).toEqual([]);
    });

    await asUser(commenterA, async () => {
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO linkedin_post_notes(account_id, post_id, author_user_id, body)
         VALUES ($1, $2, $3, 'Agent note') RETURNING id`,
        [orgA, postA, commenterA]
      );
      expect(inserted.rows).toHaveLength(1);

      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_post_notes(account_id, post_id, author_user_id, body)
             VALUES ($1, $2, $3, 'Spoofed note')`,
            [orgA, postA, viewerA]
          ),
        '42501'
      );

      const deletedOwn = await db.query<{ id: string }>(
        'DELETE FROM linkedin_post_notes WHERE id = $1 RETURNING id',
        [noteA]
      );
      expect(deletedOwn.rows).toEqual([{ id: noteA }]);

      const deletedOther = await db.query<{ id: string }>(
        'DELETE FROM linkedin_post_notes WHERE id = $1 RETURNING id',
        [noteA2]
      );
      expect(deletedOther.rows).toEqual([]);
    });

    await asUser(managerA, async () => {
      const deletedAny = await db.query<{ id: string }>(
        'DELETE FROM linkedin_post_notes WHERE id = $1 RETURNING id',
        [noteA2]
      );
      expect(deletedAny.rows).toEqual([{ id: noteA2 }]);

      const crossAccount = await db.query<{ id: string }>(
        'DELETE FROM linkedin_post_notes WHERE id = $1 RETURNING id',
        [noteB]
      );
      expect(crossAccount.rows).toEqual([]);
    });
  });

  it('keeps analytics snapshots read-only and account-scoped', async () => {
    await asUser(viewerA, async () => {
      const daily = await db.query<{ id: string }>(
        'SELECT id FROM linkedin_metrics_daily ORDER BY id'
      );
      expect(daily.rows).toEqual([{ id: metricA }]);

      const postMetrics = await db.query<{ id: string }>(
        'SELECT id FROM linkedin_post_metrics ORDER BY id'
      );
      expect(postMetrics.rows).toEqual([{ id: postMetricA }]);

      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_metrics_daily(account_id, linkedin_config_id, metric_date, impressions)
             VALUES ($1, $2, '2026-12-02', 10)`,
            [orgA, configA]
          ),
        '42501'
      );
      await fails(
        () =>
          db.query(
            `INSERT INTO linkedin_post_metrics(account_id, linkedin_config_id, post_id, impressions)
             VALUES ($1, $2, $3, 10)`,
            [orgA, configA, postA]
          ),
        '42501'
      );
    });
  });
});
