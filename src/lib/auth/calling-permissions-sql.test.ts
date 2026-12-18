import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Migration 093 backfill behavior on a mature database: members who could
 * already place calls (because calling used to ride on inbox.send) must
 * keep that access, while everyone else stays untouched until an admin
 * grants calling in the permission matrix.
 *
 * Unlike rbac-schema-sql.test.ts — which applies the chain to an empty
 * database — this suite seeds memberships BEFORE applying 093 so the
 * backfill actually has rows to act on.
 */
const id = (n: number) =>
  `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const org = id(1);
const adminUser = id(11);
const senderMember = id(12);
const viewerMember = id(13);
const deactivatedSender = id(14);
const roleWithSend = id(21);
const roleViewOnly = id(22);

describe('093 calling permissions backfill', () => {
  let db: PGlite;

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
      -- Minimal instagram stubs: migration 084 only creates RLS policies on
      -- them, so the column shape beyond account_id is irrelevant here.
      CREATE TABLE instagram_config (id uuid PRIMARY KEY, account_id uuid);
      CREATE TABLE instagram_contacts (id uuid PRIMARY KEY, account_id uuid);
      CREATE TABLE instagram_conversations (id uuid PRIMARY KEY, account_id uuid);
      CREATE TABLE instagram_messages (id uuid PRIMARY KEY, account_id uuid);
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
      // 084 reflects mature production databases, where instagram rows exist
      // before 093 runs and the Viewer preset extension picks up both keys.
      '084_instagram_permissions.sql',
    ]) {
      await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
    }

    await db.query('INSERT INTO auth.users SELECT unnest($1::uuid[])', [
      [adminUser, senderMember, viewerMember, deactivatedSender],
    ]);
    await db.query(
      'INSERT INTO accounts(id, name, owner_user_id) VALUES ($1, $2, $3)',
      [org, 'Org', adminUser]
    );
    await db.query(
      'INSERT INTO organization_roles(id, account_id, name) VALUES ($1, $2, $3), ($4, $2, $5)',
      [roleWithSend, org, 'Agents', roleViewOnly, 'Readers']
    );
    await db.query(
      "INSERT INTO role_permissions VALUES ($1, 'inbox.send'), ($1, 'inbox.view'), ($2, 'inbox.view')",
      [roleWithSend, roleViewOnly]
    );

    // Memberships as they existed before calling permissions: one member who
    // could send (and therefore call), one read-only member, one deactivated
    // sender, and an admin.
    await db.query(
      `INSERT INTO account_members(account_id, user_id, membership_role, role_id, status) VALUES
       ($1, $2, 'admin', NULL, 'active'),
       ($1, $3, 'member', $5, 'active'),
       ($1, $4, 'member', $6, 'active'),
       ($1, $7, 'member', $5, 'deactivated')`,
      [org, adminUser, senderMember, viewerMember, roleWithSend, roleViewOnly, deactivatedSender]
    );

    const before = (
      await db.query<{ effective_permissions: string[] }>(
        'SELECT effective_permissions FROM account_members WHERE user_id = $1',
        [senderMember]
      )
    ).rows[0].effective_permissions;
    expect(before).toContain('inbox.send');
    expect(before).not.toContain('calls.make');

    await db.exec(
      await readFile('supabase/migrations/093_calling_permissions.sql', 'utf8')
    );
  }, 30000);

  afterAll(async () => {
    await db?.close();
  });

  async function effectivePermissions(user: string): Promise<string[]> {
    return (
      await db.query<{ effective_permissions: string[] }>(
        'SELECT effective_permissions FROM account_members WHERE user_id = $1',
        [user]
      )
    ).rows[0].effective_permissions;
  }

  it('backfills all three calling grants for active members who had inbox.send', async () => {
    const permissions = await effectivePermissions(senderMember);
    expect(permissions).toEqual(
      expect.arrayContaining(['calls.view', 'calls.make', 'calls.receive'])
    );
  });

  it('does not backfill members who lacked inbox.send', async () => {
    const permissions = await effectivePermissions(viewerMember);
    expect(permissions).not.toContain('calls.view');
    expect(permissions).not.toContain('calls.make');
    expect(permissions).not.toContain('calls.receive');
  });

  it('does not backfill deactivated members, even if they are later reactivated', async () => {
    // Deactivated members hold an empty cache by design, so the meaningful
    // assertion is the absence of backfilled override rows: without them a
    // future reactivation can never resurrect calling access.
    const overrides = (
      await db.query<{ n: number }>(
        'SELECT count(*)::int n FROM member_permission_overrides WHERE user_id = $1',
        [deactivatedSender]
      )
    ).rows[0].n;
    expect(overrides).toBe(0);
  });

  it('gives admins calling access automatically through the registry refresh', async () => {
    const permissions = await effectivePermissions(adminUser);
    expect(permissions).toEqual(
      expect.arrayContaining(['calls.view', 'calls.make', 'calls.receive'])
    );
  });

  it('registers exactly the three calling permission rows', async () => {
    const rows = (
      await db.query(
        "SELECT key, module, action, delegable, platform_only FROM permissions WHERE module = 'calls' ORDER BY key"
      )
    ).rows;
    expect(rows).toEqual([
      { key: 'calls.make', module: 'calls', action: 'make', delegable: true, platform_only: false },
      { key: 'calls.receive', module: 'calls', action: 'receive', delegable: true, platform_only: false },
      { key: 'calls.view', module: 'calls', action: 'view', delegable: true, platform_only: false },
    ]);
  });

  it('extends the Viewer preset with calls.view and instagram.view', async () => {
    const rows = (
      await db.query<{ permission_key: string }>(
        `SELECT permission_key FROM role_permissions
         WHERE role_id = '00000000-0000-4000-8000-000000000004'
           AND permission_key IN ('calls.view', 'instagram.view')`
      )
    ).rows;
    expect(rows.map((row) => row.permission_key).sort()).toEqual([
      'calls.view',
      'instagram.view',
    ]);
  });

  it('keeps the preset immutability guard active after the migration', async () => {
    let error: unknown;
    try {
      await db.query(
        "INSERT INTO role_permissions VALUES ('00000000-0000-4000-8000-000000000004', 'calls.make')"
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: '42501' });
  });
});
