import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { vector } from '@electric-sql/pglite-pgvector';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Platform-owner workspace access (migration 075) and bootstrap invitations
 * (migration 076), verified end-to-end against the complete migration chain.
 *
 * Unlike rbac-production-sql.test.ts this suite is sequential and stateful by
 * design: workspace entry/exit is itself state, so each test builds on the
 * previous one instead of rolling back.
 */

const OWNER = 'aaaa0000-0000-4000-8000-000000000001';
const MEMBER = 'aaaa0000-0000-4000-8000-000000000002';
const CLIENT = 'aaaa0000-0000-4000-8000-000000000003';
const ALPHA = 'bbbb0000-0000-4000-8000-0000000000a1';

describe('platform workspace access and bootstrap invitations', () => {
  let db: PGlite;

  async function asUser<T>(uid: string, run: () => Promise<T>): Promise<T> {
    await db.exec('SET ROLE authenticated');
    await db.query(`SELECT set_config('request.jwt.claim.sub','${uid}',false)`);
    try {
      return await run();
    } finally {
      await db.query(`SELECT set_config('request.jwt.claim.sub','',false)`);
      await db.exec('RESET ROLE');
    }
  }

  beforeAll(async () => {
    db = new PGlite({ extensions: { 'uuid-ossp': uuid_ossp, vector } });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA storage;
      CREATE TABLE auth.users(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), instance_id uuid, email text,
        encrypted_password text, role text, aud text, email_confirmed_at timestamptz,
        raw_app_meta_data jsonb DEFAULT '{}', raw_user_meta_data jsonb DEFAULT '{}',
        created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.sub',true),''),
          NULLIF(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
      $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('role', true) $$;
      CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array($1, '/') $$;
      GRANT USAGE ON SCHEMA auth, public, storage TO anon, authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA storage TO authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
      CREATE PUBLICATION supabase_realtime;
    `);
    const files = (await readdir('supabase/migrations'))
      .filter((f) => /^\d+_.*\.sql$/.test(f))
      .sort();
    for (const file of files) {
      const text = await readFile(`supabase/migrations/${file}`, 'utf8');
      try {
        await db.exec(text);
      } catch (error) {
        throw new Error(
          `Migration ${file}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error }
        );
      }
    }
    await db.query(`INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
      ('${OWNER}','owner@platform.test',now()),('${MEMBER}','member@alpha.test',now()),('${CLIENT}','client@beta.test',now())`);
    await db.query(
      `INSERT INTO public.accounts(id,name,owner_user_id) VALUES ('${ALPHA}','Alpha','${MEMBER}')`
    );
    await db.query(
      `INSERT INTO public.account_members(account_id,user_id,membership_role) VALUES ('${ALPHA}','${MEMBER}','owner')`
    );
    await db.query(
      `INSERT INTO public.contacts(account_id,user_id,phone,name) VALUES ('${ALPHA}','${MEMBER}','+15551111','Alpha Contact')`
    );
    await db.query(
      `INSERT INTO public.platform_owner(user_id) VALUES ('${OWNER}')`
    );
  }, 120000);

  afterAll(async () => {
    await db?.close();
  });

  it('blocks the platform owner from tenant rows before workspace entry', async () => {
    await asUser(OWNER, async () => {
      const r = await db.query<{ c: number }>(
        `SELECT count(*)::int c FROM public.contacts WHERE account_id='${ALPHA}'`
      );
      expect(r.rows[0].c).toBe(0);
    });
  });

  it('rejects workspace entry for non-platform owners', async () => {
    await asUser(MEMBER, async () => {
      await expect(
        db.query(`SELECT public.platform_enter_org('${ALPHA}')`)
      ).rejects.toThrow('Platform Owner required');
    });
  });

  it('grants read access after audited entry and synthesizes the session', async () => {
    await asUser(OWNER, async () => {
      await db.query(`SELECT public.platform_enter_org('${ALPHA}')`);
      const r = await db.query<{ c: number }>(
        `SELECT count(*)::int c FROM public.contacts WHERE account_id='${ALPHA}'`
      );
      expect(r.rows[0].c).toBe(1);
      const ctx = (
        await db.query<{
          c: {
            impersonating: boolean;
            membership: {
              membership_role: string;
              effective_permissions: string[];
            };
            account: { name: string };
          };
        }>(`SELECT public.get_rbac_context() c`)
      ).rows[0].c;
      expect(ctx.impersonating).toBe(true);
      expect(ctx.membership.membership_role).toBe('owner');
      expect(ctx.account.name).toBe('Alpha');
      expect(ctx.membership.effective_permissions).toContain('inbox.send');
      expect(ctx.membership.effective_permissions).toContain('whatsapp.manage');
      expect(ctx.membership.effective_permissions).not.toContain(
        'platform.organizations'
      );
      const hp = await db.query<{ v: boolean }>(
        `SELECT public.has_permission('${ALPHA}','inbox.send') v`
      );
      expect(hp.rows[0].v).toBe(true);
    });
  });

  it('audits workspace writes on tenant tables', async () => {
    await asUser(OWNER, async () => {
      await db.query(
        `INSERT INTO public.contacts(account_id,user_id,phone,name) VALUES ('${ALPHA}','${OWNER}','+15552222','Owner Added')`
      );
    });
    // Audit rows are invisible to tenant RLS by design; count as superuser.
    const audit = await db.query<{ c: number }>(
      `SELECT count(*)::int c FROM public.audit_log WHERE action='platform.workspace_write' AND resource='contacts'`
    );
    expect(audit.rows[0].c).toBe(1);
  });

  it('keeps member access and member context unchanged', async () => {
    await asUser(MEMBER, async () => {
      const r = await db.query<{ c: number }>(
        `SELECT count(*)::int c FROM public.contacts WHERE account_id='${ALPHA}'`
      );
      expect(r.rows[0].c).toBe(2);
      const ctx = (
        await db.query<{
          c: {
            impersonating: boolean;
            membership: { membership_role: string };
          };
        }>(`SELECT public.get_rbac_context() c`)
      ).rows[0].c;
      expect(ctx.impersonating).toBe(false);
      expect(ctx.membership.membership_role).toBe('owner');
    });
  });

  it('revokes access after exit and audits both entry and exit', async () => {
    await asUser(OWNER, async () => {
      await db.query(`SELECT public.platform_exit_org()`);
      const r = await db.query<{ c: number }>(
        `SELECT count(*)::int c FROM public.contacts WHERE account_id='${ALPHA}'`
      );
      expect(r.rows[0].c).toBe(0);
    });
    const audit = await db.query<{ c: number }>(
      `SELECT count(*)::int c FROM public.audit_log WHERE action IN ('platform.workspace_enter','platform.workspace_exit')`
    );
    expect(audit.rows[0].c).toBe(2);
  });

  const tokenHash = 'a'.repeat(64);
  let betaOrg = '';

  it('provisions an organization through invite_organization', async () => {
    await asUser(OWNER, async () => {
      const res = (
        await db.query<{ r: { account_id: string; invitation_id: string } }>(
          `SELECT public.platform_manage('invite_organization',NULL,NULL,$1::jsonb) r`,
          [
            JSON.stringify({
              name: 'Beta Corp',
              email: 'client@beta.test',
              token_hash: tokenHash,
            }),
          ]
        )
      ).rows[0].r;
      expect(res.account_id).toBeTruthy();
      expect(res.invitation_id).toBeTruthy();
      betaOrg = res.account_id;
    });
    const org = await db.query<{ owner_user_id: string | null }>(
      `SELECT owner_user_id FROM public.accounts WHERE id='${betaOrg}'`
    );
    expect(org.rows[0].owner_user_id).toBeNull();
  });

  it('rejects bootstrap redemption with the wrong email', async () => {
    await asUser(MEMBER, async () => {
      await expect(
        db.query(`SELECT public.redeem_invitation($1)`, [tokenHash])
      ).rejects.toThrow();
    });
  });

  it('installs the redeemer as first owner and backfills owner_user_id', async () => {
    await asUser(CLIENT, async () => {
      const org = await db.query<{ v: string }>(
        `SELECT public.redeem_invitation($1) v`,
        [tokenHash]
      );
      expect(org.rows[0].v).toBe(betaOrg);
      const ctx = (
        await db.query<{
          c: {
            impersonating: boolean;
            membership: { membership_role: string } | null;
            account: { name: string } | null;
          };
        }>(`SELECT public.get_rbac_context() c`)
      ).rows[0].c;
      expect(ctx.membership?.membership_role).toBe('owner');
      expect(ctx.account?.name).toBe('Beta Corp');
      expect(ctx.impersonating).toBe(false);
    });
    const acc = await db.query<{ owner_user_id: string | null }>(
      `SELECT owner_user_id FROM public.accounts WHERE id='${betaOrg}'`
    );
    expect(acc.rows[0].owner_user_id).toBe(CLIENT);
  });

  it('keeps the member invitation flow intact', async () => {
    const roleRow = await db.query<{ id: string }>(
      `SELECT id FROM public.organization_roles WHERE account_id IS NULL AND name='Viewer' LIMIT 1`
    );
    expect(roleRow.rows.length).toBe(1);
    await asUser(MEMBER, async () => {
      const result = await db.query(
        `SELECT public.rbac_manage('${ALPHA}','invite',NULL,$1::jsonb)`,
        [
          JSON.stringify({
            token_hash: 'b'.repeat(64),
            email: 'x@x.test',
            expires_at: new Date(Date.now() + 86400000).toISOString(),
            membership_role: 'member',
            role_id: roleRow.rows[0].id,
            line_ids: [],
          }),
        ]
      );
      expect(result.rows.length).toBe(1);
    });
  });

  it('rejects member-created owner invitations', async () => {
    await expect(
      db.query(
        `INSERT INTO public.account_invitations(account_id, token_hash, membership_role, expires_at)
         VALUES ('${ALPHA}', '${'c'.repeat(64)}', 'owner', now() + interval '1 day')`
      )
    ).rejects.toThrow();
  });

  describe('platform audit trail read model', () => {
    const LINE = 'cccc0000-0000-4000-8000-000000000001';
    const ROLE = 'cccc0000-0000-4000-8000-000000000002';
    const INVITE = 'cccc0000-0000-4000-8000-000000000003';
    const WABA = 'cccc0000-0000-4000-8000-000000000004';
    const ROW = 'cccc0000-0000-4000-8000-000000000005';
    const GAMMA_USER = 'cccc0000-0000-4000-8000-000000000006';
    const ADMIN_USER = 'cccc0000-0000-4000-8000-000000000007';
    const eventId = (n: number) =>
      `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

    type AuditRow = {
      id: string;
      account_id: string | null;
      account_name: string | null;
      actor_id: string | null;
      actor_kind: string;
      actor_name: string | null;
      actor_email: string | null;
      action: string;
      resource: string | null;
      row_count: number | null;
      details: Record<string, unknown>;
      created_at: string;
      target_kind: string | null;
      target_id: string | null;
      target_label: string | null;
      target_email: string | null;
    };
    type AuditResult = {
      rows: AuditRow[];
      total: number;
      action_counts: Record<string, number>;
      actors: {
        id: string | null;
        kind: string;
        name: string;
        email: string | null;
      }[];
      line_labels: Record<string, string>;
      role_labels: Record<string, string>;
    };

    async function auditRead(
      args: {
        account?: string | null;
        limit?: number;
        offset?: number;
        search?: string | null;
        actions?: string[] | null;
        searchActions?: string[] | null;
        actorId?: string | null;
        actorKind?: string | null;
        includeReads?: boolean;
        from?: string | null;
        to?: string | null;
      } = {}
    ): Promise<AuditResult> {
      return asUser(OWNER, async () => {
        const res = await db.query<{ r: AuditResult }>(
          `SELECT public.platform_audit_read(
             $1::uuid, $2::int, $3::int, $4::text, $5::text[], $6::text[],
             $7::uuid, $8::text, $9::boolean, $10::timestamptz, $11::timestamptz
           ) r`,
          [
            args.account ?? null,
            args.limit ?? 100,
            args.offset ?? 0,
            args.search ?? null,
            args.actions ?? null,
            args.searchActions ?? null,
            args.actorId ?? null,
            args.actorKind ?? null,
            args.includeReads ?? false,
            args.from ?? null,
            args.to ?? null,
          ]
        );
        return res.rows[0].r;
      });
    }

    beforeAll(async () => {
      await db.query(
        `INSERT INTO auth.users(id, email, email_confirmed_at) VALUES
          ($1, 'gamma@client.test', now()), ($2, 'admin@alpha.test', now())`,
        [GAMMA_USER, ADMIN_USER]
      );
      await db.query(
        `INSERT INTO public.profiles(id, user_id, full_name, email) VALUES
          (gen_random_uuid(), $1, 'Platform Owner', 'owner@platform.test'),
          (gen_random_uuid(), $2, 'Alpha Owner', 'member@alpha.test'),
          (gen_random_uuid(), $3, 'Client Owner', 'client@beta.test')
         ON CONFLICT (user_id) DO UPDATE
           SET full_name = excluded.full_name, email = excluded.email`,
        [OWNER, MEMBER, CLIENT]
      );
      await db.query(
        `INSERT INTO public.whatsapp_config(
           id, account_id, user_id, phone_number_id, access_token, verify_token,
           display_phone_number, verified_name, status
         ) VALUES ($1, $2, $3, 'audit-phone-1', 'secret-access-token', 'secret-verify-token',
           '+91 90000 11111', 'Alpha Support', 'connected')`,
        [LINE, ALPHA, MEMBER]
      );
      await db.query(
        `INSERT INTO public.organization_roles(id, account_id, name) VALUES ($1, $2, 'Ops Team')`,
        [ROLE, ALPHA]
      );
      await db.query(
        `INSERT INTO public.account_invitations(
           id, account_id, token_hash, membership_role, role_id, email, expires_at, created_by_user_id
         ) VALUES ($1, $2, $3, 'member', $4, 'invitee@alpha.test', now() + interval '1 day', $5)`,
        [INVITE, ALPHA, 'e'.repeat(64), ROLE, MEMBER]
      );
      await db.query(
        `INSERT INTO public.waba_onboarding_requests(
           id, account_id, client_business_id, waba_name, status, created_by
         ) VALUES ($1, $2, '999888777', 'Alpha WABA', 'awaiting_meta_acceptance', $3)`,
        [WABA, ALPHA, OWNER]
      );

      const fixtures = [
        {
          id: eventId(1),
          account: ALPHA,
          actor: MEMBER,
          kind: 'member',
          action: 'overrides',
          resource: 'rbac',
          rowCount: null,
          details: {
            target_id: OWNER,
            before: {
              overrides: [{ permission_key: 'calls.view', effect: 'grant' }],
            },
            after: {
              overrides: [
                { permission_key: 'calls.view', effect: 'grant' },
                { permission_key: 'calls.make', effect: 'grant' },
              ],
            },
          },
          createdAt: '2026-12-15T10:00:00.000Z',
        },
        {
          id: eventId(2),
          account: ALPHA,
          actor: MEMBER,
          kind: 'member',
          action: 'invite',
          resource: 'rbac',
          rowCount: null,
          details: {
            target_id: INVITE,
            before: null,
            after: {
              email: 'invitee@alpha.test',
              membership_role: 'member',
              role_id: ROLE,
              line_ids: [LINE],
              permissions: ['inbox.view'],
            },
          },
          createdAt: '2026-12-14T10:00:00.000Z',
        },
        {
          id: eventId(3),
          account: ALPHA,
          actor: MEMBER,
          kind: 'member',
          action: 'lines',
          resource: 'rbac',
          rowCount: null,
          details: {
            target_id: OWNER,
            before: { line_ids: [] },
            after: { line_ids: [LINE] },
          },
          createdAt: '2026-12-13T10:00:00.000Z',
        },
        {
          id: eventId(4),
          account: ALPHA,
          actor: MEMBER,
          kind: 'member',
          action: 'save_role',
          resource: 'rbac',
          rowCount: null,
          details: {
            target_id: ROLE,
            before: null,
            after: {
              name: 'Ops Team',
              description: 'Ops',
              permissions: ['inbox.view'],
            },
          },
          createdAt: '2026-12-12T10:00:00.000Z',
        },
        {
          id: eventId(5),
          account: betaOrg,
          actor: OWNER,
          kind: 'platform_owner',
          action: 'platform.create_organization',
          resource: 'platform',
          rowCount: null,
          details: { target_id: CLIENT, name: 'Beta Corp' },
          createdAt: '2026-12-11T10:00:00.000Z',
        },
        {
          id: eventId(6),
          account: ALPHA,
          actor: OWNER,
          kind: 'platform_owner',
          action: 'platform.workspace_write',
          resource: 'conversations',
          rowCount: null,
          details: { op: 'UPDATE', row_id: ROW },
          createdAt: '2026-12-10T10:00:00.000Z',
        },
        {
          id: eventId(7),
          account: ALPHA,
          actor: OWNER,
          kind: 'platform_owner',
          action: 'platform.line_disconnect',
          resource: 'whatsapp_config',
          rowCount: null,
          details: {
            config_id: LINE,
            result: { removed: false, disconnected: true },
          },
          createdAt: '2026-12-09T10:00:00.000Z',
        },
        {
          id: eventId(8),
          account: ALPHA,
          actor: OWNER,
          kind: 'platform_owner',
          action: 'platform.waba_provision',
          resource: 'waba_onboarding_requests',
          rowCount: null,
          details: {
            request_id: WABA,
            waba_id: 'waba-123',
            sync_status: 'synced',
            provisioned: ['p1', 'p2'],
          },
          createdAt: '2026-12-08T10:00:00.000Z',
        },
        {
          id: eventId(9),
          account: ALPHA,
          actor: OWNER,
          kind: 'platform_owner',
          action: 'platform.read',
          resource: 'lines',
          rowCount: 3,
          details: { rpc: 'platform_read', limit: 100, offset: 0 },
          createdAt: '2026-12-07T10:00:00.000Z',
        },
        {
          id: eventId(10),
          account: null,
          actor: OWNER,
          kind: 'platform_owner',
          action: 'platform.read',
          resource: 'audit',
          rowCount: 100,
          details: { rpc: 'platform_read', limit: 100, offset: 0 },
          createdAt: '2026-12-06T10:00:00.000Z',
        },
        {
          id: eventId(11),
          account: null,
          actor: null,
          kind: 'system',
          action: 'platform.owner_assigned',
          resource: 'platform_owner',
          rowCount: null,
          details: { user_id: OWNER },
          createdAt: '2026-12-05T10:00:00.000Z',
        },
        {
          id: eventId(12),
          account: ALPHA,
          actor: OWNER,
          kind: 'platform_owner',
          action: 'platform.workspace_enter',
          resource: 'platform_org_session',
          rowCount: null,
          details: { account_id: ALPHA },
          createdAt: '2026-12-04T10:00:00.000Z',
        },
        {
          id: eventId(13),
          account: ALPHA,
          actor: OWNER,
          kind: 'platform_owner',
          action: 'platform.workspace_exit',
          resource: 'platform_org_session',
          rowCount: null,
          details: { account_id: ALPHA },
          createdAt: '2026-12-04T11:00:00.000Z',
        },
      ];

      for (const fixture of fixtures) {
        await db.query(
          `INSERT INTO public.audit_log(
             id, account_id, actor_id, actor_kind, action, resource, row_count, details, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz)`,
          [
            fixture.id,
            fixture.account,
            fixture.actor,
            fixture.kind,
            fixture.action,
            fixture.resource,
            fixture.rowCount,
            JSON.stringify(fixture.details),
            fixture.createdAt,
          ]
        );
      }
    });

    it('gates the read model to the platform owner', async () => {
      await expect(
        asUser(MEMBER, () => db.query('SELECT public.platform_audit_read()'))
      ).rejects.toThrow('Platform Owner required');
      const anon = await db.query<{ v: boolean }>(
        `SELECT has_function_privilege('anon',
          'public.platform_audit_read(uuid,integer,integer,text,text[],text[],uuid,text,boolean,timestamptz,timestamptz)',
          'EXECUTE') v`
      );
      expect(anon.rows[0].v).toBe(false);
      const auth = await db.query<{ v: boolean }>(
        `SELECT has_function_privilege('authenticated',
          'public.platform_audit_read(uuid,integer,integer,text,text[],text[],uuid,text,boolean,timestamptz,timestamptz)',
          'EXECUTE') v`
      );
      expect(auth.rows[0].v).toBe(true);
    });

    it('enriches actors, accounts and user, invitation and role targets', async () => {
      const overrides = await auditRead({ actions: ['overrides'] });
      expect(overrides.total).toBe(1);
      expect(overrides.rows[0]).toMatchObject({
        action: 'overrides',
        actor_name: 'Alpha Owner',
        actor_email: 'member@alpha.test',
        account_name: 'Alpha',
        target_kind: 'user',
        target_label: 'Platform Owner',
        target_email: 'owner@platform.test',
      });

      const invite = await auditRead({
        account: ALPHA,
        search: 'invitee@alpha.test',
      });
      expect(invite.total).toBe(1);
      expect(invite.rows[0]).toMatchObject({
        action: 'invite',
        target_kind: 'invitation',
        target_label: 'invitee@alpha.test',
      });

      const role = await auditRead({ actions: ['save_role'] });
      expect(role.rows[0]).toMatchObject({
        target_kind: 'role',
        target_label: 'Ops Team',
      });
    });

    it('resolves line, WABA request and workspace record targets without leaking credentials', async () => {
      const line = await auditRead({ actions: ['platform.line_disconnect'] });
      expect(line.rows[0]).toMatchObject({
        target_kind: 'line',
        target_label: 'Alpha Support (+91 90000 11111)',
      });
      expect(line.line_labels[LINE]).toBe('Alpha Support (+91 90000 11111)');
      expect(line.role_labels[ROLE]).toBe('Ops Team');
      expect(JSON.stringify(line)).not.toContain('secret-access-token');
      expect(JSON.stringify(line)).not.toContain('secret-verify-token');

      const waba = await auditRead({ actions: ['platform.waba_provision'] });
      expect(waba.rows[0]).toMatchObject({
        target_kind: 'waba_request',
        target_label: 'Alpha WABA',
      });

      const record = await auditRead({
        account: ALPHA,
        actions: ['platform.workspace_write'],
        search: 'UPDATE',
      });
      expect(record.rows).toHaveLength(1);
      expect(record.rows[0]).toMatchObject({
        target_kind: 'record',
        target_id: ROW,
        target_label: null,
      });
    });

    it('hides routine reads by default and exposes them on request', async () => {
      const hidden = await auditRead({
        account: ALPHA,
        actions: ['platform.read'],
      });
      expect(hidden.total).toBe(0);
      expect(hidden.rows).toEqual([]);
      expect(hidden.action_counts['platform.read']).toBeGreaterThanOrEqual(1);

      const all = await auditRead({ limit: 200 });
      expect(all.rows.every((row) => row.action !== 'platform.read')).toBe(
        true
      );
      expect(all.action_counts['platform.read']).toBeGreaterThanOrEqual(2);

      const views = await auditRead({
        includeReads: true,
        actions: ['platform.read'],
        limit: 200,
      });
      expect(views.total).toBeGreaterThanOrEqual(2);
      expect(views.rows.every((row) => row.action === 'platform.read')).toBe(
        true
      );
    });

    it('filters by account, actor, date range and pagination', async () => {
      const beta = await auditRead({
        account: betaOrg,
        actions: ['platform.create_organization'],
      });
      expect(beta.total).toBe(1);
      expect(beta.rows[0]).toMatchObject({
        account_name: 'Beta Corp',
        target_label: 'Client Owner',
      });

      const alphaSame = await auditRead({
        account: ALPHA,
        actions: ['platform.create_organization'],
      });
      expect(alphaSame.total).toBe(0);

      const byMember = await auditRead({
        actions: ['overrides'],
        actorId: MEMBER,
      });
      expect(byMember.total).toBe(1);
      const byOwner = await auditRead({
        actions: ['overrides'],
        actorId: OWNER,
      });
      expect(byOwner.total).toBe(0);
      const system = await auditRead({
        actions: ['platform.owner_assigned'],
        actorKind: 'system',
      });
      expect(system.total).toBe(1);
      expect(system.rows[0]).toMatchObject({
        actor_name: 'System',
        actor_email: null,
      });

      const inWindow = await auditRead({
        actions: ['overrides'],
        from: '2026-12-15T00:00:00.000Z',
        to: '2026-12-16T00:00:00.000Z',
      });
      expect(inWindow.total).toBe(1);
      const afterWindow = await auditRead({
        actions: ['overrides'],
        from: '2026-12-16T00:00:00.000Z',
      });
      expect(afterWindow.total).toBe(0);
      const exclusiveTo = await auditRead({
        actions: ['overrides'],
        to: '2026-12-15T10:00:00.000Z',
      });
      expect(exclusiveTo.total).toBe(0);

      const page1 = await auditRead({
        account: ALPHA,
        actions: ['overrides', 'lines', 'save_role'],
        limit: 2,
        offset: 0,
      });
      expect(page1.total).toBe(3);
      expect(page1.rows.map((row) => row.action)).toEqual([
        'overrides',
        'lines',
      ]);
      const page2 = await auditRead({
        account: ALPHA,
        actions: ['overrides', 'lines', 'save_role'],
        limit: 2,
        offset: 2,
      });
      expect(page2.total).toBe(3);
      expect(page2.rows.map((row) => row.action)).toEqual(['save_role']);
    });

    it('searches people, targets, permission names, line labels and action synonyms', async () => {
      expect(
        (await auditRead({ actions: ['overrides'], search: 'Platform Owner' }))
          .total
      ).toBe(1);
      expect(
        (
          await auditRead({
            actions: ['overrides'],
            search: 'Make Voice Calls',
          })
        ).total
      ).toBe(1);
      expect(
        (await auditRead({ actions: ['overrides'], search: 'calls.make' }))
          .total
      ).toBe(1);
      expect(
        (await auditRead({ actions: ['lines'], search: 'Alpha Support' })).total
      ).toBe(1);
      expect(
        (
          await auditRead({
            actions: ['overrides'],
            search: 'member@alpha.test',
          })
        ).total
      ).toBe(1);

      const withoutSynonym = await auditRead({
        account: ALPHA,
        search: 'invited',
      });
      expect(withoutSynonym.total).toBe(0);
      const withSynonym = await auditRead({
        account: ALPHA,
        search: 'invited',
        searchActions: ['invite'],
      });
      expect(withSynonym.total).toBeGreaterThanOrEqual(2);
      expect(withSynonym.rows.every((row) => row.action === 'invite')).toBe(
        true
      );
    });

    it('returns distinct actors and one page of rows', async () => {
      const result = await auditRead({ limit: 1 });
      expect(result.total).toBeGreaterThan(0);
      expect(result.rows).toHaveLength(1);
      expect(result.actors).toEqual(
        expect.arrayContaining([
          {
            id: OWNER,
            kind: 'platform_owner',
            name: 'Platform Owner',
            email: 'owner@platform.test',
          },
          {
            id: MEMBER,
            kind: 'member',
            name: 'Alpha Owner',
            email: 'member@alpha.test',
          },
          {
            id: CLIENT,
            kind: 'member',
            name: 'Client Owner',
            email: 'client@beta.test',
          },
          { id: null, kind: 'system', name: 'System', email: null },
        ])
      );
    });

    it('logs each audit read and validates input', async () => {
      const before = await db.query<{ c: number }>(
        `SELECT count(*)::int c FROM public.audit_log
         WHERE action = 'platform.read' AND details->>'rpc' = 'platform_audit_read'`
      );
      const result = await auditRead({ account: ALPHA, limit: 5 });
      const after = await db.query<{ c: number }>(
        `SELECT count(*)::int c FROM public.audit_log
         WHERE action = 'platform.read' AND details->>'rpc' = 'platform_audit_read'`
      );
      expect(after.rows[0].c).toBe(before.rows[0].c + 1);
      const latest = await db.query<{
        resource: string;
        row_count: number;
        account_id: string | null;
        details: Record<string, unknown>;
      }>(
        `SELECT resource, row_count, account_id, details FROM public.audit_log
         WHERE action = 'platform.read' AND details->>'rpc' = 'platform_audit_read'
         ORDER BY created_at DESC, id DESC LIMIT 1`
      );
      expect(latest.rows[0]).toMatchObject({
        resource: 'audit',
        row_count: result.rows.length,
        account_id: ALPHA,
        details: {
          rpc: 'platform_audit_read',
          limit: 5,
          offset: 0,
        },
      });

      await expect(auditRead({ limit: 0 })).rejects.toThrow(
        'Invalid pagination'
      );
      await expect(auditRead({ limit: 201 })).rejects.toThrow(
        'Invalid pagination'
      );
      await expect(auditRead({ offset: -1 })).rejects.toThrow(
        'Invalid pagination'
      );
      await expect(auditRead({ actorKind: 'root' })).rejects.toThrow(
        'Invalid actor kind'
      );
      await expect(auditRead({ search: 'x'.repeat(201) })).rejects.toThrow(
        'Search term too long'
      );
      await expect(
        auditRead({
          actions: Array.from({ length: 101 }, (_, index) => `a.${index}`),
        })
      ).rejects.toThrow('Invalid action filter');
    });

    it('records richer platform_manage audit details', async () => {
      const latestDetails = async (action: string) => {
        const res = await db.query<{
          details: Record<string, unknown>;
          account_id: string | null;
        }>(
          `SELECT details, account_id FROM public.audit_log
           WHERE action = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
          [action]
        );
        return res.rows[0];
      };

      await asUser(OWNER, async () => {
        await db.query(
          `SELECT public.platform_manage('status', $1, NULL, '{"status":"suspended"}'::jsonb)`,
          [ALPHA]
        );
      });
      expect(await latestDetails('platform.status')).toMatchObject({
        account_id: ALPHA,
        details: expect.objectContaining({ status: 'suspended' }),
      });
      await asUser(OWNER, async () => {
        await db.query(
          `SELECT public.platform_manage('status', $1, NULL, '{"status":"active"}'::jsonb)`,
          [ALPHA]
        );
      });
      expect((await latestDetails('platform.status'))?.details).toMatchObject({
        status: 'active',
      });

      await asUser(OWNER, async () => {
        await db.query(
          `SELECT public.platform_manage('settings', NULL, NULL,
             '{"key":"maintenance_notice","value":"First notice"}'::jsonb)`
        );
        await db.query(
          `SELECT public.platform_manage('settings', NULL, NULL,
             '{"key":"maintenance_notice","value":"Second notice"}'::jsonb)`
        );
      });
      expect((await latestDetails('platform.settings'))?.details).toMatchObject(
        {
          key: 'maintenance_notice',
          value: 'Second notice',
          previous_value: 'First notice',
        }
      );

      await asUser(OWNER, async () => {
        await db.query(
          `SELECT public.platform_manage('registry', NULL, NULL, $1::jsonb)`,
          [
            JSON.stringify({
              key: 'test.audit',
              module: 'test',
              action: 'audit',
              name: 'Audit Test',
              description: 'Test permission',
              delegable: true,
              platform_only: false,
            }),
          ]
        );
      });
      expect((await latestDetails('platform.registry'))?.details).toMatchObject(
        {
          key: 'test.audit',
          name: 'Audit Test',
        }
      );

      await asUser(OWNER, async () => {
        const res = await db.query<{ r: { invitation_id: string } }>(
          `SELECT public.platform_manage('invite_organization', NULL, NULL, $1::jsonb) r`,
          [
            JSON.stringify({
              name: 'Gamma Org',
              email: 'gamma@client.test',
              token_hash: 'f'.repeat(64),
            }),
          ]
        );
        expect(res.rows[0].r.invitation_id).toBeTruthy();
      });
      expect(
        (await latestDetails('platform.invite_organization'))?.details
      ).toMatchObject({
        name: 'Gamma Org',
        email: 'gamma@client.test',
      });

      await asUser(OWNER, async () => {
        const res = await db.query<{ r: { account_id: string } }>(
          `SELECT public.platform_manage('create_organization', NULL, $1, '{"name":"Delta Org"}'::jsonb) r`,
          [GAMMA_USER]
        );
        expect(res.rows[0].r.account_id).toBeTruthy();
      });
      const created = await latestDetails('platform.create_organization');
      expect(created?.details).toMatchObject({ name: 'Delta Org' });
      expect(created?.account_id).toBeTruthy();

      await asUser(OWNER, async () => {
        await db.query(
          `SELECT public.platform_manage('appoint_admin', $1, $2, '{}'::jsonb)`,
          [ALPHA, ADMIN_USER]
        );
        await db.query(
          `SELECT public.platform_manage('admin_status', $1, $2, '{"status":"member"}'::jsonb)`,
          [ALPHA, ADMIN_USER]
        );
      });
      expect(
        (await latestDetails('platform.admin_status'))?.details
      ).toMatchObject({ status: 'member' });
      // Deactivating an Admin converts them to a regular User: member
      // membership with the organization's baseline "User" role, active.
      const demoted = (
        await db.query<{
          membership_role: string;
          status: string;
          role_id: string | null;
        }>(
          `SELECT membership_role, status, role_id FROM public.account_members
           WHERE account_id = $1 AND user_id = $2`,
          [ALPHA, ADMIN_USER]
        )
      ).rows[0];
      const userRole = (
        await db.query<{ id: string }>(
          `SELECT id FROM public.organization_roles
           WHERE account_id = $1 AND lower(name) = 'user'`,
          [ALPHA]
        )
      ).rows[0];
      expect(userRole?.id).toBeTruthy();
      expect(demoted).toEqual({
        membership_role: 'member',
        status: 'active',
        role_id: userRole.id,
      });

      // The last active Admin still cannot be converted away.
      const SOLO_ORG = 'bbbb0000-0000-4000-8000-0000000000c1';
      const SOLO_ADMIN = 'cccc0000-0000-4000-8000-000000000008';
      await db.query(
        `INSERT INTO auth.users(id, email, email_confirmed_at) VALUES ($1, 'solo@alpha.test', now())`,
        [SOLO_ADMIN]
      );
      await db.query(
        `INSERT INTO public.accounts(id, name) VALUES ($1, 'Solo Org')`,
        [SOLO_ORG]
      );
      await db.query(
        `INSERT INTO public.account_members(account_id, user_id, membership_role) VALUES ($1, $2, 'admin')`,
        [SOLO_ORG, SOLO_ADMIN]
      );
      await asUser(OWNER, async () => {
        await expect(
          db.query(
            `SELECT public.platform_manage('admin_status', $1, $2, '{"status":"member"}'::jsonb)`,
            [SOLO_ORG, SOLO_ADMIN]
          )
        ).rejects.toThrow(/retain at least one active Admin/);
      });
    });

    it('assigns a pending signup to an existing organization', async () => {
      const PENDING_MEMBER = 'cccc0000-0000-4000-8000-000000000011';
      const PENDING_ADMIN = 'cccc0000-0000-4000-8000-000000000012';
      const OTHER_ORG_USER = 'cccc0000-0000-4000-8000-000000000013';
      await db.query(
        `INSERT INTO auth.users(id, email, email_confirmed_at) VALUES
          ($1, 'pending.member@alpha.test', now()),
          ($2, 'pending.admin@alpha.test', now()),
          ($3, 'elsewhere@alpha.test', now())`,
        [PENDING_MEMBER, PENDING_ADMIN, OTHER_ORG_USER]
      );
      // The signup trigger creates the profiles rows; give them names so
      // the audit trail can resolve them as the target.
      await db.query(
        `UPDATE public.profiles SET full_name = 'Pending Member' WHERE user_id = $1`,
        [PENDING_MEMBER]
      );
      await db.query(
        `UPDATE public.profiles SET full_name = 'Pending Admin' WHERE user_id = $1`,
        [PENDING_ADMIN]
      );

      const pendingIds = async () =>
        asUser(OWNER, async () => {
          const res = await db.query<{ r: { user_id: string }[] }>(
            `SELECT public.platform_read('pending', NULL, 200, 0) r`
          );
          return res.rows[0].r.map((row) => row.user_id);
        });
      expect(await pendingIds()).toEqual(
        expect.arrayContaining([PENDING_MEMBER, PENDING_ADMIN])
      );

      // Assign one as a regular member → the org's baseline "User" role.
      await asUser(OWNER, async () => {
        await db.query(
          `SELECT public.platform_manage('assign_member', $1, $2, '{"membership_role":"member"}'::jsonb)`,
          [ALPHA, PENDING_MEMBER]
        );
      });
      const alphaUserRole = (
        await db.query<{ id: string }>(
          `SELECT id FROM public.organization_roles
           WHERE account_id = $1 AND lower(name) = 'user'
           ORDER BY created_at LIMIT 1`,
          [ALPHA]
        )
      ).rows[0];
      expect(alphaUserRole?.id).toBeTruthy();
      const assignedMember = (
        await db.query<{
          membership_role: string;
          status: string;
          role_id: string | null;
          effective_permissions: string[];
        }>(
          `SELECT membership_role, status, role_id, effective_permissions
           FROM public.account_members WHERE account_id = $1 AND user_id = $2`,
          [ALPHA, PENDING_MEMBER]
        )
      ).rows[0];
      expect(assignedMember).toEqual({
        membership_role: 'member',
        status: 'active',
        role_id: alphaUserRole.id,
        effective_permissions: [],
      });
      // profiles.account_id is synced by the membership trigger, so the
      // assigned user's next get_rbac_context resolves the organization.
      const syncedProfile = (
        await db.query<{ account_id: string | null }>(
          `SELECT account_id FROM public.profiles WHERE user_id = $1`,
          [PENDING_MEMBER]
        )
      ).rows[0];
      expect(syncedProfile.account_id).toBe(ALPHA);

      // Assign the other as an Organization Admin.
      await asUser(OWNER, async () => {
        await db.query(
          `SELECT public.platform_manage('assign_member', $1, $2, '{"membership_role":"admin"}'::jsonb)`,
          [ALPHA, PENDING_ADMIN]
        );
      });
      const assignedAdmin = (
        await db.query<{
          membership_role: string;
          role_id: string | null;
          effective_permissions: string[];
        }>(
          `SELECT membership_role, role_id, effective_permissions
           FROM public.account_members WHERE account_id = $1 AND user_id = $2`,
          [ALPHA, PENDING_ADMIN]
        )
      ).rows[0];
      expect(assignedAdmin.membership_role).toBe('admin');
      expect(assignedAdmin.role_id).toBeNull();
      expect(assignedAdmin.effective_permissions.length).toBeGreaterThan(0);

      // Both users leave the pending list.
      const remaining = await pendingIds();
      expect(remaining).not.toContain(PENDING_MEMBER);
      expect(remaining).not.toContain(PENDING_ADMIN);

      // The audit trail records the assignment with the user resolved as
      // the target (name + email).
      const assignedAudit = await auditRead({
        actions: ['platform.assign_member'],
      });
      const memberEvent = assignedAudit.rows.find(
        (row) => row.target_email === 'pending.member@alpha.test'
      );
      expect(memberEvent).toMatchObject({
        account_id: ALPHA,
        target_kind: 'user',
        target_label: 'Pending Member',
        target_email: 'pending.member@alpha.test',
        details: expect.objectContaining({
          membership_role: 'member',
          role_id: alphaUserRole.id,
        }),
      });

      // Re-assigning a current member of the org raises.
      await asUser(OWNER, async () => {
        await expect(
          db.query(
            `SELECT public.platform_manage('assign_member', $1, $2, '{"membership_role":"member"}'::jsonb)`,
            [ALPHA, PENDING_MEMBER]
          )
        ).rejects.toThrow(/already a member of this organization/);
      });

      // A user who already belongs to another organization raises 23505.
      const OTHER_ORG = 'bbbb0000-0000-4000-8000-0000000000d1';
      await db.query(
        `INSERT INTO public.accounts(id, name) VALUES ($1, 'Other Org')`,
        [OTHER_ORG]
      );
      await db.query(
        `INSERT INTO public.account_members(account_id, user_id, membership_role) VALUES ($1, $2, 'admin')`,
        [OTHER_ORG, OTHER_ORG_USER]
      );
      await asUser(OWNER, async () => {
        await expect(
          db.query(
            `SELECT public.platform_manage('assign_member', $1, $2, '{"membership_role":"member"}'::jsonb)`,
            [ALPHA, OTHER_ORG_USER]
          )
        ).rejects.toThrow(/belongs to another organization/);
      });

      // Only admin or member access is accepted.
      await asUser(OWNER, async () => {
        await expect(
          db.query(
            `SELECT public.platform_manage('assign_member', $1, $2, '{"membership_role":"owner"}'::jsonb)`,
            [ALPHA, PENDING_ADMIN]
          )
        ).rejects.toThrow(/Invalid membership role/);
      });
    });
  });

  describe('platform owner organization permission management', () => {
    const PLATFORM_MEMBER = 'cccc0000-0000-4000-8000-000000000021';
    const PLATFORM_ADMIN = 'cccc0000-0000-4000-8000-000000000022';
    const PLATFORM_INVITEE = 'cccc0000-0000-4000-8000-000000000023';
    const PLATFORM_LINE = 'cccc0000-0000-4000-8000-000000000024';
    const FOREIGN_LINE = 'cccc0000-0000-4000-8000-000000000025';

    const baselineRoleId = async () => {
      const row = await db.query<{ id: string }>(
        `SELECT id FROM public.organization_roles
         WHERE account_id = $1 AND lower(name) = 'user'
         ORDER BY created_at LIMIT 1`,
        [ALPHA]
      );
      if (row.rows[0]) return row.rows[0].id;
      const created = await db.query<{ id: string }>(
        `INSERT INTO public.organization_roles(account_id, name, description, created_by)
         VALUES ($1, 'User', 'Baseline user role', $2) RETURNING id`,
        [ALPHA, MEMBER]
      );
      return created.rows[0].id;
    };

    beforeAll(async () => {
      await db.query(
        `INSERT INTO auth.users(id, email, email_confirmed_at) VALUES
          ($1, 'platform.member@alpha.test', now()),
          ($2, 'platform.admin@alpha.test', now()),
          ($3, 'platform.invitee@alpha.test', now())`,
        [PLATFORM_MEMBER, PLATFORM_ADMIN, PLATFORM_INVITEE]
      );
      const role = await baselineRoleId();
      await db.query(
        `INSERT INTO public.account_members(account_id, user_id, membership_role, role_id) VALUES
          ($1, $2, 'member', $4), ($1, $3, 'admin', NULL)`,
        [ALPHA, PLATFORM_MEMBER, PLATFORM_ADMIN, role]
      );
      await db.query(
        `INSERT INTO public.whatsapp_config(
           id, account_id, user_id, phone_number_id, access_token, verify_token,
           display_phone_number, verified_name, status
         ) VALUES ($1, $2, $3, 'platform-phone-1', 'secret-access-token', 'secret-verify-token',
           '+91 90000 22222', 'Alpha Platform Line', 'connected')`,
        [PLATFORM_LINE, ALPHA, MEMBER]
      );
      await db.query(
        `INSERT INTO public.whatsapp_config(
           id, account_id, user_id, phone_number_id, access_token, verify_token,
           display_phone_number, verified_name, status
         ) VALUES ($1, $2, $3, 'platform-phone-2', 'secret-access-token', 'secret-verify-token',
           '+91 90000 33333', 'Beta Line', 'connected')`,
        [FOREIGN_LINE, betaOrg, CLIENT]
      );
    });

    it('lets the Platform Owner manage organization permissions only inside the workspace', async () => {
      const role = await baselineRoleId();
      // Without an active workspace the Platform Owner is denied.
      await asUser(OWNER, async () => {
        await expect(
          db.query(`SELECT public.rbac_manage($1, 'overrides', $2, $3::jsonb)`, [
            ALPHA,
            PLATFORM_MEMBER,
            JSON.stringify({
              overrides: [{ permission_key: 'inbox.send', effect: 'grant' }],
            }),
          ])
        ).rejects.toThrow(/Permission denied/);
        await db.query(`SELECT public.platform_enter_org('${ALPHA}')`);
      });

      await asUser(OWNER, async () => {
        await db.query(`SELECT public.rbac_manage($1, 'overrides', $2, $3::jsonb)`, [
          ALPHA,
          PLATFORM_MEMBER,
          JSON.stringify({
            overrides: [{ permission_key: 'inbox.send', effect: 'grant' }],
          }),
        ]);
        await db.query(`SELECT public.rbac_manage($1, 'lines', $2, $3::jsonb)`, [
          ALPHA,
          PLATFORM_MEMBER,
          JSON.stringify({ line_ids: [PLATFORM_LINE] }),
        ]);
        // A foreign organization's line is outside the delegation ceiling.
        await expect(
          db.query(`SELECT public.rbac_manage($1, 'lines', $2, $3::jsonb)`, [
            ALPHA,
            PLATFORM_MEMBER,
            JSON.stringify({ line_ids: [FOREIGN_LINE] }),
          ])
        ).rejects.toThrow(/delegation ceiling/);
        // Platform-controlled permissions stay on the platform grant path.
        await expect(
          db.query(`SELECT public.rbac_manage($1, 'overrides', $2, $3::jsonb)`, [
            ALPHA,
            PLATFORM_MEMBER,
            JSON.stringify({
              overrides: [
                { permission_key: 'calls.delete_recordings', effect: 'grant' },
              ],
            }),
          ])
        ).rejects.toThrow(/delegation ceiling/);
        // Owner tier: Admin rows can be changed and members renamed.
        await db.query(`SELECT public.rbac_manage($1, 'role', $2, $3::jsonb)`, [
          ALPHA,
          PLATFORM_ADMIN,
          JSON.stringify({ membership_role: 'member', role_id: role }),
        ]);
        await db.query(`SELECT public.rbac_manage($1, 'rename_member', $2, $3::jsonb)`, [
          ALPHA,
          PLATFORM_MEMBER,
          JSON.stringify({ full_name: 'Renamed By Platform' }),
        ]);
      });

      const override = await db.query(
        `SELECT effect FROM public.member_permission_overrides
         WHERE account_id = $1 AND user_id = $2 AND permission_key = 'inbox.send'`,
        [ALPHA, PLATFORM_MEMBER]
      );
      expect(override.rows).toEqual([{ effect: 'grant' }]);
      const grant = await db.query(
        `SELECT 1 FROM public.member_line_grants
         WHERE account_id = $1 AND user_id = $2 AND whatsapp_config_id = $3`,
        [ALPHA, PLATFORM_MEMBER, PLATFORM_LINE]
      );
      expect(grant.rows).toHaveLength(1);
      const demoted = await db.query<{ membership_role: string }>(
        `SELECT membership_role FROM public.account_members WHERE account_id = $1 AND user_id = $2`,
        [ALPHA, PLATFORM_ADMIN]
      );
      expect(demoted.rows[0].membership_role).toBe('member');
      const renamed = await db.query<{ full_name: string }>(
        `SELECT full_name FROM public.profiles WHERE user_id = $1`,
        [PLATFORM_MEMBER]
      );
      expect(renamed.rows[0].full_name).toBe('Renamed By Platform');
      const audit = await db.query<{ actor_kind: string }>(
        `SELECT actor_kind FROM public.audit_log
         WHERE account_id = $1 AND action = 'overrides' AND actor_id = $2
         ORDER BY created_at DESC LIMIT 1`,
        [ALPHA, OWNER]
      );
      expect(audit.rows[0].actor_kind).toBe('platform_owner');

      // Leaving the workspace removes the authority again.
      await asUser(OWNER, async () => {
        await db.query(`SELECT public.platform_exit_org()`);
        await expect(
          db.query(`SELECT public.rbac_manage($1, 'overrides', $2, $3::jsonb)`, [
            ALPHA,
            PLATFORM_MEMBER,
            JSON.stringify({ overrides: [] }),
          ])
        ).rejects.toThrow(/Permission denied/);
      });
    });

    it('lets the Platform Owner invite a member who can redeem the invitation', async () => {
      const role = await baselineRoleId();
      await asUser(OWNER, async () => {
        await db.query(`SELECT public.platform_enter_org('${ALPHA}')`);
        await db.query(`SELECT public.rbac_manage($1, 'invite', NULL, $2::jsonb)`, [
          ALPHA,
          JSON.stringify({
            token_hash: '1'.repeat(64),
            email: 'platform.invitee@alpha.test',
            expires_at: new Date(Date.now() + 86400000).toISOString(),
            membership_role: 'member',
            role_id: role,
            line_ids: [PLATFORM_LINE],
          }),
        ]);
        await db.query(`SELECT public.platform_exit_org()`);
      });
      await asUser(PLATFORM_INVITEE, async () => {
        const res = await db.query<{ v: string }>(
          `SELECT public.redeem_invitation($1) v`,
          ['1'.repeat(64)]
        );
        expect(res.rows[0].v).toBe(ALPHA);
      });
      const member = await db.query<{
        membership_role: string;
        role_id: string | null;
        invited_by: string | null;
      }>(
        `SELECT membership_role, role_id, invited_by FROM public.account_members
         WHERE account_id = $1 AND user_id = $2`,
        [ALPHA, PLATFORM_INVITEE]
      );
      expect(member.rows[0]).toEqual({
        membership_role: 'member',
        role_id: role,
        invited_by: OWNER,
      });
      const lineGrant = await db.query(
        `SELECT 1 FROM public.member_line_grants
         WHERE account_id = $1 AND user_id = $2 AND whatsapp_config_id = $3`,
        [ALPHA, PLATFORM_INVITEE, PLATFORM_LINE]
      );
      expect(lineGrant.rows).toHaveLength(1);
    });
  });
}, 120000);
