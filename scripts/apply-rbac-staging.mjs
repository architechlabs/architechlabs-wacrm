// Applies ALL migrations (001–073) IN ORDER to a FRESH, EMPTY staging
// Supabase project via the Management API. Hard guard: refuses the
// production ref. Use this only on a throwaway/staging project — it does
// not record rows in supabase_migrations, so it is not a substitute for
// `supabase db push` in a managed pipeline.
//
// Usage:
//   node scripts/apply-rbac-staging.mjs <staging-project-ref>
//
// Requires SUPABASE_ACCESS_TOKEN (env or .env.local) — the Management API
// token is account-level, so the same token works for the staging project.
//
// On a FRESH staging project the backfill/lockdown approval gates pass
// automatically because `profiles` is empty; no GUCs are needed.

import fs from 'node:fs';
import path from 'node:path';

const PRODUCTION_REF = 'nthvtmzvmjiowvjgitmv';
const projectRef = process.argv[2];

if (!projectRef) {
  console.error('Usage: node scripts/apply-rbac-staging.mjs <staging-project-ref>');
  process.exit(1);
}
if (projectRef === PRODUCTION_REF) {
  console.error('REFUSING: that is the PRODUCTION project ref. Use a staging project.');
  process.exit(1);
}

let token = process.env.SUPABASE_ACCESS_TOKEN ?? '';
if (!token) {
  for (const line of fs.readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^SUPABASE_ACCESS_TOKEN=(.*)$/);
    if (m) token = m[1].trim();
  }
}
if (!token) throw new Error('SUPABASE_ACCESS_TOKEN required');

const migrationsDir = path.join('supabase', 'migrations');
const files = fs
  .readdirSync(migrationsDir)
  .filter((f) => /^\d{3}_.*\.sql$/.test(f))
  .sort();

// Operator-maintained chain guard: update both values whenever migrations are
// added. The hard expectation protects against applying a partial checkout —
// a missing migration file mid-chain would silently corrupt the rehearsal.
if (files.length !== 86 || !files[files.length - 1].startsWith('087_')) {
  console.error(`Expected 86 migrations ending at 087, found ${files.length}.`);
  process.exit(1);
}

async function run(label, query) {
  const res = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/database/query`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query }),
    }
  );
  const body = await res.text();
  if (!res.ok) {
    console.error(`\nFAILED at ${label}:`);
    console.error(body.slice(0, 3000));
    process.exit(1);
  }
  console.log(`OK  ${label}`);
}

for (const file of files) {
  await run(file, fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
}

// Schema assertions — must return ok=true or the chain is incomplete.
await run(
  'ci/verify-schema.sql',
  fs.readFileSync(path.join('supabase', 'ci', 'verify-schema.sql'), 'utf8')
);

console.log('\nAll RBAC migrations applied to staging project', projectRef);
console.log('Next: point .env.local at this project and run `npm run dev`.');
