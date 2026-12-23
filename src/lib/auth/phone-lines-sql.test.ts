import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { vector } from '@electric-sql/pglite-pgvector';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Migration 100: phone numbers as lines.
 * Runs the complete migration chain (same stubs as platform-workspace-sql).
 */

const OWNER = 'eeee0000-0000-4000-8000-000000000001';
const MEMBER = 'eeee0000-0000-4000-8000-000000000002';
const OUTSIDER = 'eeee0000-0000-4000-8000-000000000003';
const ALPHA = 'ffff0000-0000-4000-8000-0000000000a1';
const BETA = 'ffff0000-0000-4000-8000-0000000000a2';
const ROLE = 'ffff0000-0000-4000-8000-0000000000c1';
const WHATSAPP = 'ffff0000-0000-4000-8000-0000000000b1';
const PHONE = 'ffff0000-0000-4000-8000-0000000000b2';
const FOREIGN = 'ffff0000-0000-4000-8000-0000000000b3';
const CALL = 'ffff0000-0000-4000-8000-0000000000d1';

describe('100 phone lines', () => {
  let db: PGlite;

  async function asUser<T>(uid: string, run: () => Promise<T>): Promise<T> {
    await db.exec('SET ROLE authenticated');
    await db.query(`SELECT set_config('request.jwt.claim.sub',$1,false)`, [
      uid,
    ]);
    try {
      return await run();
    } finally {
      await db.query(`SELECT set_config('request.jwt.claim.sub','',false)`);
      await db.exec('RESET ROLE');
    }
  }

  const rows = (uid: string, sql: string) =>
    asUser(uid, async () => (await db.query(sql)).rows);
  const canAccess = (uid: string, line: string) =>
    asUser(uid, async () => {
      const result = await db.query<{ v: boolean }>(
        `SELECT public.can_access_line($1,$2) AS v`,
        [ALPHA, line]
      );
      return result.rows[0].v;
    });
  const grant = (lines: string[]) =>
    asUser(OWNER, () =>
      db.query(`SELECT public.rbac_manage($1,'lines',$2,$3::jsonb)`, [
        ALPHA,
        MEMBER,
        JSON.stringify({ line_ids: lines }),
      ])
    );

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
    await db.query(
      `INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
       ($1,'owner@alpha.test',now()),($2,'member@alpha.test',now()),
       ($3,'owner@beta.test',now())`,
      [OWNER, MEMBER, OUTSIDER]
    );
    await db.query(
      `INSERT INTO public.accounts(id,name,owner_user_id) VALUES ($1,'Alpha',$2),($3,'Beta',$4)`,
      [ALPHA, OWNER, BETA, OUTSIDER]
    );
    await db.query(
      `INSERT INTO public.organization_roles(id,account_id,name) VALUES ($1,$2,'Caller')`,
      [ROLE, ALPHA]
    );
    await db.query(
      `INSERT INTO public.role_permissions(role_id,permission_key)
       VALUES ($1,'inbox.view'),($1,'inbox.send')`,
      [ROLE]
    );
    await db.query(
      `INSERT INTO public.account_members(account_id,user_id,membership_role,role_id) VALUES
       ($1,$2,'owner',NULL),($1,$3,'member',$4),($5,$6,'owner',NULL)`,
      [ALPHA, OWNER, MEMBER, ROLE, BETA, OUTSIDER]
    );
    await db.query(
      `INSERT INTO public.whatsapp_config(id,user_id,phone_number_id,access_token,account_id)
       VALUES ($1,$2,'pn-1','token',$3)`,
      [WHATSAPP, OWNER, ALPHA]
    );
    await db.query(
      `INSERT INTO public.phone_lines(id,account_id,number,kind,inbound_media_route_id)
       VALUES ($1,$2,'+918000000001','did','media-1'),($3,$4,'+918000000002','sim',NULL)`,
      [PHONE, ALPHA, FOREIGN, BETA]
    );
    await db.query(
      `INSERT INTO public.voice_calls(
         id, account_id, phone_line_id, from_number, to_number, media_source, state
       ) VALUES ($1,$2,$3,'+918000000001','+919876543210','trunk','ended')`,
      [CALL, ALPHA, PHONE]
    );
  }, 120000);

  afterAll(async () => {
    await db?.close();
  });

  it('keeps every call on exactly one kind of line', async () => {
    const insert = (whatsapp: string | null, phone: string | null) =>
      db.query(
        `INSERT INTO public.voice_calls(
           account_id, whatsapp_config_id, phone_line_id, from_number, to_number, media_source, state
         ) VALUES ($1,$2,$3,'+1','+2','trunk','ended')`,
        [ALPHA, whatsapp, phone]
      );
    await expect(insert(null, null)).rejects.toMatchObject({ code: '23514' });
    await expect(insert(WHATSAPP, PHONE)).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('hides a number and its calls from a member without a grant', async () => {
    expect(await canAccess(OWNER, PHONE)).toBe(true);
    expect(await canAccess(MEMBER, PHONE)).toBe(false);
    expect(await rows(MEMBER, 'SELECT id FROM public.phone_lines')).toEqual([]);
    expect(await rows(MEMBER, 'SELECT id FROM public.voice_calls')).toEqual([]);
  });

  it('lists numbers beside WhatsApp lines for granting', async () => {
    const [row] = (await rows(
      OWNER,
      `SELECT public.rbac_org_read('lines', 100, 0) AS lines`
    )) as { lines: { id: string; display_phone_number: string }[] }[];
    expect(row.lines.map((line) => line.id)).toEqual([WHATSAPP, PHONE]);
    expect(row.lines[1].display_phone_number).toBe('+918000000001');
  });

  it('grants a number like any other line', async () => {
    await grant([WHATSAPP, PHONE]);
    expect(await canAccess(MEMBER, PHONE)).toBe(true);
    expect(await rows(MEMBER, 'SELECT id FROM public.voice_calls')).toEqual([
      { id: CALL },
    ]);
  });

  it('never grants or shows another organization’s number', async () => {
    await expect(grant([FOREIGN])).rejects.toThrow();
    await expect(
      db.query(
        `INSERT INTO public.member_line_grants(account_id,user_id,whatsapp_config_id)
         VALUES ($1,$2,$3)`,
        [ALPHA, MEMBER, FOREIGN]
      )
    ).rejects.toMatchObject({ code: '23503' });
    expect(await canAccess(OWNER, FOREIGN)).toBe(false);
    expect(
      await rows(OWNER, 'SELECT id FROM public.phone_lines ORDER BY id')
    ).toEqual([{ id: PHONE }]);
  });

  it('lets only the server write numbers', async () => {
    await expect(
      asUser(OWNER, () =>
        db.query(`UPDATE public.phone_lines SET account_id = $1`, [BETA])
      )
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('never lets two accounts hold one incoming media route', async () => {
    const onWhatsApp = (route: string) =>
      db.query(
        `UPDATE public.whatsapp_config SET simson_inbound_media_route_id = $1
         WHERE id = $2`,
        [route, WHATSAPP]
      );
    // Beta takes a route; Alpha's WhatsApp line may not claim it, nor the reverse.
    await db.query(
      `UPDATE public.phone_lines SET inbound_media_route_id = 'media-beta'
       WHERE id = $1`,
      [FOREIGN]
    );
    await expect(onWhatsApp('media-beta')).rejects.toMatchObject({
      code: '23505',
    });
    await onWhatsApp('media-alpha');
    await expect(
      db.query(
        `UPDATE public.phone_lines SET inbound_media_route_id = 'media-alpha'
         WHERE id = $1`,
        [FOREIGN]
      )
    ).rejects.toMatchObject({ code: '23505' });
    // One account may move a route between its own lines.
    await db.query(
      `UPDATE public.phone_lines SET inbound_media_route_id = 'media-alpha'
       WHERE id = $1`,
      [PHONE]
    );
  });

  it('keeps members from erasing calls that count against the cap', async () => {
    const tamper = (sql: string) => asUser(MEMBER, () => db.query(sql, [CALL]));
    await tamper('DELETE FROM public.voice_calls WHERE id = $1');
    await expect(
      tamper(
        `UPDATE public.voice_calls SET created_at = now() - interval '2 days'
         WHERE id = $1`
      )
    ).rejects.toMatchObject({ code: '42501' });
    // Ordinary progress updates still work.
    await tamper(`UPDATE public.voice_calls SET state = 'ended' WHERE id = $1`);
    const left = await db.query(
      'SELECT id FROM public.voice_calls WHERE id=$1',
      [CALL]
    );
    expect(left.rows).toHaveLength(1);
  });

  it('keeps a phone call when its contact is deleted', async () => {
    const contact = await db.query<{ id: string }>(
      `INSERT INTO public.contacts(user_id,account_id,phone)
       VALUES ($1,$2,'+919876500000') RETURNING id`,
      [OWNER, ALPHA]
    );
    const id = contact.rows[0].id;
    await db.query('UPDATE public.voice_calls SET contact_id=$1 WHERE id=$2', [
      id,
      CALL,
    ]);
    await db.query('DELETE FROM public.contacts WHERE id = $1', [id]);
    const left = await db.query(
      'SELECT contact_id FROM public.voice_calls WHERE id = $1',
      [CALL]
    );
    expect(left.rows).toEqual([{ contact_id: null }]);
  });

  it('logs a purchase once, and only the server can', async () => {
    const record = () =>
      db.query(`SELECT public.record_phone_purchase($1,$2,$3,$4::jsonb)`, [
        ALPHA,
        OWNER,
        PHONE,
        JSON.stringify({ number: '+918000000001', credits: 100 }),
      ]);
    await expect(asUser(OWNER, record)).rejects.toMatchObject({
      code: '42501',
    });
    await db.exec('SET ROLE service_role');
    try {
      await record();
      await record();
    } finally {
      await db.exec('RESET ROLE');
    }
    const log = await db.query(
      `SELECT actor_id, actor_kind, details->>'credits' AS credits
       FROM public.audit_log WHERE action = 'phone_number.purchase'`
    );
    expect(log.rows).toEqual([
      { actor_id: OWNER, actor_kind: 'member', credits: '100' },
    ]);
  });

  // Exactly what the server does each time it mirrors Simson's lines.
  const save = (id: string, account: string, route: string | null) =>
    db.query(
      `INSERT INTO public.phone_lines(id,account_id,number,kind,inbound_media_route_id)
       VALUES ($1,$2,'+918000000009','did',$3)
       ON CONFLICT (id) DO UPDATE SET account_id = EXCLUDED.account_id,
         number = EXCLUDED.number, kind = EXCLUDED.kind,
         inbound_media_route_id = EXCLUDED.inbound_media_route_id`,
      [id, account, route]
    );
  const grantsOn = async (line: string) =>
    (
      await db.query(
        'SELECT 1 FROM public.member_line_grants WHERE whatsapp_config_id = $1',
        [line]
      )
    ).rows.length;

  it('keeps grants and the incoming route when a number is saved again', async () => {
    const line = 'ffff0000-0000-4000-8000-0000000000b4';
    await save(line, ALPHA, 'media-again');
    await db.query(
      `INSERT INTO public.member_line_grants(account_id,user_id,whatsapp_config_id)
       VALUES ($1,$2,$3)`,
      [ALPHA, MEMBER, line]
    );
    await save(line, ALPHA, 'media-again');
    expect(await grantsOn(line)).toBe(1);
    const saved = await db.query(
      'SELECT inbound_media_route_id AS route FROM public.phone_lines WHERE id=$1',
      [line]
    );
    expect(saved.rows).toEqual([{ route: 'media-again' }]);

    // Moving to another organization takes the old one's access with it.
    await save(line, BETA, null);
    expect(await grantsOn(line)).toBe(0);
  });

  it('refuses to delete a number that has call history', async () => {
    await expect(
      db.query('DELETE FROM public.phone_lines WHERE id = $1', [PHONE])
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('keeps its internal functions off limits', async () => {
    const open = await db.query(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'rbac_private'
         AND p.proname IN ('is_account_line','check_line_grant','drop_line_grants',
           'check_media_route','keep_phone_calls','freeze_phone_call')
         AND has_function_privilege('authenticated', p.oid, 'EXECUTE')`
    );
    expect(open.rows).toEqual([]);
  });

  it('removes grants when a line goes away', async () => {
    await db.query('DELETE FROM public.voice_calls WHERE phone_line_id = $1', [
      PHONE,
    ]);
    await db.query('DELETE FROM public.whatsapp_config WHERE id = $1', [
      WHATSAPP,
    ]);
    await db.query('DELETE FROM public.phone_lines WHERE id = $1', [PHONE]);
    const left = await db.query('SELECT 1 FROM public.member_line_grants');
    expect(left.rows).toEqual([]);
  });
});
