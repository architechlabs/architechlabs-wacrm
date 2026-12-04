#!/usr/bin/env node
/**
 * Logical data backup: exports every row of every public table (plus
 * auth.users / auth.identities) to JSON files in backups/<label>-<ts>/.
 *
 * The schema itself is NOT dumped because it is fully reconstructable from
 * supabase/migrations/*.sql — restore path is: apply migrations to a fresh
 * database, then re-import these rows (the same pipeline the RBAC staging
 * rehearsal uses end-to-end).
 *
 * Usage:
 *   PG_BACKUP_DB_URL=<pooler-url> node scripts/backup-pg-data.mjs <label>
 *
 * Writes backups/<label>-<timestamp>/ with one <schema>.<table>.json per
 * table plus a manifest.json of row counts. Never writes to the database.
 */
import postgres from "postgres";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const label = process.argv[2] || "backup";
const url = process.env.PG_BACKUP_DB_URL;
if (!url) {
  console.error("PG_BACKUP_DB_URL is not set");
  process.exit(2);
}

const sql = postgres(url, { max: 1, prepare: false, idle_timeout: 10, connect_timeout: 15 });

const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = join(root, "backups", `${label}-${ts}`);
mkdirSync(outDir, { recursive: true });

const manifest = { created_at: new Date().toISOString(), label, tables: {} };

async function exportTable(schema, table) {
  const rows = await sql.unsafe(`SELECT * FROM "${schema}"."${table}"`);
  const file = join(outDir, `${schema}.${table}.json`);
  writeFileSync(file, JSON.stringify(rows, null, 1));
  manifest.tables[`${schema}.${table}`] = rows.length;
  console.log(`  ${schema}.${table}: ${rows.length} rows`);
}

try {
  const tables = await sql`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
  console.log(`exporting ${tables.length} public tables + auth users…`);
  for (const t of tables) await exportTable("public", t.tablename);
  for (const t of ["users", "identities"]) {
    try {
      await exportTable("auth", t);
    } catch (e) {
      console.log(`  auth.${t}: skipped (${e.message.slice(0, 80)})`);
    }
  }
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`\nbackup written to ${outDir}`);
} finally {
  await sql.end();
}
