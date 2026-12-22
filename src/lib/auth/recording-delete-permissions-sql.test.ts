import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { vector } from '@electric-sql/pglite-pgvector';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Migration 099: platform-controlled call-recording deletion.
 * Runs the complete migration chain (same stubs as platform-workspace-sql).
 */

const PLATFORM_OWNER = 'cccc0000-0000-4000-8000-000000000001';
const ORG_OWNER = 'cccc0000-0000-4000-8000-000000000002';
const ORG_ADMIN = 'cccc0000-0000-4000-8000-000000000003';
const ORG_MEMBER = 'cccc0000-0000-4000-8000-000000000004';
const ALPHA = 'dddd0000-0000-4000-8000-0000000000a1';
const LINE = 'dddd0000-0000-4000-8000-0000000000b1';
const MEMBER_ROLE = 'dddd0000-0000-4000-8000-0000000000c1';
const CALL_ID = 'dddd0000-0000-4000-8000-0000000000d1';
const PERMISSION = 'calls.delete_recordings';

describe('099 call recording delete permissions', () => {
  let db: PGlite;

  async function asUser<T>(uid: string, run: () => Promise<T>): Promise<T> {
    await db.exec('SET ROLE authenticated');
    await db.query(`SELECT set_config('request.jwt.claim.sub',$1,false)`, [uid]);
    try {
      return await run();
    } finally {
      await db.query(`SELECT set_config('request.jwt.claim.sub','',false)`);
      await db.exec('RESET ROLE');
    }
  }

  async function fails(run: () => Promise<unknown>, code = '42501') {
    let error: unknown;
    try {
      await run();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code });
  }

  async function effective(userId: string): Promise<string[]> {
    const result = await db.query<{ effective_permissions: string[] }>(
      'SELECT effective_permissions FROM public.account_members WHERE user_id = $1',
      [userId]
    );
    return result.rows[0]?.effective_permissions ?? [];
  }

  async function setPermission(granted: boolean, target = ORG_ADMIN) {
    return asUser(PLATFORM_OWNER, () =>
      db.query(
        `SELECT public.platform_manage('set_platform_permission', $1, $2, $3::jsonb)`,
        [
          ALPHA,
          target,
          JSON.stringify({ permission_key: PERMISSION, granted }),
        ]
      )
    );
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
    await db.query(
      `INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
       ($1,'platform@test',now()),($2,'owner@alpha.test',now()),
       ($3,'admin@alpha.test',now()),($4,'member@alpha.test',now())`,
      [PLATFORM_OWNER, ORG_OWNER, ORG_ADMIN, ORG_MEMBER]
    );
    await db.query(
      `INSERT INTO public.accounts(id,name,owner_user_id) VALUES ($1,'Alpha',$2)`,
      [ALPHA, ORG_OWNER]
    );
    await db.query(
      `INSERT INTO public.organization_roles(id,account_id,name) VALUES ($1,$2,'Member role')`,
      [MEMBER_ROLE, ALPHA]
    );
    await db.query(
      `INSERT INTO public.account_members(account_id,user_id,membership_role,role_id) VALUES
       ($1,$2,'owner',NULL),($1,$3,'admin',NULL),($1,$4,'member',$5)`,
      [ALPHA, ORG_OWNER, ORG_ADMIN, ORG_MEMBER, MEMBER_ROLE]
    );
    await db.query(
      `INSERT INTO public.whatsapp_config(id,user_id,phone_number_id,access_token,account_id)
       VALUES ($1,$2,'pn-1','token',$3)`,
      [LINE, ORG_OWNER, ALPHA]
    );
    await db.query(
      `INSERT INTO public.voice_calls(
         id, account_id, whatsapp_config_id, from_number, to_number, media_source,
         state, recording_path, recording_mime, recording_size_bytes,
         recording_duration_seconds, recorded_by_user_id, recorded_at,
         export_status, export_provider, export_file_id, export_url
       ) VALUES (
         $1,$2,$3,'+15550001','+15550002','simson','ended',
         'account-call/recording.webm','audio/webm',1234,42,$4,now(),
         'synced','google_drive','drive-file-1','https://drive.example/file-1'
       )`,
      [CALL_ID, ALPHA, LINE, ORG_ADMIN]
    );
    await db.query(`INSERT INTO public.platform_owner(user_id) VALUES ($1)`, [
      PLATFORM_OWNER,
    ]);
  }, 120000);

  afterAll(async () => {
    await db?.close();
  });

  it('registers calls.delete_recordings as a platform-controlled permission', async () => {
    const row = (
      await db.query(
        `SELECT key, module, action, name, delegable, platform_only, platform_controlled
         FROM public.permissions WHERE key = $1`,
        [PERMISSION]
      )
    ).rows[0];
    expect(row).toEqual({
      key: PERMISSION,
      module: 'calls',
      action: 'delete_recordings',
      name: 'Delete Call Recordings',
      delegable: false,
      platform_only: false,
      platform_controlled: true,
    });
  });

  it('excludes owners and admins from automatic delete access', async () => {
    for (const userId of [ORG_OWNER, ORG_ADMIN, ORG_MEMBER]) {
      expect(await effective(userId)).not.toContain(PERMISSION);
      const has = await asUser(userId, () =>
        db.query<{ v: boolean }>(
          `SELECT public.has_permission($1, $2) AS v`,
          [ALPHA, PERMISSION]
        )
      );
      expect(has.rows[0].v).toBe(false);
    }
    // Platform Owner has no tenant access before entering a workspace.
    const before = await asUser(PLATFORM_OWNER, () =>
      db.query<{ v: boolean }>(`SELECT public.has_permission($1, $2) AS v`, [
        ALPHA,
        PERMISSION,
      ])
    );
    expect(before.rows[0].v).not.toBe(true);
  });

  it('hides the platform-controlled row from org admins and shows it to the Platform Owner', async () => {
    const adminRows = await asUser(ORG_ADMIN, () =>
      db.query(`SELECT key FROM public.permissions WHERE key = $1`, [PERMISSION])
    );
    expect(adminRows.rows).toHaveLength(0);
    const ownerRows = await asUser(PLATFORM_OWNER, () =>
      db.query(`SELECT key FROM public.permissions WHERE key = $1`, [PERMISSION])
    );
    expect(ownerRows.rows).toHaveLength(1);
  });

  it('rejects platform-controlled keys in roles and member overrides', async () => {
    await fails(
      () =>
        db.query(
          `INSERT INTO public.role_permissions(role_id, permission_key) VALUES ($1, $2)`,
          [MEMBER_ROLE, PERMISSION]
        ),
      '23514'
    );
    await fails(
      () =>
        db.query(
          `INSERT INTO public.member_permission_overrides(account_id,user_id,permission_key,effect)
           VALUES ($1,$2,$3,'grant')`,
          [ALPHA, ORG_MEMBER, PERMISSION]
        ),
      '23514'
    );
  });

  it('gives the Platform Owner delete access inside the workspace and exposes grants', async () => {
    await asUser(PLATFORM_OWNER, () =>
      db.query(`SELECT public.platform_enter_org($1)`, [ALPHA])
    );
    const ownerHas = await asUser(PLATFORM_OWNER, () =>
      db.query<{ v: boolean }>(`SELECT public.has_permission($1, $2) AS v`, [
        ALPHA,
        PERMISSION,
      ])
    );
    expect(ownerHas.rows[0].v).toBe(true);

    const ctx = await asUser(PLATFORM_OWNER, () =>
      db.query<{ c: { membership: { effective_permissions: string[] } } }>(
        'SELECT public.get_rbac_context() AS c'
      )
    );
    expect(ctx.rows[0].c.membership.effective_permissions).toContain(PERMISSION);
  });

  it('lets the Platform Owner grant and revoke per-user access with audit', async () => {
    await setPermission(true, ORG_ADMIN);
    expect(await effective(ORG_ADMIN)).toContain(PERMISSION);
    const adminHas = await asUser(ORG_ADMIN, () =>
      db.query<{ v: boolean }>(`SELECT public.has_permission($1, $2) AS v`, [
        ALPHA,
        PERMISSION,
      ])
    );
    expect(adminHas.rows[0].v).toBe(true);

    const grant = (
      await db.query(
        `SELECT permission_key FROM public.platform_permission_grants
         WHERE account_id = $1 AND user_id = $2`,
        [ALPHA, ORG_ADMIN]
      )
    ).rows;
    expect(grant).toEqual([{ permission_key: PERMISSION }]);

    const audit = (
      await db.query(
        `SELECT action, actor_kind, details FROM public.audit_log
         WHERE action = 'platform.set_platform_permission'
         ORDER BY created_at DESC LIMIT 1`
      )
    ).rows[0];
    expect(audit).toMatchObject({
      action: 'platform.set_platform_permission',
      actor_kind: 'platform_owner',
      details: { permission_key: PERMISSION, granted: true, target_id: ORG_ADMIN },
    });

    const feed = await asUser(PLATFORM_OWNER, () =>
      db.query<{
        r: {
          rows: Array<{
            action: string;
            target_kind: string;
            target_id: string;
          }>;
        };
      }>(
        `SELECT public.platform_audit_read(
           $1, 100, 0, $2, $3::text[], NULL, NULL, NULL, false, NULL, NULL
         ) AS r`,
        [ALPHA, 'Delete Call Recordings', ['platform.set_platform_permission']]
      )
    );
    expect(feed.rows[0].r.rows[0]).toMatchObject({
      action: 'platform.set_platform_permission',
      target_kind: 'user',
      target_id: ORG_ADMIN,
    });

    const members = await asUser(PLATFORM_OWNER, () =>
      db.query<{ rows: Array<{ user_id: string; platform_grants: string[] }> }>(
        `SELECT public.rbac_org_read('members', 100, 0) AS rows`
      )
    );
    const adminRow = members.rows[0].rows.find(
      (row) => row.user_id === ORG_ADMIN
    );
    expect(adminRow?.platform_grants).toEqual([PERMISSION]);

    await setPermission(false, ORG_ADMIN);
    expect(await effective(ORG_ADMIN)).not.toContain(PERMISSION);
    const adminHasAfter = await asUser(ORG_ADMIN, () =>
      db.query<{ v: boolean }>(`SELECT public.has_permission($1, $2) AS v`, [
        ALPHA,
        PERMISSION,
      ])
    );
    expect(adminHasAfter.rows[0].v).toBe(false);
  });

  it('rejects non-platform-controlled grants and grants outside the workspace', async () => {
    await fails(
      () =>
        asUser(PLATFORM_OWNER, () =>
          db.query(
            `SELECT public.platform_manage('set_platform_permission', $1, $2, $3::jsonb)`,
            [
              ALPHA,
              ORG_ADMIN,
              JSON.stringify({ permission_key: 'calls.recordings', granted: true }),
            ]
          )
        ),
      '22023'
    );
    await fails(() =>
      asUser(ORG_ADMIN, () =>
        db.query(
          `SELECT public.platform_manage('set_platform_permission', $1, $2, $3::jsonb)`,
          [
            ALPHA,
            ORG_MEMBER,
            JSON.stringify({ permission_key: PERMISSION, granted: true }),
          ]
        )
      )
    );
    await asUser(PLATFORM_OWNER, () => db.query(`SELECT public.platform_exit_org()`));
    await fails(() =>
      asUser(PLATFORM_OWNER, () =>
        db.query(
          `SELECT public.platform_manage('set_platform_permission', $1, $2, $3::jsonb)`,
          [
            ALPHA,
            ORG_ADMIN,
            JSON.stringify({ permission_key: PERMISSION, granted: true }),
          ]
        )
      )
    );
    // Re-enter for the remaining tests.
    await asUser(PLATFORM_OWNER, () =>
      db.query(`SELECT public.platform_enter_org($1)`, [ALPHA])
    );
  });

  it('deletes recording metadata only for authorized users and writes audit', async () => {
    await fails(() =>
      asUser(ORG_MEMBER, () =>
        db.query(`SELECT public.delete_call_recording($1)`, [CALL_ID])
      )
    );

    await setPermission(true, ORG_ADMIN);
    const deleted = await asUser(ORG_ADMIN, () =>
      db.query<{ r: Record<string, unknown> }>(
        `SELECT public.delete_call_recording($1) AS r`,
        [CALL_ID]
      )
    );
    expect(deleted.rows[0].r).toMatchObject({
      account_id: ALPHA,
      recording_path: 'account-call/recording.webm',
      export_file_id: 'drive-file-1',
    });

    const row = (
      await db.query(
        `SELECT state, recording_path, recording_mime, recording_size_bytes,
                recording_duration_seconds, recorded_by_user_id, recorded_at,
                export_status, export_provider, export_file_id, export_url,
                export_error, exported_at
         FROM public.voice_calls WHERE id = $1`,
        [CALL_ID]
      )
    ).rows[0];
    expect(row).toEqual({
      state: 'ended',
      recording_path: null,
      recording_mime: null,
      recording_size_bytes: null,
      recording_duration_seconds: null,
      recorded_by_user_id: null,
      recorded_at: null,
      export_status: null,
      export_provider: null,
      export_file_id: null,
      export_url: null,
      export_error: null,
      exported_at: null,
    });

    const audit = (
      await db.query(
        `SELECT actor_kind, action, resource, details FROM public.audit_log
         WHERE action = 'recording.delete' ORDER BY created_at DESC LIMIT 1`
      )
    ).rows[0];
    expect(audit).toMatchObject({
      actor_kind: 'member',
      action: 'recording.delete',
      resource: 'voice_calls',
      details: { run_id: CALL_ID, had_drive_export: true },
    });

    await fails(
      () =>
        asUser(ORG_ADMIN, () =>
          db.query(`SELECT public.delete_call_recording($1)`, [CALL_ID])
        ),
      'P0002'
    );
  });

  it('allows the Platform Owner to delete inside the workspace', async () => {
    await db.query(
      `UPDATE public.voice_calls
       SET recording_path = 'account-call/owner.webm', recording_mime = 'audio/webm',
           export_file_id = NULL, export_status = NULL
       WHERE id = $1`,
      [CALL_ID]
    );
    const deleted = await asUser(PLATFORM_OWNER, () =>
      db.query<{ r: Record<string, unknown> }>(
        `SELECT public.delete_call_recording($1) AS r`,
        [CALL_ID]
      )
    );
    expect(deleted.rows[0].r).toMatchObject({
      account_id: ALPHA,
      recording_path: 'account-call/owner.webm',
      export_file_id: null,
    });
    const audit = (
      await db.query(
        `SELECT actor_kind, details FROM public.audit_log
         WHERE action = 'recording.delete' ORDER BY created_at DESC LIMIT 1`
      )
    ).rows[0];
    expect(audit).toMatchObject({
      actor_kind: 'platform_owner',
      details: { run_id: CALL_ID, had_drive_export: false },
    });
  });
});
