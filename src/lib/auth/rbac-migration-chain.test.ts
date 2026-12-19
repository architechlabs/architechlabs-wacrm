import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { vector } from '@electric-sql/pglite-pgvector';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('complete SQL migration chain with RBAC backfill', () => {
  let db: PGlite;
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
      .filter((file) => /^\d+_.*\.sql$/.test(file))
      .sort();
    for (const file of files) {
      const text = await readFile(`supabase/migrations/${file}`, 'utf8');
      if (file.startsWith('064_')) {
        await db.exec(`
          INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
            ('10000000-0000-4000-8000-000000000001','chain-admin@example.invalid',now()),
            ('10000000-0000-4000-8000-000000000002','chain-agent@example.invalid',now());
          UPDATE profiles SET account_id=(SELECT account_id FROM profiles WHERE user_id='10000000-0000-4000-8000-000000000001'),
            account_role='agent' WHERE user_id='10000000-0000-4000-8000-000000000002';
        `);
        await expect(db.exec(text)).rejects.toThrow('RBAC backfill requires');
        await db.exec(
          "SELECT set_config('app.rbac.backfill_approved','true',false)"
        );
      }
      if (file.startsWith('073_')) {
        await expect(db.exec(text)).rejects.toThrow('RBAC lockdown requires');
        await db.exec(
          "SELECT set_config('app.rbac.lockdown_approved','true',false)"
        );
      }
      try {
        await db.exec(text);
      } catch (error) {
        throw new Error(
          `Migration ${file}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error }
        );
      }
    }
  }, 60000);
  afterAll(async () => {
    await db?.close();
  });

  it('backfills legacy memberships without deleting old personal accounts', async () => {
    const rows = (
      await db.query<{ membership_role: string; role_id: string | null }>(
        'SELECT membership_role, role_id FROM account_members ORDER BY user_id'
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ membership_role: 'owner', role_id: null });
    expect(rows[1].membership_role).toBe('member');
    expect((await db.query('SELECT id FROM accounts')).rows).toHaveLength(2);
  });
  it('passes the actual CI schema assertions', async () => {
    await db.exec(await readFile('supabase/ci/verify-schema.sql', 'utf8'));
  });
  it('preserves the actual Inbox pagination and isolation contract', async () => {
    const text = (
      await readFile('supabase/ci/test-inbox-pagination.sql', 'utf8')
    ).replace(/^\\set[^\n]*$/gm, '');
    await db.exec(text);
  });
}, 60000);
