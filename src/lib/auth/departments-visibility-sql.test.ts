import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { vector } from '@electric-sql/pglite-pgvector';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Migration 112, verified against the complete migration chain:
 *   - member-scoped department visibility (agents read only the
 *     departments they belong to; settings.view reads everything)
 *   - department_members.last_assigned_at round-robin cursor
 *   - voice_calls.deeplink_payload call-source column
 */

const OWNER = 'ffff0000-0000-4000-8000-000000000011';
const AGENT = 'ffff0000-0000-4000-8000-000000000012';
const VIEWER = 'ffff0000-0000-4000-8000-000000000013';
const OUTSIDER = 'ffff0000-0000-4000-8000-000000000014';
const SUPPORT_AGENT = 'ffff0000-0000-4000-8000-000000000015';

const ACCOUNT = 'aaaa0000-0000-4000-8000-0000000000c1';
const ROLE_VIEW = 'aaaa0000-0000-4000-8000-0000000000e1';
const ROLE_NONE = 'aaaa0000-0000-4000-8000-0000000000e2';
const LINE = 'aaaa0000-0000-4000-8000-0000000000d1';

let SALES_ID = '';
let SUPPORT_ID = '';

describe('department visibility + routing columns (migration 112)', () => {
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
      ('${OWNER}','owner@vis.test',now()),
      ('${AGENT}','agent@vis.test',now()),
      ('${VIEWER}','viewer@vis.test',now()),
      ('${OUTSIDER}','outsider@vis.test',now()),
      ('${SUPPORT_AGENT}','support@vis.test',now())`);
    await db.query(
      `INSERT INTO public.accounts(id,name,owner_user_id) VALUES
        ('${ACCOUNT}','Vis Org','${OWNER}')`
    );
    await db.query(
      `INSERT INTO public.organization_roles(id, account_id, name) VALUES
        ('${ROLE_VIEW}', '${ACCOUNT}', 'Settings Viewer'),
        ('${ROLE_NONE}', '${ACCOUNT}', 'Plain Member')`
    );
    await db.query(
      `INSERT INTO public.role_permissions(role_id, permission_key) VALUES
        ('${ROLE_VIEW}','settings.view'),
        ('${ROLE_NONE}','dashboard.view')`
    );
    await db.query(
      `INSERT INTO public.account_members(account_id,user_id,membership_role,role_id) VALUES
        ('${ACCOUNT}','${OWNER}','owner',NULL),
        ('${ACCOUNT}','${AGENT}','member','${ROLE_NONE}'),
        ('${ACCOUNT}','${VIEWER}','member','${ROLE_VIEW}'),
        ('${ACCOUNT}','${OUTSIDER}','member','${ROLE_NONE}'),
        ('${ACCOUNT}','${SUPPORT_AGENT}','member','${ROLE_NONE}')`
    );
    await db.query(
      `INSERT INTO public.whatsapp_config(
         id, account_id, user_id, phone_number_id, access_token, verify_token,
         display_phone_number, verified_name, status
       ) VALUES ('${LINE}', '${ACCOUNT}', '${OWNER}', 'vis-phone-1', 'secret-access-token',
         'secret-verify-token', '+91 90000 66666', 'Vis Line', 'connected')`
    );

    // Fixture: Sales (AGENT is a member) and Support (SUPPORT_AGENT is a
    // member). OUTSIDER belongs to neither; VIEWER holds settings.view.
    const sales = await db.query<{ id: string }>(
      `INSERT INTO public.departments(account_id, name, slug)
       VALUES ($1, 'Sales', 'sales') RETURNING id`,
      [ACCOUNT]
    );
    SALES_ID = sales.rows[0].id;
    const support = await db.query<{ id: string }>(
      `INSERT INTO public.departments(account_id, name, slug)
       VALUES ($1, 'Support', 'support') RETURNING id`,
      [ACCOUNT]
    );
    SUPPORT_ID = support.rows[0].id;
    await db.query(
      `INSERT INTO public.department_members(account_id, department_id, user_id, level) VALUES
        ($1, $2, $3, 1),
        ($1, $4, $5, 1)`,
      [ACCOUNT, SALES_ID, AGENT, SUPPORT_ID, SUPPORT_AGENT]
    );
  }, 120000);

  afterAll(async () => {
    await db?.close();
  });

  it('lets a department member read only their own departments', async () => {
    await asUser(AGENT, async () => {
      const depts = await db.query<{ id: string }>(
        `SELECT id FROM public.departments WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(depts.rows.map((r) => r.id)).toEqual([SALES_ID]);
    });
  });

  it('lets a department member read member rows of their own department only', async () => {
    await asUser(AGENT, async () => {
      const members = await db.query<{ department_id: string; user_id: string }>(
        `SELECT department_id, user_id FROM public.department_members WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(members.rows).toHaveLength(1);
      expect(members.rows[0].department_id).toBe(SALES_ID);
      expect(members.rows[0].user_id).toBe(AGENT);
    });
  });

  it('lets settings.view read every department and member row', async () => {
    await asUser(VIEWER, async () => {
      const depts = await db.query<{ id: string }>(
        `SELECT id FROM public.departments WHERE account_id = $1 ORDER BY id`,
        [ACCOUNT]
      );
      expect(depts.rows.map((r) => r.id).sort()).toEqual(
        [SALES_ID, SUPPORT_ID].sort()
      );
      const members = await db.query<{ user_id: string }>(
        `SELECT user_id FROM public.department_members WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(members.rows).toHaveLength(2);
    });
  });

  it('hides everything from members with neither membership nor settings.view', async () => {
    await asUser(OUTSIDER, async () => {
      const depts = await db.query(
        `SELECT id FROM public.departments WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(depts.rows).toHaveLength(0);
      const members = await db.query(
        `SELECT user_id FROM public.department_members WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(members.rows).toHaveLength(0);
    });
  });

  it('still blocks writes for department members without settings.manage', async () => {
    await asUser(AGENT, async () => {
      await expect(
        db.query(
          `INSERT INTO public.departments(account_id, name, slug)
           VALUES ($1, 'Ops', 'ops')`,
          [ACCOUNT]
        )
      ).rejects.toThrow();
      const renamed = await db.query(
        `UPDATE public.departments SET name = 'Hacked' WHERE id = $1 RETURNING id`,
        [SALES_ID]
      );
      expect(renamed.rows).toHaveLength(0);
      await expect(
        db.query(
          `INSERT INTO public.department_members(account_id, department_id, user_id, level)
           VALUES ($1, $2, $3, 1)`,
          [ACCOUNT, SALES_ID, OUTSIDER]
        )
      ).rejects.toThrow();
    });
  });

  it('stores last_assigned_at on department_members', async () => {
    const stamp = '2026-01-02T03:04:05Z';
    await db.query(
      `UPDATE public.department_members SET last_assigned_at = $1
       WHERE department_id = $2 AND user_id = $3`,
      [stamp, SALES_ID, AGENT]
    );
    const row = await db.query<{ last_assigned_at: string | null }>(
      `SELECT last_assigned_at FROM public.department_members
       WHERE department_id = $1 AND user_id = $2`,
      [SALES_ID, AGENT]
    );
    expect(row.rows[0].last_assigned_at).toBeTruthy();
    expect(new Date(row.rows[0].last_assigned_at as string).toISOString()).toBe(
      new Date(stamp).toISOString()
    );
    // Other rows stay NULL — the round-robin cursor starts unassigned.
    const other = await db.query<{ last_assigned_at: string | null }>(
      `SELECT last_assigned_at FROM public.department_members
       WHERE department_id = $1 AND user_id = $2`,
      [SUPPORT_ID, SUPPORT_AGENT]
    );
    expect(other.rows[0].last_assigned_at).toBeNull();
  });

  it('stores deeplink_payload on voice_calls', async () => {
    const inserted = await db.query<{ id: string; deeplink_payload: string | null }>(
      `INSERT INTO public.voice_calls(
         account_id, whatsapp_config_id, direction, from_number, to_number,
         media_source, deeplink_payload
       ) VALUES ($1, $2, 'inbound', '+919876543210', '+917428222333', 'simson', 'sales')
       RETURNING id, deeplink_payload`,
      [ACCOUNT, LINE]
    );
    expect(inserted.rows[0].deeplink_payload).toBe('sales');

    await db.query(
      `UPDATE public.voice_calls SET department_id = $1 WHERE id = $2`,
      [SALES_ID, inserted.rows[0].id]
    );
    const linked = await db.query<{ department_id: string }>(
      `SELECT department_id FROM public.voice_calls WHERE id = $1`,
      [inserted.rows[0].id]
    );
    expect(linked.rows[0].department_id).toBe(SALES_ID);

    // Default is NULL for rows written without a payload.
    const plain = await db.query<{ deeplink_payload: string | null }>(
      `INSERT INTO public.voice_calls(
         account_id, whatsapp_config_id, direction, from_number, to_number, media_source
       ) VALUES ($1, $2, 'outbound', '+917428222333', '+919876543210', 'simson')
       RETURNING deeplink_payload`,
      [ACCOUNT, LINE]
    );
    expect(plain.rows[0].deeplink_payload).toBeNull();
  });
});
