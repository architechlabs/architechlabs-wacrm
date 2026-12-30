import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { PERMISSIONS, PRESET_ROLES } from './permission-registry';

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const orgA = id(1),
  orgB = id(2);
const adminA = id(11),
  memberA = id(12),
  adminB = id(13),
  owner = id(14),
  pending = id(15);
const roleA = id(21),
  roleB = id(22),
  lineA = id(31),
  lineB = id(32),
  invite = id(41);
const migrations = [
  '060_rbac_platform_owner.sql',
  '061_rbac_org_status_audit.sql',
  '062_rbac_registry_roles.sql',
  '063_rbac_membership_grants.sql',
  // Later registry-seeding migrations. 084 needs only the instagram stub
  // tables created below; 093 needs only the 060-063 RBAC schema; 095
  // registers calls.recordings (voice_calls + storage.buckets stubs).
  // Keeping them in this chain lets the exact-parity test cover every module.
  '084_instagram_permissions.sql',
  '093_calling_permissions.sql',
  '095_call_recordings.sql',
  '099_call_recording_delete.sql',
  '102_linkedin_permissions.sql',
  '107_multi_platform_owner.sql',
];

describe('additive RBAC schema (060-063)', () => {
  let db: PGlite;
  let legacyBefore: unknown;
  let legacyAfter: unknown;
  let initialMemberships: number;

  async function legacySnapshot() {
    return (
      await db.query(`
      SELECT pg_get_functiondef('public.is_account_member(uuid)'::regprocedure) AS helper,
        (SELECT jsonb_agg(to_jsonb(p) ORDER BY tablename, policyname)
         FROM pg_policies p WHERE tablename IN ('accounts', 'profiles')) AS policies,
        (SELECT jsonb_agg(to_jsonb(p) ORDER BY user_id) FROM profiles p) AS profiles,
        (SELECT jsonb_agg(to_jsonb(a) - 'status' ORDER BY id) FROM accounts a) AS accounts,
        (SELECT jsonb_agg(to_jsonb(i) - 'role_id' - 'membership_role' ORDER BY id)
         FROM account_invitations i) AS invitations
    `)
    ).rows;
  }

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
    await db.exec('SET LOCAL ROLE authenticated');
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [
      user,
    ]);
    try {
      return await run();
    } finally {
      await db.exec('RESET ROLE');
    }
  }

  async function helpers(
    user: string,
    account = orgA,
    line: string | null = lineA
  ) {
    return asUser(
      user,
      async () =>
        (
          await db.query<{
            active: boolean;
            view: boolean;
            send: boolean;
            platform: boolean;
            unknown: boolean;
            line: boolean;
          }>(
            `SELECT is_active_member($1) AS active,
      has_permission($1, 'inbox.view') AS view, has_permission($1, 'inbox.send') AS send,
      has_permission($1, 'platform.organizations') AS platform,
      has_permission($1, 'not.registered') AS unknown,
      can_access_line($1, $2) AS line`,
            [account, line]
          )
        ).rows[0]
    );
  }

  beforeAll(async () => {
    db = new PGlite();
    // Only existing dependency boundaries are stubbed. All RBAC behavior below
    // comes from the real migrations, including RLS and function privileges.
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
      -- Minimal instagram stubs: migration 084 only creates RLS policies on
      -- them, so the column shape beyond account_id is irrelevant here.
      CREATE TABLE instagram_config (id uuid PRIMARY KEY, account_id uuid);
      CREATE TABLE instagram_contacts (id uuid PRIMARY KEY, account_id uuid);
      CREATE TABLE instagram_conversations (id uuid PRIMARY KEY, account_id uuid);
      CREATE TABLE instagram_messages (id uuid PRIMARY KEY, account_id uuid);
      -- Migration 095 only alters voice_calls and upserts a storage bucket.
      CREATE TABLE voice_calls (id uuid PRIMARY KEY);
      CREATE SCHEMA rbac_private;
      CREATE FUNCTION rbac_private.platform_active_org() RETURNS uuid
        LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE SCHEMA storage;
      CREATE TABLE storage.buckets (
        id text PRIMARY KEY, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]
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
      -- Mirror Supabase's permissive defaults to prove each migration revokes
      -- direct writes, not merely that vanilla Postgres defaults happen to deny.
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
    `);
    await db.query('INSERT INTO auth.users SELECT unnest($1::uuid[])', [
      [adminA, memberA, adminB, owner, pending],
    ]);
    await db.query(
      'INSERT INTO accounts(id, name, owner_user_id) VALUES ($1, $2, $3), ($4, $5, $6)',
      [orgA, 'A', adminA, orgB, 'B', adminB]
    );
    await db.query(
      "INSERT INTO profiles(user_id, account_id, account_role) VALUES ($1, $2, 'owner')",
      [adminA, orgA]
    );
    await db.query(
      "INSERT INTO account_invitations(id, account_id, token_hash, role, expires_at) VALUES ($1, $2, 'legacy-hash', 'agent', now() + interval '1 day')",
      [invite, orgA]
    );
    await db.query(
      'INSERT INTO whatsapp_config VALUES ($1, $2, $3), ($4, $5, $6)',
      [lineA, orgA, 'line-a', lineB, orgB, 'line-b']
    );
    legacyBefore = await legacySnapshot();
    // Replaying twice exercises IF NOT EXISTS, seed stability and trigger setup.
    for (let replay = 0; replay < 2; replay++) {
      for (const file of migrations) {
        await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
      }
    }
    legacyAfter = await legacySnapshot();
    initialMemberships = (
      await db.query<{ n: number }>(
        'SELECT count(*)::int n FROM account_members'
      )
    ).rows[0].n;
  }, 30000);

  beforeEach(async () => {
    await db.exec('BEGIN');
    await db.query(
      'INSERT INTO organization_roles(id, account_id, name) VALUES ($1, $2, $3), ($4, $5, $6)',
      [roleA, orgA, 'Scoped A', roleB, orgB, 'Scoped B']
    );
    await db.query(
      "INSERT INTO role_permissions VALUES ($1, 'contacts.view'), ($1, 'inbox.view')",
      [roleA]
    );
    await db.query(
      `INSERT INTO account_members(account_id, user_id, membership_role, role_id) VALUES
      ($1, $2, 'admin', NULL), ($3, $4, 'admin', NULL), ($1, $5, 'member', $6)`,
      [orgA, adminA, orgB, adminB, memberA, roleA]
    );
    await db.query('INSERT INTO platform_owner(user_id) VALUES ($1)', [owner]);
  });
  afterEach(async () => {
    await db.exec('ROLLBACK');
  });
  afterAll(async () => {
    await db?.close();
  });

  it('leaves legacy data, helper and policies unchanged and performs no membership backfill', () => {
    expect(legacyAfter).toEqual(legacyBefore);
    expect(initialMemberships).toBe(0);
  });

  it('seeds the exact typed registry and preset permission sets', async () => {
    const registry = (await db.query('SELECT * FROM permissions ORDER BY key'))
      .rows;
    expect(registry).toEqual(
      [...PERMISSIONS].sort((a, b) => a.key.localeCompare(b.key))
    );
    for (const preset of PRESET_ROLES) {
      const role = (
        await db.query(
          'SELECT name, description, account_id FROM organization_roles WHERE id = $1',
          [preset.id]
        )
      ).rows[0];
      expect(role).toEqual({
        name: preset.name,
        description: preset.description,
        account_id: null,
      });
      const rows = (
        await db.query<{ permission_key: string }>(
          'SELECT permission_key FROM role_permissions WHERE role_id = $1 ORDER BY permission_key',
          [preset.id]
        )
      ).rows;
      expect(rows.map((r) => r.permission_key)).toEqual(
        [...preset.permissions].sort()
      );
    }
  });

  it('allows multiple platform owners and dual owner/membership identities', async () => {
    const isOwner = async (user: string) =>
      asUser(
        user,
        async () =>
          (await db.query<{ ok: boolean }>('SELECT is_platform_owner() ok'))
            .rows[0].ok
      );
    // Migration 107: a second owner can be added alongside the first.
    await db.query('INSERT INTO platform_owner(user_id) VALUES ($1)', [
      pending,
    ]);
    expect(await isOwner(owner)).toBe(true);
    expect(await isOwner(pending)).toBe(true);
    // Re-assigning an existing owner is a no-op (idempotent).
    await db.query('SELECT public.assign_platform_owner($1)', [pending]);
    expect(
      (
        await db.query<{ n: number }>(
          'SELECT count(*)::int n FROM platform_owner'
        )
      ).rows[0].n
    ).toBe(2);
    // Dual role is allowed: the same account may be Platform Owner and hold
    // an organization membership, in either assignment order.
    await db.query(
      "INSERT INTO account_members(account_id, user_id, membership_role) VALUES ($1, $2, 'admin')",
      [orgA, owner]
    );
    // Removing one owner leaves the other; the last owner is protected.
    await db.query('SELECT public.remove_platform_owner($1)', [pending]);
    expect(await isOwner(pending)).toBe(false);
    expect(await isOwner(owner)).toBe(true);
    await fails(
      () => db.query('SELECT public.remove_platform_owner($1)', [owner]),
      '22023'
    );
    // Transfer replaces the whole owner set with the target (sole owner).
    await asUser(owner, async () => {
      await db.query('SELECT public.transfer_platform_owner($1)', [memberA]);
    });
    expect(await isOwner(memberA)).toBe(true);
    expect(await isOwner(owner)).toBe(false);
  });

  it('enforces registry descriptions, role shapes, same-organization roles and one membership per user', async () => {
    await fails(
      () =>
        db.exec(
          "UPDATE permissions SET description = '   ' WHERE key = 'contacts.view'"
        ),
      '23514'
    );
    await fails(
      () =>
        db.query(
          "INSERT INTO account_members(account_id, user_id, membership_role) VALUES ($1, $2, 'member')",
          [orgA, pending]
        ),
      '23514'
    );
    await fails(
      () =>
        db.query('UPDATE account_members SET role_id = $1 WHERE user_id = $2', [
          roleA,
          adminA,
        ]),
      '23514'
    );
    await fails(
      () =>
        db.query('UPDATE account_members SET role_id = $1 WHERE user_id = $2', [
          roleB,
          memberA,
        ]),
      '23514'
    );
    await fails(
      () =>
        db.query(
          "INSERT INTO account_members(account_id, user_id, membership_role) VALUES ($1, $2, 'admin')",
          [orgB, memberA]
        ),
      '23505'
    );
    await db.query(
      'UPDATE account_members SET role_id = $1 WHERE user_id = $2',
      [PRESET_ROLES[3].id, memberA]
    );
    expect((await helpers(memberA)).view).toBe(true);
  });

  it('prevents duplicate preset names and all preset mutations', async () => {
    await fails(
      () => db.exec("INSERT INTO organization_roles(name) VALUES ('vIeWeR')"),
      '23505'
    );
    await fails(
      () =>
        db.query(
          "UPDATE organization_roles SET name = 'changed' WHERE id = $1",
          [PRESET_ROLES[0].id]
        ),
      '42501'
    );
    await fails(
      () =>
        db.query('DELETE FROM organization_roles WHERE id = $1', [
          PRESET_ROLES[0].id,
        ]),
      '42501'
    );
    await fails(
      () =>
        db.query(
          "INSERT INTO role_permissions VALUES ($1, 'contacts.delete')",
          [PRESET_ROLES[0].id]
        ),
      '42501'
    );
    await fails(
      () =>
        db.query('DELETE FROM role_permissions WHERE role_id = $1', [
          PRESET_ROLES[0].id,
        ]),
      '42501'
    );
    await fails(
      () => db.query('DELETE FROM organization_roles WHERE id = $1', [roleA]),
      '23001'
    );
    await fails(
      () =>
        db.query(
          'UPDATE organization_roles SET account_id = $1 WHERE id = $2',
          [orgB, roleA]
        ),
      '23514'
    );
  });

  it('recomputes caches for role changes, overrides and attempted cache forgery', async () => {
    expect((await helpers(memberA)).send).toBe(false);
    await db.query("INSERT INTO role_permissions VALUES ($1, 'inbox.send')", [
      roleA,
    ]);
    expect((await helpers(memberA)).send).toBe(true);
    await db.query(
      "INSERT INTO member_permission_overrides VALUES ($1, $2, 'inbox.send', 'deny')",
      [orgA, memberA]
    );
    expect((await helpers(memberA)).send).toBe(false);
    await db.query(
      "UPDATE member_permission_overrides SET effect = 'grant' WHERE user_id = $1",
      [memberA]
    );
    await db.query(
      "DELETE FROM role_permissions WHERE role_id = $1 AND permission_key = 'inbox.send'",
      [roleA]
    );
    expect((await helpers(memberA)).send).toBe(true);
    await db.query(
      'DELETE FROM member_permission_overrides WHERE user_id = $1',
      [memberA]
    );
    await db.query(
      "UPDATE account_members SET effective_permissions = ARRAY['inbox.send', 'platform.audit'] WHERE user_id = $1",
      [memberA]
    );
    expect((await helpers(memberA)).send).toBe(false);
    expect((await helpers(memberA)).platform).toBe(false);
  });

  it('refreshes Admin caches when registry changes and blocks platform permission assignments', async () => {
    await db.exec(
      "INSERT INTO permissions VALUES ('new.read', 'new', 'read', 'New read', 'A new capability.', true, false, false)"
    );
    let cache = (
      await db.query<{ effective_permissions: string[] }>(
        'SELECT effective_permissions FROM account_members WHERE user_id = $1',
        [adminA]
      )
    ).rows[0].effective_permissions;
    expect(cache).toContain('new.read');
    await db.exec(
      "UPDATE permissions SET platform_only = true, delegable = false WHERE key = 'new.read'"
    );
    cache = (
      await db.query<{ effective_permissions: string[] }>(
        'SELECT effective_permissions FROM account_members WHERE user_id = $1',
        [adminA]
      )
    ).rows[0].effective_permissions;
    expect(cache).not.toContain('new.read');
    await fails(
      () =>
        db.query("INSERT INTO role_permissions VALUES ($1, 'platform.audit')", [
          roleA,
        ]),
      '23514'
    );
    await fails(
      () =>
        db.query(
          "INSERT INTO member_permission_overrides VALUES ($1, $2, 'platform.audit', 'grant')",
          [orgA, memberA]
        ),
      '23514'
    );
    await fails(
      () =>
        db.exec(
          "UPDATE permissions SET platform_only = true, delegable = false WHERE key = 'contacts.view'"
        ),
      '23514'
    );
  });

  it('separates line grants from action permissions and rejects foreign lines even for Admins', async () => {
    expect(await helpers(adminA)).toMatchObject({
      active: true,
      view: true,
      send: true,
      platform: false,
      unknown: false,
      line: true,
    });
    expect((await helpers(adminA, orgA, null)).line).toBe(true);
    expect((await helpers(adminA, orgA, lineB)).line).toBe(false);
    expect((await helpers(adminA, orgA, id(999))).line).toBe(false);
    expect((await helpers(memberA)).line).toBe(false);
    await db.query('INSERT INTO member_line_grants VALUES ($1, $2, $3)', [
      orgA,
      memberA,
      lineA,
    ]);
    expect(await helpers(memberA)).toMatchObject({
      line: true,
      view: true,
      send: false,
    });
    expect((await helpers(memberA, orgA, null)).line).toBe(false);
    expect((await helpers(memberA, orgB, lineB)).active).toBe(false);
    await fails(
      () =>
        db.query('INSERT INTO member_line_grants VALUES ($1, $2, $3)', [
          orgA,
          memberA,
          lineB,
        ]),
      '23503'
    );
    await fails(
      () =>
        db.query('INSERT INTO member_line_grants VALUES ($1, $2, $3)', [
          orgB,
          memberA,
          lineB,
        ]),
      '23503'
    );
  });

  it('retains legacy invitations while deriving the future discriminator and tenant-safe grants', async () => {
    expect(
      (
        await db.query(
          'SELECT membership_role, role_id FROM account_invitations WHERE id = $1',
          [invite]
        )
      ).rows[0]
    ).toEqual({ membership_role: null, role_id: null });
    await db.query(
      'UPDATE account_invitations SET role_id = $1 WHERE id = $2',
      [roleA, invite]
    );
    expect(
      (
        await db.query(
          'SELECT membership_role FROM account_invitations WHERE id = $1',
          [invite]
        )
      ).rows[0]
    ).toEqual({ membership_role: 'member' });
    await fails(
      () =>
        db.query('UPDATE account_invitations SET role_id = $1 WHERE id = $2', [
          roleB,
          invite,
        ]),
      '23514'
    );
    await fails(
      () =>
        db.query(
          "UPDATE account_invitations SET role = 'admin' WHERE id = $1",
          [invite]
        ),
      '23514'
    );
    await db.query('INSERT INTO invitation_line_grants VALUES ($1, $2, $3)', [
      orgA,
      invite,
      lineA,
    ]);
    await fails(
      () =>
        db.query('INSERT INTO invitation_line_grants VALUES ($1, $2, $3)', [
          orgA,
          invite,
          lineB,
        ]),
      '23503'
    );
    await fails(
      () =>
        db.query('INSERT INTO invitation_line_grants VALUES ($1, $2, $3)', [
          orgB,
          invite,
          lineB,
        ]),
      '23503'
    );
    await db.query(
      "UPDATE account_invitations SET role_id = NULL, role = 'admin' WHERE id = $1",
      [invite]
    );
    expect(
      (
        await db.query(
          'SELECT membership_role FROM account_invitations WHERE id = $1',
          [invite]
        )
      ).rows[0]
    ).toEqual({ membership_role: 'admin' });
  });

  it('blocks last-Admin loss but permits an atomic Admin handover', async () => {
    await fails(async () => {
      await db.query(
        "UPDATE account_members SET status = 'deactivated' WHERE user_id = $1",
        [adminA]
      );
      await db.exec('SET CONSTRAINTS rbac_membership_last_admin IMMEDIATE');
    }, '23514');
    await fails(async () => {
      await db.query('DELETE FROM account_members WHERE user_id = $1', [
        adminA,
      ]);
      await db.exec('SET CONSTRAINTS rbac_membership_last_admin IMMEDIATE');
    }, '23514');
    await db.query(
      "UPDATE account_members SET membership_role = 'member', role_id = $1 WHERE user_id = $2",
      [roleA, adminA]
    );
    await db.query(
      "UPDATE account_members SET membership_role = 'admin', role_id = NULL WHERE user_id = $1",
      [memberA]
    );
    await db.exec('SET CONSTRAINTS rbac_membership_last_admin IMMEDIATE');
    expect((await helpers(memberA)).send).toBe(true);
  });

  it('revokes all new member access immediately on deactivation or suspension, not legacy behavior', async () => {
    await db.query('INSERT INTO member_line_grants VALUES ($1, $2, $3)', [
      orgA,
      memberA,
      lineA,
    ]);
    await db.query(
      "UPDATE account_members SET status = 'deactivated' WHERE user_id = $1",
      [memberA]
    );
    expect(await helpers(memberA)).toMatchObject({
      active: false,
      view: false,
      send: false,
      line: false,
    });
    await db.query(
      "UPDATE account_members SET status = 'active' WHERE user_id = $1",
      [memberA]
    );
    expect((await helpers(memberA)).view).toBe(true);
    await db.query("UPDATE accounts SET status = 'suspended' WHERE id = $1", [
      orgA,
    ]);
    expect(await helpers(adminA)).toMatchObject({
      active: false,
      view: false,
      line: false,
    });
    expect(
      await asUser(
        adminA,
        async () =>
          (
            await db.query<{ ok: boolean }>('SELECT is_account_member($1) ok', [
              orgA,
            ])
          ).rows[0].ok
      )
    ).toBe(true);
    expect(
      await asUser(
        owner,
        async () =>
          (await db.query<{ ok: boolean }>('SELECT is_platform_owner() ok'))
            .rows[0].ok
      )
    ).toBe(true);
  });

  it('does not let existing account-update policies expose the new platform-only status field', async () => {
    await asUser(adminA, async () => {
      await db.query("UPDATE accounts SET name = 'Renamed' WHERE id = $1", [
        orgA,
      ]);
      await fails(
        () =>
          db.query("UPDATE accounts SET status = 'suspended' WHERE id = $1", [
            orgA,
          ]),
        '42501'
      );
    });
    expect(
      (
        await db.query('SELECT name, status FROM accounts WHERE id = $1', [
          orgA,
        ])
      ).rows[0]
    ).toEqual({ name: 'Renamed', status: 'active' });
  });

  it('scopes new RLS reads to self or authorized members and denies owner direct tenant reads', async () => {
    for (const user of [owner, pending]) {
      await asUser(user, async () => {
        expect((await db.query('SELECT * FROM account_members')).rows).toEqual(
          []
        );
        expect((await db.query('SELECT * FROM accounts')).rows).toEqual([]);
      });
    }
    await asUser(memberA, async () => {
      expect(
        (await db.query('SELECT user_id FROM account_members ORDER BY user_id'))
          .rows
      ).toEqual([{ user_id: memberA }]);
      expect(
        (
          await db.query(
            'SELECT * FROM organization_roles WHERE account_id = $1',
            [orgB]
          )
        ).rows
      ).toEqual([]);
      expect(
        (await db.query('SELECT * FROM permissions WHERE platform_only')).rows
      ).toEqual([]);
    });
    await asUser(adminA, async () => {
      expect(
        (await db.query('SELECT user_id FROM account_members ORDER BY user_id'))
          .rows
      ).toEqual([{ user_id: adminA }, { user_id: memberA }]);
    });
  });

  it('denies client writes and direct execution of internal helpers despite permissive default grants', async () => {
    await asUser(memberA, async () => {
      await fails(
        () =>
          db.exec(
            "UPDATE account_members SET effective_permissions = ARRAY['inbox.send']"
          ),
        '42501'
      );
      for (const table of [
        'account_members',
        'member_permission_overrides',
        'member_line_grants',
        'invitation_line_grants',
        'organization_roles',
        'role_permissions',
        'permissions',
        'platform_owner',
        'audit_log',
      ]) {
        const privileges = (
          await db.query<{ allowed: boolean }>(
            "SELECT has_table_privilege(current_user, $1, 'INSERT,UPDATE,DELETE,TRUNCATE') allowed",
            [table]
          )
        ).rows[0];
        expect(privileges.allowed, table).toBe(false);
      }
      expect(
        (
          await db.query<{ allowed: boolean }>(
            "SELECT has_function_privilege(current_user, 'public.rbac_prepare_membership()', 'EXECUTE') allowed"
          )
        ).rows[0].allowed
      ).toBe(false);
    });
    await db.exec('SET LOCAL ROLE anon');
    await fails(() => db.exec('SELECT public.is_platform_owner()'), '42501');
    await fails(
      () =>
        db.query('SELECT public.has_permission($1, $2)', [orgA, 'inbox.view']),
      '42501'
    );
    await db.exec('RESET ROLE');
  });

  it('preserves immutable audit evidence when an unlinked auth user is deleted', async () => {
    await db.query(
      "INSERT INTO audit_log(account_id, actor_id, actor_kind, action, row_count) VALUES ($1, $2, 'platform_owner', 'contacts.read', 3)",
      [orgA, pending]
    );
    await fails(
      () => db.exec("UPDATE audit_log SET action = 'forged'"),
      '42501'
    );
    await fails(() => db.exec('DELETE FROM audit_log'), '42501');
    await fails(() => db.exec('TRUNCATE audit_log'), '42501');
    await db.query('DELETE FROM auth.users WHERE id = $1', [pending]);
    expect(
      (await db.query('SELECT actor_id, row_count FROM audit_log')).rows
    ).toEqual([{ actor_id: pending, row_count: 3 }]);
    await fails(
      () =>
        db.exec(
          "INSERT INTO audit_log(actor_kind, action, row_count) VALUES ('system', 'read', -1)"
        ),
      '23514'
    );
  });

  it('cascades disposable grants on member removal but retains invitation and audit history', async () => {
    await db.query('INSERT INTO member_line_grants VALUES ($1, $2, $3)', [
      orgA,
      memberA,
      lineA,
    ]);
    await db.query(
      "INSERT INTO member_permission_overrides VALUES ($1, $2, 'inbox.send', 'grant')",
      [orgA, memberA]
    );
    await db.query('DELETE FROM account_members WHERE user_id = $1', [memberA]);
    expect((await db.query('SELECT * FROM member_line_grants')).rows).toEqual(
      []
    );
    expect(
      (await db.query('SELECT * FROM member_permission_overrides')).rows
    ).toEqual([]);
    expect((await db.query('SELECT id FROM account_invitations')).rows).toEqual(
      [{ id: invite }]
    );
  });
});
