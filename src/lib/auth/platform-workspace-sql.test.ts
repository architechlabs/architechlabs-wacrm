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

  async function asUser(uid: string, run: () => Promise<unknown>) {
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
        await db.query<{ c: {
          impersonating: boolean;
          membership: { membership_role: string; effective_permissions: string[] };
          account: { name: string };
        } }>(`SELECT public.get_rbac_context() c`)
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
        await db.query<{ c: { impersonating: boolean; membership: { membership_role: string } } }>(
          `SELECT public.get_rbac_context() c`
        )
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
        await db.query<{ c: {
          impersonating: boolean;
          membership: { membership_role: string } | null;
          account: { name: string } | null;
        } }>(`SELECT public.get_rbac_context() c`)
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
}, 120000);
