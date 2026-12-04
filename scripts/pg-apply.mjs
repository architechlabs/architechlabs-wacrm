#!/usr/bin/env node
/**
 * Applies a range of supabase/migrations/*.sql files to a Postgres database
 * over a direct pg connection (transaction pooler, port 6543).
 *
 * Usage:
 *   node scripts/pg-apply.mjs <range> [--set key=value ...]
 *
 *   range   e.g. "001-059", "064", "060-076" — matched against the numeric
 *           migration filename prefix.
 *   --set   session GUC applied in the same batch as each migration, for the
 *           approval gates: app.rbac.backfill_approved / app.rbac.lockdown_approved
 *
 * Connection string comes from the PG_APPLY_DB_URL environment variable:
 *   postgresql://postgres.<ref>:<password>@<pooler-host>:6543/postgres
 *
 * Stops on the first failing file and exits non-zero — never continues past
 * an error, so a partial failure leaves a known, ordered state.
 */
import postgres from "postgres";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = join(root, "supabase", "migrations");

const args = process.argv.slice(2);
const range = args[0];
if (!range || !/^\d{3}(-\d{3})?$/.test(range)) {
  console.error("Usage: node scripts/pg-apply.mjs <NNN|NNN-NNN> [--set key=value ...]");
  process.exit(2);
}
const [lo, hi] = range.includes("-") ? range.split("-").map(Number) : [Number(range), Number(range)];

const sets = {};
for (let i = 1; i < args.length; i++) {
  if (args[i] === "--set" && args[i + 1]) {
    const eq = args[i + 1].indexOf("=");
    sets[args[i + 1].slice(0, eq)] = args[i + 1].slice(eq + 1);
    i++;
  }
}

const url = process.env.PG_APPLY_DB_URL;
if (!url) {
  console.error("PG_APPLY_DB_URL is not set");
  process.exit(2);
}

const files = readdirSync(migrationsDir)
  .filter((f) => /^\d{3}_.*\.sql$/.test(f))
  .sort()
  .filter((f) => {
    const n = Number(f.slice(0, 3));
    return n >= lo && n <= hi;
  });

if (!files.length) {
  console.error(`No migration files matched range ${range}`);
  process.exit(2);
}

const sql = postgres(url, { max: 1, prepare: false, idle_timeout: 5, connect_timeout: 10 });

const setPrefix = Object.entries(sets)
  .map(([k, v]) => `SET ${k} = '${v.replace(/'/g, "''")}';`)
  .join("\n");

let applied = 0;
try {
  for (const f of files) {
    const body = readFileSync(join(migrationsDir, f), "utf8");
    const batch = setPrefix ? `${setPrefix}\n${body}` : body;
    const t0 = Date.now();
    try {
      await sql.unsafe(batch);
      console.log(`OK   ${f}  (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      applied++;
    } catch (e) {
      console.error(`FAIL ${f}: ${e.message}`);
      process.exit(1);
    }
  }
} finally {
  await sql.end();
}
console.log(`applied ${applied}/${files.length} migration(s) in range ${range}`);
