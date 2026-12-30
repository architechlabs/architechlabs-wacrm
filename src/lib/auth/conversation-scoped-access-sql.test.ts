import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { vector } from '@electric-sql/pglite-pgvector';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Conversation-scoped access (migration 110), verified against the complete
 * migration chain. A member with inbox.view/send but no line grant can read
 * and reply to the conversation assigned to them — and nothing else on that
 * line. Line grants keep working exactly as before.
 */

const OWNER = 'dddd0000-0000-4000-8000-000000000001';
const ASSIGNEE = 'dddd0000-0000-4000-8000-000000000002';
const LINE_USER = 'dddd0000-0000-4000-8000-000000000003';
const OUTSIDER = 'dddd0000-0000-4000-8000-000000000004';
const ACCOUNT = 'eeee0000-0000-4000-8000-0000000000a1';
const LINE = 'eeee0000-0000-4000-8000-0000000000b1';
const ROLE = 'eeee0000-0000-4000-8000-0000000000f1';
const CONTACT_ASSIGNED = 'eeee0000-0000-4000-8000-0000000000e1';
const CONTACT_UNASSIGNED = 'eeee0000-0000-4000-8000-0000000000e2';
const CONV_ASSIGNED = 'eeee0000-0000-4000-8000-0000000000c1';
const CONV_UNASSIGNED = 'eeee0000-0000-4000-8000-0000000000c2';
const MSG_ASSIGNED = 'eeee0000-0000-4000-8000-0000000000d1';
const MSG_UNASSIGNED = 'eeee0000-0000-4000-8000-0000000000d2';

describe('conversation-scoped access (migration 110)', () => {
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
      ('${OWNER}','owner@scoped.test',now()),
      ('${ASSIGNEE}','assignee@scoped.test',now()),
      ('${LINE_USER}','line@scoped.test',now()),
      ('${OUTSIDER}','outsider@scoped.test',now())`);
    await db.query(
      `INSERT INTO public.accounts(id,name,owner_user_id) VALUES ('${ACCOUNT}','Scoped Org','${OWNER}')`
    );
    // Members get inbox.view + inbox.send through an org role; only the
    // line user receives a member_line_grants row for LINE.
    await db.query(
      `INSERT INTO public.organization_roles(id, account_id, name) VALUES ('${ROLE}', '${ACCOUNT}', 'Inbox Agents')`
    );
    await db.query(
      `INSERT INTO public.role_permissions(role_id, permission_key) VALUES ('${ROLE}','inbox.view'),('${ROLE}','inbox.send')`
    );
    await db.query(
      `INSERT INTO public.account_members(account_id,user_id,membership_role,role_id) VALUES
        ('${ACCOUNT}','${OWNER}','owner',NULL),
        ('${ACCOUNT}','${ASSIGNEE}','member','${ROLE}'),
        ('${ACCOUNT}','${LINE_USER}','member','${ROLE}'),
        ('${ACCOUNT}','${OUTSIDER}','member','${ROLE}')`
    );
    await db.query(
      `INSERT INTO public.whatsapp_config(
         id, account_id, user_id, phone_number_id, access_token, verify_token,
         display_phone_number, verified_name, status
       ) VALUES ('${LINE}', '${ACCOUNT}', '${OWNER}', 'scoped-phone-1', 'secret-access-token',
         'secret-verify-token', '+91 90000 44444', 'Scoped Line', 'connected')`
    );
    await db.query(
      `INSERT INTO public.member_line_grants(account_id,user_id,whatsapp_config_id)
       VALUES ('${ACCOUNT}','${LINE_USER}','${LINE}')`
    );
    await db.query(
      `INSERT INTO public.contacts(id, account_id, user_id, phone, name, whatsapp_config_id) VALUES
        ('${CONTACT_ASSIGNED}','${ACCOUNT}','${OWNER}','+15550001','Assigned Contact','${LINE}'),
        ('${CONTACT_UNASSIGNED}','${ACCOUNT}','${OWNER}','+15550002','Unassigned Contact','${LINE}')`
    );
    await db.query(
      `INSERT INTO public.conversations(id, account_id, user_id, contact_id, whatsapp_config_id, assigned_agent_id) VALUES
        ('${CONV_ASSIGNED}','${ACCOUNT}','${OWNER}','${CONTACT_ASSIGNED}','${LINE}','${ASSIGNEE}'),
        ('${CONV_UNASSIGNED}','${ACCOUNT}','${OWNER}','${CONTACT_UNASSIGNED}','${LINE}',NULL)`
    );
    await db.query(
      `INSERT INTO public.messages(id, conversation_id, sender_type, content_type, content_text, status) VALUES
        ('${MSG_ASSIGNED}','${CONV_ASSIGNED}','customer','text','hello assigned','sent'),
        ('${MSG_UNASSIGNED}','${CONV_UNASSIGNED}','customer','text','hello unassigned','sent')`
    );
  }, 120000);

  afterAll(async () => {
    await db?.close();
  });

  it('lets a chat-scoped assignee read only the assigned conversation and reply to it', async () => {
    await asUser(ASSIGNEE, async () => {
      const convs = await db.query<{ id: string }>(
        `SELECT id FROM public.conversations WHERE account_id = $1 ORDER BY id`,
        [ACCOUNT]
      );
      expect(convs.rows.map((r) => r.id)).toEqual([CONV_ASSIGNED]);

      const msgs = await db.query<{ id: string }>(
        `SELECT id FROM public.messages ORDER BY id`
      );
      expect(msgs.rows.map((r) => r.id)).toEqual([MSG_ASSIGNED]);

      const access = await db.query<{ assigned: boolean; other: boolean }>(
        `SELECT public.can_access_conversation($1, $2) AS assigned,
                public.can_access_conversation($1, $3) AS other`,
        [ACCOUNT, CONV_ASSIGNED, CONV_UNASSIGNED]
      );
      expect(access.rows[0]).toEqual({ assigned: true, other: false });

      // Reply (messages INSERT) is allowed on the assigned conversation…
      await db.query(
        `INSERT INTO public.messages(conversation_id, sender_type, content_type, content_text, status)
         VALUES ($1, 'agent', 'text', 'reply from assignee', 'sent')`,
        [CONV_ASSIGNED]
      );
      // …and the sender can update the conversation preview / unread count.
      const updated = await db.query(
        `UPDATE public.conversations SET last_message_text = 'reply from assignee', unread_count = 0
         WHERE id = $1 RETURNING id`,
        [CONV_ASSIGNED]
      );
      expect(updated.rows).toHaveLength(1);

      // Replying to the unassigned conversation is blocked by RLS.
      await expect(
        db.query(
          `INSERT INTO public.messages(conversation_id, sender_type, content_type, content_text, status)
           VALUES ($1, 'agent', 'text', 'should fail', 'sent')`,
          [CONV_UNASSIGNED]
        )
      ).rejects.toThrow();

      // Creating a new conversation on the line is still line-scoped.
      await expect(
        db.query(
          `INSERT INTO public.conversations(account_id, user_id, contact_id, whatsapp_config_id)
           VALUES ($1, $2, $3, $4)`,
          [ACCOUNT, OWNER, CONTACT_UNASSIGNED, LINE]
        )
      ).rejects.toThrow();
    });
  });

  it('leaves line-granted visibility unchanged', async () => {
    await asUser(LINE_USER, async () => {
      // Line grant sees unassigned conversations on the line; the chat
      // assigned to someone else stays hidden by the sticky-route rule.
      const convs = await db.query<{ id: string }>(
        `SELECT id FROM public.conversations WHERE account_id = $1 ORDER BY id`,
        [ACCOUNT]
      );
      expect(convs.rows.map((r) => r.id)).toEqual([CONV_UNASSIGNED]);
    });
  });

  it('hides the conversation from members with neither line access nor assignment', async () => {
    await asUser(OUTSIDER, async () => {
      const convs = await db.query(
        `SELECT id FROM public.conversations WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(convs.rows).toHaveLength(0);
      const msgs = await db.query(`SELECT id FROM public.messages`);
      expect(msgs.rows).toHaveLength(0);
    });
  });

  it('exposes can_user_access_conversation for the sticky-routing resolver', async () => {
    const res = await db.query<{
      assignee: boolean;
      other: boolean;
      line_user: boolean;
      outsider: boolean;
    }>(
      `SELECT
         public.can_user_access_conversation($1, $2, $3) AS assignee,
         public.can_user_access_conversation($1, $4, $3) AS other,
         public.can_user_access_conversation($1, $4, $5) AS line_user,
         public.can_user_access_conversation($1, $2, $6) AS outsider`,
      [ACCOUNT, CONV_ASSIGNED, ASSIGNEE, CONV_UNASSIGNED, LINE_USER, OUTSIDER]
    );
    expect(res.rows[0]).toEqual({
      assignee: true,
      other: false,
      line_user: true,
      outsider: false,
    });
  });

  it('revokes access when the conversation is unassigned', async () => {
    await asUser(OWNER, async () => {
      await db.query(
        `UPDATE public.conversations SET assigned_agent_id = NULL WHERE id = $1`,
        [CONV_ASSIGNED]
      );
    });
    await asUser(ASSIGNEE, async () => {
      const convs = await db.query(
        `SELECT id FROM public.conversations WHERE account_id = $1`,
        [ACCOUNT]
      );
      expect(convs.rows).toHaveLength(0);
      const msgs = await db.query(`SELECT id FROM public.messages`);
      expect(msgs.rows).toHaveLength(0);
    });
    // Restore the assignment so the fixture state stays coherent.
    await asUser(OWNER, async () => {
      await db.query(
        `UPDATE public.conversations SET assigned_agent_id = $2 WHERE id = $1`,
        [CONV_ASSIGNED, ASSIGNEE]
      );
    });
  });
});
