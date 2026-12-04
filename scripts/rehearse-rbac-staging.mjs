// Production-data RBAC rehearsal.
//
//   1. Reads the PRODUCTION project (read-only) through SUPABASE_DB_URL
//      from .env.local.production.
//   2. WIPES the staging project, applies migrations 001-059 (legacy shape).
//   3. Copies auth users + every public table verbatim.
//   4. Applies 060-076 with the approval GUCs — the exact production rollout.
//   5. Prints the resulting memberships for review.
//
// Usage: STAGING_DB_URL=<pooler-url> node scripts/rehearse-rbac-staging.mjs <staging-ref>
//   STAGING_DB_URL — transaction-pooler postgres URL of the scratch project
//   (port 6543). Staging writes use this direct connection, not the management
//   API, so no access-token privileges on the staging org are needed.

import fs from 'node:fs';
import path from 'node:path';

const PRODUCTION_REF = 'nthvtmzvmjiowvjgitmv';
const stagingRef = process.argv[2];
if (!stagingRef || stagingRef === PRODUCTION_REF) {
  console.error('Usage: node scripts/rehearse-rbac-staging.mjs <staging-ref> (never production)');
  process.exit(1);
}

function envFrom(file, key) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(new RegExp(`^${key}=(.*)$`));
    if (m) return m[1].trim();
  }
  return '';
}
const prodDbUrl = envFrom('.env.local.production', 'SUPABASE_DB_URL');
if (!prodDbUrl) throw new Error('SUPABASE_DB_URL missing in .env.local.production');
const stageDbUrl = process.env.STAGING_DB_URL;
if (!stageDbUrl) throw new Error('STAGING_DB_URL missing (transaction-pooler URL of the staging project)');

const { default: postgres } = await import('postgres');
const pg = postgres(prodDbUrl, { max: 1, prepare: false, ssl: undefined });
const stagePg = postgres(stageDbUrl, { max: 1, prepare: false, ssl: undefined });

// Production reads go through the direct (read-only-by-convention) database
// connection. NOTHING is ever written through `pg` — only SELECTs.
async function prod(query, label) {
  try {
    return await pg.unsafe(query);
  } catch (e) {
    console.error(`FAILED ${label}:`, e.message);
    process.exit(1);
  }
}
// Staging writes go through its own direct connection — a scratch project
// that is fully reset by this script, never production.
async function stage(query, label) {
  try {
    return await stagePg.unsafe(query);
  } catch (e) {
    console.error(`FAILED ${label}:`, String(e.message || e).slice(0, 1500));
    process.exit(1);
  }
}

// ---------- 1. preflight ----------
const counts = await prod(
  `SELECT t.tablename, COALESCE(s.n_live_tup,0) AS estimate FROM pg_tables t LEFT JOIN pg_stat_user_tables s ON s.schemaname='public' AND s.relname=t.tablename WHERE t.schemaname='public' ORDER BY t.tablename`, 'preflight tables');
console.log('production tables:', counts.map((c) => `${c.tablename}~${c.estimate}`).join(' '));
const users = await prod(
  `SELECT p.user_id, p.email, p.account_role, a.name AS org FROM public.profiles p
   LEFT JOIN public.accounts a ON a.id = p.account_id ORDER BY p.email`, 'preflight users');
console.log('production users:');
for (const u of users) console.log(`  ${u.email}  role=${u.account_role}  org=${u.org}`);

// ---------- 2. reset staging ----------
console.log('\nresetting staging…');
await stage('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users', 'drop auth trigger');
await stage('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS rbac_private CASCADE', 'drop schemas');
await stage(`CREATE SCHEMA public;
  GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;
  GRANT ALL ON SCHEMA public TO postgres, anon, authenticated, service_role`, 'recreate schema');
await stage('TRUNCATE auth.users CASCADE', 'clear auth users');

// ---------- 3. apply 001-059 ----------
const dir = path.join('supabase', 'migrations');
const legacy = fs.readdirSync(dir).filter((f) => /^0[0-5]\d_.*\.sql$/.test(f)).sort();
for (const f of legacy) {
  await stage(fs.readFileSync(path.join(dir, f), 'utf8'), f);
}
console.log(`applied ${legacy.length} legacy migrations`);

// ---------- 4. copy data ----------
async function copyRows(selectSql, insertSql, label, ref) {
  let offset = 0;
  let total = 0;
  for (;;) {
    const rows = await prod(`${selectSql} LIMIT 200 OFFSET ${offset}`, `read ${label}`);
    if (!rows.length) break;
    const json = JSON.stringify(rows).replaceAll("'", "''");
    await stage(`SET session_replication_role = 'replica'; ${insertSql} '${json}'::jsonb`, `write ${label}`);
    total += rows.length;
    offset += rows.length;
    if (rows.length < 200) break;
  }
  console.log(`  ${label}: ${total} rows`);
}

console.log('copying data…');
const colCache = new Map();
async function columnsFor(table, schema) {
  const key = `${schema}.${table}`;
  if (!colCache.has(key)) {
    // Column list comes from the STAGING schema (post-legacy-migrations), which
    // is the shape we insert into; extra production-side drift is ignored.
    const cols = await stage(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = '${table}' AND is_generated = 'NEVER' ORDER BY ordinal_position`,
      `columns ${key}`);
    colCache.set(key, cols.map((c) => `"${c.column_name}"`).join(', '));
  }
  return colCache.get(key);
}

async function copyTable(table, schema = 'public') {
  const cols = await columnsFor(table, schema);
  let offset = 0;
  let total = 0;
  for (;;) {
    const rows = await prod(
      `SELECT to_jsonb(t) AS j FROM (SELECT * FROM ${schema}.${table} ORDER BY 1 LIMIT 200 OFFSET ${offset}) t`,
      `read ${schema}.${table}`);
    if (!rows.length) break;
    const arr = JSON.stringify(rows.map((r) => r.j)).replaceAll("'", "''");
    await stage(
      `SET session_replication_role = 'replica';
       INSERT INTO ${schema}.${table} (${cols}) SELECT ${cols} FROM jsonb_populate_recordset(null::${schema}.${table}, '${arr}'::jsonb)`,
      `write ${schema}.${table}`);
    total += rows.length;
    offset += rows.length;
    if (rows.length < 200) break;
  }
  if (total) console.log(`  ${schema}.${table}: ${total} rows`);
}

await copyTable('users', 'auth');
await copyTable('identities', 'auth');

const tables = counts.map((c) => c.tablename);
for (const table of tables) {
  await copyTable(table);
}
await stage(`SET session_replication_role = 'origin'`, 'replica off');

// ---------- 5. apply 060-076 with gates ----------
console.log('\napplying RBAC migrations with rollout gates…');
const rbac = fs.readdirSync(dir).filter((f) => /^0(6\d|7[0-6])_.*\.sql$/.test(f)).sort();
for (const f of rbac) {
  let text = fs.readFileSync(path.join(dir, f), 'utf8');
  if (f.startsWith('064_')) text = `SET app.rbac.backfill_approved = 'true';\n` + text;
  if (f.startsWith('073_')) text = `SET app.rbac.lockdown_approved = 'true';\n` + text;
  await stage(text, f);
  console.log(`OK  ${f}`);
}
await stage(fs.readFileSync(path.join('supabase', 'ci', 'verify-schema.sql'), 'utf8'), 'verify-schema');

// ---------- 6. report ----------
const memberships = await stage(
  `SELECT p.email, m.membership_role, r.name AS role, m.status, a.name AS org
   FROM public.account_members m
   LEFT JOIN public.profiles p ON p.user_id = m.user_id
   LEFT JOIN public.organization_roles r ON r.id = m.role_id
   JOIN public.accounts a ON a.id = m.account_id
   ORDER BY a.name, m.membership_role, p.email`, 'membership report');
console.log('\nresulting memberships:');
for (const m of memberships) {
  console.log(`  ${m.email}  ${m.membership_role}${m.role ? ` (${m.role})` : ''}  [${m.org}] ${m.status}`);
}
const lines = await stage('SELECT count(*) AS n FROM public.member_line_grants', 'line grants');
console.log(`line grants: ${lines[0].n}`);
await pg.end();
await stagePg.end();
console.log('\nRehearsal complete. Log in on staging and review.');
