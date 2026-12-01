import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
} from 'vitest';

const id = (n: number) =>
  `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const a = id(1),
  b = id(2),
  admin = id(11),
  member = id(12),
  owner = id(13),
  invitee = id(14),
  otherAdmin = id(15);
const targetMember = id(16);
const line = id(21),
  foreignLine = id(22),
  role = id(31),
  conversation = id(41),
  message = id(51);
const scoped = [
  'tags',
  'custom_fields',
  'pipelines',
  'message_templates',
  'ai_configs',
  'ai_knowledge_documents',
  'ai_knowledge_chunks',
  'ai_usage_log',
  'contacts',
  'contact_notes',
  'deals',
  'broadcasts',
  'automations',
  'automation_logs',
  'automation_pending_executions',
  'flows',
  'flow_runs',
  'quick_replies',
  'member_presence',
  'notifications',
  'webhook_endpoints',
  'api_keys',
];

describe('RBAC cutover SQL', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz DEFAULT now(), raw_user_meta_data jsonb DEFAULT '{}');
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
      CREATE TYPE account_role_enum AS ENUM ('owner','admin','agent','viewer');
      CREATE TABLE accounts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, owner_user_id uuid REFERENCES auth.users(id), default_currency text DEFAULT 'USD', created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE profiles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid UNIQUE REFERENCES auth.users(id), full_name text NOT NULL, email text NOT NULL, account_id uuid NOT NULL REFERENCES accounts(id), account_role account_role_enum NOT NULL, role text, avatar_url text, beta_features text[] DEFAULT '{}', created_at timestamptz DEFAULT now());
      CREATE TABLE whatsapp_config(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES accounts(id), phone_number_id text, access_token text, display_phone_number text);
      CREATE TABLE account_invitations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES accounts(id), token_hash text UNIQUE NOT NULL, role account_role_enum NOT NULL, created_by_user_id uuid, expires_at timestamptz NOT NULL, created_at timestamptz DEFAULT now(), accepted_at timestamptz, accepted_by_user_id uuid);
      CREATE FUNCTION set_member_role(uuid, account_role_enum) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION remove_account_member(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION transfer_account_ownership(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE TABLE pipeline_stages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), pipeline_id uuid);
      CREATE TABLE contact_tags(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contact_id uuid, tag_id uuid);
      CREATE TABLE contact_custom_values(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contact_id uuid, custom_field_id uuid);
      CREATE TABLE broadcast_recipients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), broadcast_id uuid);
      CREATE TABLE automation_steps(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), automation_id uuid);
      CREATE TABLE flow_nodes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), flow_id uuid);
      CREATE TABLE flow_run_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), flow_run_id uuid);
      CREATE TABLE conversations(id uuid PRIMARY KEY, account_id uuid, user_id uuid, contact_id uuid, whatsapp_config_id uuid,
        assigned_agent_id uuid, status text DEFAULT 'open', last_message_text text, last_message_at timestamptz,
        unread_count int DEFAULT 0, updated_at timestamptz DEFAULT now());
      CREATE TABLE messages(id uuid PRIMARY KEY, conversation_id uuid, content_text text);
      CREATE TABLE message_reactions(id uuid PRIMARY KEY, message_id uuid, actor_id uuid);
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
    `);
    for (const table of scoped) {
      await db.exec(
        `CREATE TABLE ${table}(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid, user_id uuid, conversation_id uuid)`
      );
    }
    for (const file of (await readdir('supabase/migrations'))
      .filter((f) => /^0(6[0-9]|7[0-4])_.*\.sql$/.test(f))
      .sort()) {
      try {
        await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
      } catch (err) {
        throw new Error(
          `Migration ${file}: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
    }
    await db.exec(
      `CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user()`
    );
  }, 30000);
  beforeEach(async () => {
    await db.exec('BEGIN');
    for (const [user, email] of [
      [admin, 'admin@a.test'],
      [member, 'member@a.test'],
      [owner, 'owner@platform.test'],
      [invitee, 'invited@a.test'],
      [otherAdmin, 'admin@b.test'],
      [targetMember, 'target@a.test'],
    ]) {
      await db.query('INSERT INTO auth.users(id,email) VALUES ($1,$2)', [
        user,
        email,
      ]);
    }
    await db.query(
      "INSERT INTO accounts(id,name,owner_user_id) VALUES ($1,'A',$2),($3,'B',$4)",
      [a, admin, b, otherAdmin]
    );
    await db.query(
      "INSERT INTO organization_roles(id,account_id,name) VALUES ($1,$2,'Scoped member')",
      [role, a]
    );
    await db.query(
      "INSERT INTO role_permissions VALUES ($1,'inbox.view'),($1,'contacts.view')",
      [role]
    );
    await db.query(
      "INSERT INTO account_members(account_id,user_id,membership_role,role_id) VALUES ($1,$2,'admin',NULL),($3,$4,'admin',NULL),($1,$5,'member',$6),($1,$7,'member',$6)",
      [a, admin, b, otherAdmin, member, role, targetMember]
    );
    await db.query(
      "INSERT INTO whatsapp_config(id,account_id,phone_number_id,access_token) VALUES ($1,$2,'a','secret-a'),($3,$4,'b','secret-b')",
      [line, a, foreignLine, b]
    );
    await db.query('INSERT INTO platform_owner(user_id) VALUES ($1)', [owner]);
    await db.query(
      'INSERT INTO conversations(id,account_id,user_id,contact_id,whatsapp_config_id) VALUES ($1,$2,$3,$4,$5)',
      [conversation, a, admin, id(60), line]
    );
    await db.query("INSERT INTO messages VALUES ($1,$2,'hello')", [
      message,
      conversation,
    ]);
    await db.exec(
      'SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED'
    );
  });
  afterEach(async () => {
    await db.exec('ROLLBACK');
  });
  afterAll(async () => {
    await db?.close();
  });
  async function as<T>(user: string, run: () => Promise<T>) {
    await db.exec('SET LOCAL ROLE authenticated');
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [
      user,
    ]);
    try {
      return await run();
    } finally {
      await db.exec('RESET ROLE');
    }
  }
  async function fails(run: () => Promise<unknown>, code = '42501') {
    await db.exec('SAVEPOINT failure');
    let error: unknown;
    try {
      await run();
    } catch (e) {
      error = e;
    }
    await db.exec('ROLLBACK TO SAVEPOINT failure; RELEASE SAVEPOINT failure');
    expect(error).toMatchObject({ code });
  }
  const manage = (
    action: string,
    target: string | null,
    payload: object = {}
  ) =>
    db.query('SELECT public.rbac_manage($1,$2,$3,$4::jsonb)', [
      a,
      action,
      target,
      JSON.stringify(payload),
    ]);
  type AuditDetails = {
    before?: {
      overrides?: { permission_key: string; effect: string }[];
      permissions?: string[];
      line_ids?: string[];
    };
    after?: {
      overrides?: { permission_key: string; effect: string }[];
      permissions?: string[];
      line_ids?: string[];
    };
  };

  it('creates pending profiles without organizations and returns an explicit pending context', async () => {
    const context = await as(invitee, () =>
      db.query<{ context: { membership: null; isPlatformOwner: boolean } }>(
        'SELECT get_rbac_context() context'
      )
    );
    expect(context.rows[0].context).toMatchObject({
      membership: null,
      isPlatformOwner: false,
    });
    expect((await db.query('SELECT id FROM accounts')).rows).toHaveLength(2);
  });
  it('isolates every account-scoped table from another organization and the Platform Owner', async () => {
    for (const table of scoped) {
      await db.query(
        `INSERT INTO ${table}(account_id,user_id) VALUES ($1,$2)`,
        [b, otherAdmin]
      );
      for (const user of [admin, member, owner, invitee]) {
        const rows = await as(user, () =>
          db.query(`SELECT * FROM ${table} WHERE account_id=$1`, [b])
        );
        expect(rows.rows, `${table} / ${user}`).toEqual([]);
      }
    }
  });
  it('requires both line access and permission, including for message writes', async () => {
    expect(
      (await as(member, () => db.query('SELECT * FROM messages'))).rows
    ).toEqual([]);
    await as(admin, () => manage('lines', member, { line_ids: [line] }));
    expect(
      (await as(member, () => db.query('SELECT * FROM messages'))).rows
    ).toHaveLength(1);
    await as(member, () =>
      fails(() =>
        db.query("INSERT INTO messages VALUES ($1,$2,'denied')", [
          id(52),
          conversation,
        ])
      )
    );
    await as(admin, () =>
      manage('overrides', member, {
        overrides: [{ permission_key: 'inbox.send', effect: 'grant' }],
      })
    );
    await as(member, () =>
      db.query("INSERT INTO messages VALUES ($1,$2,'allowed')", [
        id(52),
        conversation,
      ])
    );
  });
  it('rejects self-grants, foreign lines, platform delegation and Admin-to-Admin changes', async () => {
    await as(admin, async () => {
      await fails(() => manage('lines', admin, { line_ids: [line] }));
      await fails(() => manage('lines', member, { line_ids: [foreignLine] }));
      await fails(() =>
        manage('overrides', member, {
          overrides: [{ permission_key: 'platform.audit', effect: 'grant' }],
        })
      );
      await fails(() => manage('role', member, { membership_role: 'admin' }));
    });
  });
  it('keeps user-permission mutations Owner/Admin-only even when members.permissions is delegated', async () => {
    await db.query(
      "INSERT INTO member_permission_overrides(account_id,user_id,permission_key,effect) VALUES ($1,$2,'members.permissions','grant')",
      [a, member]
    );
    await as(member, () =>
      fails(() =>
        manage('overrides', targetMember, {
          overrides: [{ permission_key: 'contacts.delete', effect: 'grant' }],
        })
      )
    );
    await as(admin, () =>
      manage('overrides', targetMember, {
        overrides: [{ permission_key: 'contacts.delete', effect: 'grant' }],
      })
    );
    expect(
      (
        await db.query(
          'SELECT effect FROM member_permission_overrides WHERE account_id=$1 AND user_id=$2 AND permission_key=$3',
          [a, targetMember, 'contacts.delete']
        )
      ).rows[0]
    ).toEqual({ effect: 'grant' });
  });

  it('rejects direct cross-organization permission management calls', async () => {
    await as(admin, () =>
      fails(() =>
        db.query('SELECT public.rbac_manage($1,$2,$3,$4::jsonb)', [
          b,
          'overrides',
          otherAdmin,
          JSON.stringify({ overrides: [] }),
        ])
      )
    );
  });

  it('rejects stale replacement writes and audits before/after permission values', async () => {
    const initial = [
      { permission_key: 'contacts.delete', effect: 'grant' },
      { permission_key: 'inbox.send', effect: 'grant' },
    ];
    await as(admin, () =>
      manage('overrides', targetMember, { overrides: initial })
    );
    await as(admin, () =>
      fails(
        () =>
          manage('overrides', targetMember, {
            overrides: [],
            expected_overrides: [],
          }),
        '40001'
      )
    );
    await as(admin, () =>
      manage('overrides', targetMember, {
        overrides: [{ permission_key: 'inbox.send', effect: 'deny' }],
        // Deliberately reversed: comparison is canonical, not client array order.
        expected_overrides: [...initial].reverse(),
      })
    );
    const logs = (
      await db.query<{ details: AuditDetails }>(
        "SELECT details FROM audit_log WHERE action='overrides'"
      )
    ).rows;
    const log = logs.find(
      (row) => row.details.after?.overrides?.[0]?.effect === 'deny'
    );
    expect(log).toBeDefined();
    expect(log!.details.before?.overrides).toEqual(initial);
    expect(log!.details.after?.overrides).toEqual([
      { permission_key: 'inbox.send', effect: 'deny' },
    ]);
  });

  it('rejects stale line-grant writes and audits line access changes', async () => {
    await as(admin, () => manage('lines', targetMember, { line_ids: [line] }));
    await as(admin, () =>
      fails(
        () =>
          manage('lines', targetMember, {
            line_ids: [],
            expected_line_ids: [],
          }),
        '40001'
      )
    );
    await as(admin, () =>
      manage('lines', targetMember, {
        line_ids: [],
        expected_line_ids: [line],
      })
    );
    const log = (
      await db.query<{ details: AuditDetails }>(
        "SELECT details FROM audit_log WHERE action='lines'"
      )
    ).rows;
    const latestLog = log[log.length - 1];
    expect(latestLog?.details.before?.line_ids).toEqual([line]);
    expect(latestLog?.details.after?.line_ids).toEqual([]);
  });

  it('rejects stale custom-role writes and records role permission diffs', async () => {
    const original = ['contacts.view', 'inbox.view'];
    await as(admin, () =>
      fails(
        () =>
          manage('save_role', role, {
            name: 'Scoped member',
            description: '',
            permissions: ['contacts.view'],
            expected_permissions: ['inbox.view'],
          }),
        '40001'
      )
    );
    await as(admin, () =>
      manage('save_role', role, {
        name: 'Scoped member',
        description: '',
        permissions: ['contacts.view', 'inbox.view', 'inbox.send'],
        expected_permissions: original,
      })
    );
    const permissions = (
      await db.query<{ permission_key: string }>(
        'SELECT permission_key FROM role_permissions WHERE role_id=$1 ORDER BY permission_key',
        [role]
      )
    ).rows.map((row) => row.permission_key);
    expect(permissions).toEqual(['contacts.view', 'inbox.send', 'inbox.view']);
    const log = (
      await db.query<{ details: AuditDetails }>(
        "SELECT details FROM audit_log WHERE action='save_role' ORDER BY created_at DESC LIMIT 1"
      )
    ).rows[0];
    expect(log?.details.before?.permissions).toEqual(original);
    expect(log?.details.after?.permissions).toEqual([
      'contacts.view',
      'inbox.send',
      'inbox.view',
    ]);
  });

  it('audits every Platform read exactly once without exposing credentials', async () => {
    const result = await as(owner, () =>
      db.query<{ result: unknown }>("SELECT platform_read('lines',$1) result", [
        a,
      ])
    );
    expect(JSON.stringify(result.rows)).not.toContain('secret');
    const logs = (
      await db.query(
        "SELECT row_count,details FROM audit_log WHERE action='platform.read'"
      )
    ).rows;
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      row_count: 1,
      details: { rpc: 'platform_read' },
    });
    await as(admin, () =>
      fails(() => db.exec("SELECT platform_read('organizations')"))
    );
  });
  it('redeems a verified-email invitation once and revalidates role changes', async () => {
    const hash = 'a'.repeat(64);
    await as(admin, () =>
      manage('invite', null, {
        email: 'invited@a.test',
        role_id: role,
        line_ids: [line],
        token_hash: hash,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      })
    );
    await db.query("INSERT INTO role_permissions VALUES ($1,'inbox.send')", [
      role,
    ]);
    await as(invitee, () =>
      fails(() => db.query('SELECT redeem_invitation($1)', [hash]))
    );
    await db.query(
      "DELETE FROM role_permissions WHERE role_id=$1 AND permission_key='inbox.send'",
      [role]
    );
    await as(invitee, () => db.query('SELECT redeem_invitation($1)', [hash]));
    await as(invitee, () =>
      fails(() => db.query('SELECT redeem_invitation($1)', [hash]), '22023')
    );
    expect(
      (
        await db.query('SELECT * FROM member_line_grants WHERE user_id=$1', [
          invitee,
        ])
      ).rows
    ).toHaveLength(1);
    const membersRead = await as(admin, () =>
      db.query<{ rbac_org_read: { user_id: string; role_id: string }[] }>(
        "SELECT rbac_org_read('members', 200, 0)"
      )
    );
    expect(membersRead.rows[0].rbac_org_read).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ user_id: invitee, role_id: role }),
      ])
    );
  });
  it('transfers ownership atomically and protects the Owner row from other changes', async () => {
    // member -> owner is impossible without a transfer; admin cannot transfer.
    await as(admin, () =>
      fails(() => manage('transfer_ownership', member, {}))
    );
    // Make admin the owner directly (fixture shortcut), then transfer to member.
    await db.query(
      "UPDATE account_members SET membership_role = 'owner' WHERE account_id = $1 AND user_id = $2",
      [a, admin]
    );
    await as(admin, () => manage('transfer_ownership', member, {}));
    const rows = (
      await db.query<{
        user_id: string;
        membership_role: string;
      }>('SELECT user_id, membership_role FROM account_members WHERE account_id = $1 ORDER BY user_id', [a])
    ).rows;
    const byUser = Object.fromEntries(rows.map((r) => [r.user_id, r.membership_role]));
    expect(byUser[member]).toBe('owner');
    expect(byUser[admin]).toBe('admin');
    // The new Owner row is immutable through the other management actions.
    await as(admin, async () => {
      await fails(() => manage('status', member, { status: 'deactivated' }));
      await fails(() => manage('role', member, { membership_role: 'member', role_id: role }));
    });
    // Admins cannot manage other admins; only the owner can.
    await as(admin, () =>
      fails(() => manage('status', admin, { status: 'deactivated' }))
    );
    await as(member, () => manage('status', admin, { status: 'deactivated' }));
    const ownerAccount = (
      await db.query('SELECT owner_user_id FROM accounts WHERE id = $1', [a])
    ).rows[0] as { owner_user_id: string };
    expect(ownerAccount.owner_user_id).toBe(member);
  });
});
