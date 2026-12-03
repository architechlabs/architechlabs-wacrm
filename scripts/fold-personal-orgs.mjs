#!/usr/bin/env node
// ============================================================
// fold-personal-orgs.mjs — one-time Phase 0 rollout operator script.
//
// Merges the legacy self-signup personal organizations (default:
// "Adarsh Pandey" and "Pratyaksh") into the main organization
// (default: "Architech Labs") after the RBAC migration chain has
// been applied. Every tenant row is reassigned to the target org,
// the personal-org users become members of the target org, and the
// vacated org rows are removed.
//
// DRY RUN BY DEFAULT — prints the full inventory of what would
// change and exits. Pass --confirm to actually execute.
//
// Usage:
//   node scripts/fold-personal-orgs.mjs                      # dry run
//   node scripts/fold-personal-orgs.mjs --confirm            # execute
//   FOLD_TARGET_NAME="Architech Labs" FOLD_SOURCE_NAMES="Adarsh Pandey,Pratyaksh" node scripts/fold-personal-orgs.mjs
//
// Requires SUPABASE_SERVICE_ROLE_KEY + NEXT_PUBLIC_SUPABASE_URL
// in .env.local or the environment. Never run against a database
// that has not been backed up.
// ============================================================

import { createClient } from '@supabase/supabase-js';
import fs from 'node:fs';

const CONFIRM = process.argv.includes('--confirm');
const TARGET_NAME = process.env.FOLD_TARGET_NAME ?? 'Architech Labs';
const SOURCE_NAMES = (process.env.FOLD_SOURCE_NAMES ?? 'Adarsh Pandey,Pratyaksh')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// Member role given to folded-in users in the target org: the shared
// preset "Viewer" role, per the approved RBAC rollout decisions — no
// line grants until scope is defined separately.
const FOLDED_ROLE_NAME = 'Viewer';

// Account-scoped tenant tables reassigned by the fold. Child tables
// (messages, pipeline_stages, contact_tags, broadcast_recipients,
// automation_steps, flow_nodes, ...) carry no account_id of their own
// and follow their parents, so they need no handling.
const TENANT_TABLES = [
  'whatsapp_config',
  'contacts',
  'conversations',
  'broadcasts',
  'message_templates',
  'automations',
  'automation_logs',
  'automation_pending_executions',
  'flows',
  'flow_runs',
  'deals',
  'pipelines',
  'tags',
  'custom_fields',
  'contact_notes',
  'quick_replies',
  'webhook_endpoints',
  'api_keys',
  'ai_configs',
  'ai_knowledge_documents',
  'ai_knowledge_chunks',
  'ai_usage_log',
  'member_presence',
  'notifications',
];

function loadEnv() {
  const env = { ...process.env };
  try {
    for (const line of fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  } catch {
    /* .env.local optional */
  }
  return env;
}

const env = loadEnv();
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required');
  process.exit(1);
}
const db = createClient(url, key, { auth: { persistSession: false } });

async function must(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

console.log(CONFIRM ? '== EXECUTING FOLD ==' : '== DRY RUN — pass --confirm to execute ==');

const accounts = await must(db.from('accounts').select('id, name, status'));
const target = accounts.find((a) => a.name === TARGET_NAME);
const sources = accounts.filter((a) => SOURCE_NAMES.includes(a.name));
if (!target) throw new Error(`Target organization "${TARGET_NAME}" not found`);
if (sources.length !== SOURCE_NAMES.length) {
  console.error(
    `Expected source orgs ${JSON.stringify(SOURCE_NAMES)}, found ${JSON.stringify(sources.map((s) => s.name))}`
  );
  process.exit(1);
}
console.log(`target: ${target.name} (${target.id})`);
for (const s of sources) console.log(`source: ${s.name} (${s.id})`);

const sourceIds = sources.map((s) => s.id);

// ---------- inventory ----------
let totalRows = 0;
const inventory = [];
for (const table of TENANT_TABLES) {
  const { count, error } = await db
    .from(table)
    .select('id', { count: 'exact', head: true })
    .in('account_id', sourceIds);
  if (error) {
    // Table may not exist in this schema version — report, don't fail.
    inventory.push([table, `unavailable: ${error.message}`]);
    continue;
  }
  inventory.push([table, count ?? 0]);
  totalRows += count ?? 0;
}
console.log('\ntenant rows to reassign:');
for (const [table, count] of inventory) console.log(`  ${table}: ${count}`);
console.log(`  TOTAL: ${totalRows}`);

// ---------- members ----------
const members = await must(
  db.from('account_members').select('account_id, user_id, membership_role').in('account_id', sourceIds)
);
console.log(`\nmemberships to move: ${members.length}`);
for (const m of members) console.log(`  ${m.user_id} (${m.membership_role} in ${m.account_id})`);

// ---------- uniqueness conflicts ----------
// contacts are unique per (account, whatsapp_config_id, phone) after the
// multi-number migration; folding duplicate phones into the target would
// violate the constraint. Any constraint violation aborts the script
// BEFORE the org rows are removed, leaving data intact for manual
// resolution — the dry-run inventory plus tiny data volume (per the
// staging rehearsal) make mid-fold conflicts unlikely.

if (!CONFIRM) {
  console.log('\nDry run complete. Review the inventory, then re-run with --confirm.');
  process.exit(0);
}

// ---------- execute ----------
console.log('\nreassigning tenant rows…');
for (const table of TENANT_TABLES) {
  const { error } = await db
    .from(table)
    .update({ account_id: target.id })
    .in('account_id', sourceIds)
    .select('id', { count: 'exact', head: true });
  if (error && !error.message.includes('does not exist')) {
    throw new Error(`${table}: reassignment failed — ${error.message}. NOTHING has been deleted; resolve manually.`);
  }
  if (!error) console.log(`  ${table}: moved`);
}

console.log('moving memberships…');
const viewerRole = await must(
  db.from('organization_roles').select('id').is('account_id', null).eq('name', FOLDED_ROLE_NAME).limit(1)
);
const roleId = viewerRole[0]?.id ?? null;
for (const m of members) {
  // Membership identity is immutable by trigger design, so the move is a
  // delete + insert, executed as service_role. The user keeps their login.
  const { error: delError } = await db
    .from('account_members')
    .delete()
    .eq('account_id', m.account_id)
    .eq('user_id', m.user_id);
  if (delError) throw new Error(`membership delete failed for ${m.user_id}: ${delError.message}`);
  const { error: insError } = await db.from('account_members').insert({
    account_id: target.id,
    user_id: m.user_id,
    membership_role: 'member',
    role_id: roleId,
  });
  if (insError) throw new Error(`membership insert failed for ${m.user_id}: ${insError.message}`);
  console.log(`  moved ${m.user_id} -> ${target.name} as member (${FOLDED_ROLE_NAME})`);
}

console.log('removing vacated organizations…');
for (const s of sources) {
  const { error } = await db.from('accounts').delete().eq('id', s.id);
  if (error) {
    console.error(`  ${s.name}: delete failed — ${error.message}`);
    console.error('  Remaining references (e.g. audit_log) restrict deletion.');
    console.error('  The org is empty and harmless; remove manually or leave suspended.');
  } else {
    console.log(`  ${s.name}: removed`);
  }
}

// ---------- verification ----------
console.log('\nverification:');
const remaining = await must(db.from('accounts').select('id, name'));
console.log(`  organizations now: ${remaining.map((a) => a.name).join(', ')}`);
let leftover = 0;
for (const table of TENANT_TABLES) {
  const { count } = await db
    .from(table)
    .select('id', { count: 'exact', head: true })
    .in('account_id', sourceIds);
  leftover += count ?? 0;
}
console.log(`  tenant rows still in source orgs: ${leftover}`);
console.log(leftover === 0 ? 'FOLD COMPLETE' : 'FOLD INCOMPLETE — investigate before proceeding');
process.exit(leftover === 0 ? 0 : 1);
