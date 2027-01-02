import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { vector } from '@electric-sql/pglite-pgvector';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Departments model (migration 111), verified against the complete
 * migration chain: departments + department_members RLS (settings.view
 * to read, settings.manage to write), level bounds, membership FK,
 * cascades, and the nullable department_id links on conversations and
 * voice_calls.
 */

const OWNER = 'ffff0000-0000-4000-8000-000000000001';
const VIEWER = 'ffff0000-0000-4000-8000-000000000002';
const NOBODY = 'ffff0000-0000-4000-8000-000000000003';
const OTHER = 'ffff0000-0000-4000-8000-000000000004';
const NONMEMBER = 'ffff0000-0000-4000-8000-000000000005';
const TEMP_MEMBER = 'ffff0000-0000-4000-8000-000000000006';

const ACCOUNT = 'aaaa0000-0000-4000-8000-0000000000a1';
const OTHER_ACCOUNT = 'aaaa0000-0000-4000-8000-0000000000a2';
const ROLE_VIEW = 'aaaa0000-0000-4000-8000-0000000000f1';
const ROLE_NONE = 'aaaa0000-0000-4000-8000-0000000000f2';
const LINE = 'aaaa0000-0000-4000-8000-0000000000b1';

let SALES_ID = '';

describe('departments model (migration 111)', () => {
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
      ('${OWNER}','owner@dept.test',now()),
      ('${VIEWER}','viewer@dept.test',now()),
      ('${NOBODY}','nobody@dept.test',now()),
      ('${OTHER}','other@dept.test',now()),
      ('${NONMEMBER}','nonmember@dept.test',now()),
      ('${TEMP_MEMBER}','temp@dept.test',now())`);
    await db.query(
      `INSERT INTO public.accounts(id,name,owner_user_id) VALUES
        ('${ACCOUNT}','Dept Org','${OWNER}'),
        ('${OTHER_ACCOUNT}','Other Org','${OTHER}')`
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
        ('${ACCOUNT}','${VIEWER}','member','${ROLE_VIEW}'),
        ('${ACCOUNT}','${NOBODY}','member','${ROLE_NONE}'),
        ('${ACCOUNT}','${TEMP_MEMBER}','member','${ROLE_NONE}'),
        ('${OTHER_ACCOUNT}','${OTHER}','owner',NULL)`
    );
    await db.query(
      `INSERT INTO public.whatsapp_config(
         id, account_id, user_id, phone_number_id, access_token, verify_token,
         display_phone_number, verified_name, status
       ) VALUES ('${LINE}', '${ACCOUNT}', '${OWNER}', 'dept-phone-1', 'secret-access-token',
         'secret-verify-token', '+91 90000 55555', 'Dept Line', 'connected')`
    );

    // Fixture: one department (Sales) with VIEWER as its L1 member.
    const created = await db.query<{ id: string }>(
      `INSERT INTO public.departments(account_id, name, slug, color)
       VALUES ($1, 'Sales', 'sales', '#3b82f6') RETURNING id`,
      [ACCOUNT]
    );
    SALES_ID = created.rows[0].id;
    await db.query(
      `INSERT INTO public.department_members(account_id, department_id, user_id, level)
       VALUES ($1, $2, $3, 1)`,
      [ACCOUNT, SALES_ID, VIEWER]
    );
  }, 120000);

  afterAll(async () => {
    await db?.close();
  });

  it('lets an owner create, update and delete departments and members', async () => {
    await asUser(OWNER, async () => {
      const created = await db.query<{ id: string; slug: string }>(
        `INSERT INTO public.departments(account_id, name, slug)
         VALUES ($1, 'Support', 'support') RETURNING id, slug`,
        [ACCOUNT]
      );
      const deptId = created.rows[0].id;
      expect(created.rows[0].slug).toBe('support');

      const added = await db.query<{ level: number }>(
        `INSERT INTO public.department_members(account_id, department_id, user_id, level)
         VALUES ($1, $2, $3, 2) RETURNING level`,
        [ACCOUNT, deptId, NOBODY]
      );
      expect(Number(added.rows[0].level)).toBe(2);

      const levelled = await db.query<{ level: number }>(
        `UPDATE public.department_members SET level = 3
         WHERE department_id = $1 AND user_id = $2 RETURNING level`,
        [deptId, NOBODY]
      );
      expect(Number(levelled.rows[0].level)).toBe(3);

      const renamed = await db.query<{ name: string; color: string }>(
        `UPDATE public.departments SET name = 'Support Team', color = '#10b981'
         WHERE id = $1 RETURNING name, color`,
        [deptId]
      );
      expect(renamed.rows[0]).toEqual({ name: 'Support Team', color: '#10b981' });

      // Deleting the department cascades its member rows.
      await db.query(`DELETE FROM public.departments WHERE id = $1`, [deptId]);
      const leftover = await db.query(
        `SELECT 1 FROM public.department_members WHERE department_id = $1`,
        [deptId]
      );
      expect(leftover.rows).toHaveLength(0);
    });
  });

  it('lets a settings.view member read but not write', async () => {
    await asUser(VIEWER, async () => {
      const depts = await db.query<{ id: string }>(
        `SELECT id FROM public.departments WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(depts.rows.map((r) => r.id)).toContain(SALES_ID);

      const members = await db.query<{ user_id: string }>(
        `SELECT user_id FROM public.department_members WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(members.rows.map((r) => r.user_id)).toContain(VIEWER);

      await expect(
        db.query(
          `INSERT INTO public.departments(account_id, name, slug)
           VALUES ($1, 'Ops', 'ops')`,
          [ACCOUNT]
        )
      ).rejects.toThrow();

      const updated = await db.query(
        `UPDATE public.departments SET name = 'Hacked'
         WHERE id = $1 RETURNING id`,
        [SALES_ID]
      );
      expect(updated.rows).toHaveLength(0);

      const deleted = await db.query(
        `DELETE FROM public.departments WHERE id = $1 RETURNING id`,
        [SALES_ID]
      );
      expect(deleted.rows).toHaveLength(0);

      await expect(
        db.query(
          `INSERT INTO public.department_members(account_id, department_id, user_id, level)
           VALUES ($1, $2, $3, 1)`,
          [ACCOUNT, SALES_ID, NOBODY]
        )
      ).rejects.toThrow();
    });
  });

  it('hides departments from a member without settings.view', async () => {
    await asUser(NOBODY, async () => {
      const depts = await db.query(`SELECT id FROM public.departments`);
      expect(depts.rows).toHaveLength(0);
      const members = await db.query(`SELECT user_id FROM public.department_members`);
      expect(members.rows).toHaveLength(0);
      await expect(
        db.query(
          `INSERT INTO public.departments(account_id, name, slug)
           VALUES ($1, 'Ops', 'ops')`,
          [ACCOUNT]
        )
      ).rejects.toThrow();
    });
  });

  it("isolates departments between accounts", async () => {
    await asUser(OTHER, async () => {
      const seen = await db.query(
        `SELECT id FROM public.departments WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(seen.rows).toHaveLength(0);

      const updated = await db.query(
        `UPDATE public.departments SET name = 'Stolen' WHERE id = $1 RETURNING id`,
        [SALES_ID]
      );
      expect(updated.rows).toHaveLength(0);

      // Another account's owner cannot insert into this account…
      await expect(
        db.query(
          `INSERT INTO public.departments(account_id, name, slug)
           VALUES ($1, 'Sales', 'sales')`,
          [ACCOUNT]
        )
      ).rejects.toThrow();

      // …but the same slug is free in their own account.
      const own = await db.query<{ id: string }>(
        `INSERT INTO public.departments(account_id, name, slug)
         VALUES ($1, 'Sales', 'sales') RETURNING id`,
        [OTHER_ACCOUNT]
      );
      expect(own.rows).toHaveLength(1);
      await db.query(`DELETE FROM public.departments WHERE id = $1`, [
        own.rows[0].id,
      ]);
    });
  });

  it('enforces unique name/slug per account and the slug shape', async () => {
    await asUser(OWNER, async () => {
      await expect(
        db.query(
          `INSERT INTO public.departments(account_id, name, slug)
           VALUES ($1, 'Sales Duplicate', 'sales')`,
          [ACCOUNT]
        )
      ).rejects.toThrow();
      await expect(
        db.query(
          `INSERT INTO public.departments(account_id, name, slug)
           VALUES ($1, 'SALES', 'sales-alt')`,
          [ACCOUNT]
        )
      ).rejects.toThrow();
      await expect(
        db.query(
          `INSERT INTO public.departments(account_id, name, slug)
           VALUES ($1, 'Bad Slug', 'Bad Slug!')`,
          [ACCOUNT]
        )
      ).rejects.toThrow();
    });
  });

  it('enforces level bounds and the account_members foreign key', async () => {
    await asUser(OWNER, async () => {
      await expect(
        db.query(
          `INSERT INTO public.department_members(account_id, department_id, user_id, level)
           VALUES ($1, $2, $3, 0)`,
          [ACCOUNT, SALES_ID, NOBODY]
        )
      ).rejects.toThrow();
      await expect(
        db.query(
          `INSERT INTO public.department_members(account_id, department_id, user_id, level)
           VALUES ($1, $2, $3, 4)`,
          [ACCOUNT, SALES_ID, NOBODY]
        )
      ).rejects.toThrow();
      await expect(
        db.query(
          `INSERT INTO public.department_members(account_id, department_id, user_id, level)
           VALUES ($1, $2, $3, 1)`,
          [ACCOUNT, SALES_ID, NONMEMBER]
        )
      ).rejects.toThrow();
    });
  });

  it('cascades member removal and nulls conversation/call links on delete', async () => {
    // Runs as the superuser role (no RLS) to exercise the FK behaviour.
    const dept = await db.query<{ id: string }>(
      `INSERT INTO public.departments(account_id, name, slug)
       VALUES ($1, 'Temp Dept', 'temp-dept') RETURNING id`,
      [ACCOUNT]
    );
    const deptId = dept.rows[0].id;

    await db.query(
      `INSERT INTO public.department_members(account_id, department_id, user_id, level)
       VALUES ($1, $2, $3, 1)`,
      [ACCOUNT, deptId, TEMP_MEMBER]
    );

    const contact = await db.query<{ id: string }>(
      `INSERT INTO public.contacts(account_id, user_id, phone, name, whatsapp_config_id)
       VALUES ($1, $2, '+911111111111', 'Dept Contact', $3) RETURNING id`,
      [ACCOUNT, OWNER, LINE]
    );
    const conv = await db.query<{ id: string }>(
      `INSERT INTO public.conversations(account_id, user_id, contact_id, whatsapp_config_id, department_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [ACCOUNT, OWNER, contact.rows[0].id, LINE, deptId]
    );
    const call = await db.query<{ id: string }>(
      `INSERT INTO public.voice_calls(account_id, whatsapp_config_id, from_number,
         to_number, media_source, direction, state, department_id)
       VALUES ($1, $2, '+911111111111', '+912222222222', 'media:test', 'inbound', 'ringing', $3)
       RETURNING id`,
      [ACCOUNT, LINE, deptId]
    );

    // Deleting a member's membership removes them from departments.
    await db.query(
      `DELETE FROM public.account_members WHERE account_id = $1 AND user_id = $2`,
      [ACCOUNT, TEMP_MEMBER]
    );
    const memberRows = await db.query(
      `SELECT 1 FROM public.department_members WHERE department_id = $1`,
      [deptId]
    );
    expect(memberRows.rows).toHaveLength(0);

    // Deleting the department unlinks conversations and calls.
    await db.query(`DELETE FROM public.departments WHERE id = $1`, [deptId]);
    const convRow = await db.query<{ department_id: string | null }>(
      `SELECT department_id FROM public.conversations WHERE id = $1`,
      [conv.rows[0].id]
    );
    expect(convRow.rows[0].department_id).toBeNull();
    const callRow = await db.query<{ department_id: string | null }>(
      `SELECT department_id FROM public.voice_calls WHERE id = $1`,
      [call.rows[0].id]
    );
    expect(callRow.rows[0].department_id).toBeNull();
  });
});
