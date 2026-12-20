#!/usr/bin/env node
/**
 * Guarded PostgreSQL migration runner for Supabase staging & production.
 *
 * Safeguards:
 * 1. Destructive-SQL guard: hard-stops if any pending migration contains
 *    DROP, TRUNCATE, or DELETE (outside SQL comments).
 * 2. RLS guard: every CREATE TABLE in a pending migration must also have
 *    ALTER TABLE ... ENABLE ROW LEVEL SECURITY in the same migration file.
 * 3. Baseline support: if 0000_baseline_schema.sql has not yet been recorded
 *    and public.website_prices already exists, marks 0000 as baselined without
 *    re-running CREATE TABLE.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(path.resolve(process.cwd(), "lib/db/package.json"));
const { Client } = require("pg");

const MIGRATIONS_DIR = path.resolve(process.cwd(), "lib/db/cloud-migrations");
const BASELINE_FILE = "0000_baseline_schema.sql";

function stripSqlComments(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ");
}

function assertSafeMigration(filename, sql) {
  const cleaned = stripSqlComments(sql);
  // Allow "ON DELETE cascade/no action/set null/restrict" inside FK definitions,
  // while hard-blocking any DROP, TRUNCATE, or DELETE FROM statement.
  const withoutOnDelete = cleaned.replace(/\bON\s+DELETE\b/gi, "ON_DEL");
  const destructive = withoutOnDelete.match(/\b(DROP|TRUNCATE|DELETE)\b/i);
  if (destructive) {
    throw new Error(
      `BLOCKED destructive SQL keyword "${destructive[0].toUpperCase()}" in ${filename}. ` +
      `Remove DROP/TRUNCATE/DELETE or run destructive changes manually with explicit approval.`
    );
  }

  const createdTables = [...cleaned.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?)/gi)]
    .map((m) => m[1].toLowerCase());

  for (const table of createdTables) {
    const rlsPattern = new RegExp(
      `ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:"?public"?\\.)?"?${table}"?\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`,
      "i",
    );
    if (!rlsPattern.test(cleaned)) {
      throw new Error(
        `BLOCKED migration ${filename}: table "${table}" is missing "ALTER TABLE ... ENABLE ROW LEVEL SECURITY".`
      );
    }
  }
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run migrations.");
  }
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  // Validate ALL migration files before connecting to the database.
  const migrations = files.map((filename) => {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, filename), "utf8");
    assertSafeMigration(filename, sql);
    const sha256 = crypto.createHash("sha256").update(sql).digest("hex");
    return { filename, sql, sha256 };
  });

  if (process.argv.includes("--check-only")) {
    console.log(`Validated ${migrations.length} migration(s) — zero destructive SQL, RLS verified.`);
    return;
  }

  const client = new Client({
    connectionString: databaseUrl,
    ssl: databaseUrl.includes("localhost") || databaseUrl.includes("127.0.0.1")
      ? false
      : { rejectUnauthorized: false },
  });

  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS "public"."avt_schema_migrations" (
        "filename" text PRIMARY KEY NOT NULL,
        "sha256" text NOT NULL,
        "applied_at" timestamp with time zone DEFAULT now() NOT NULL
      );
      ALTER TABLE "public"."avt_schema_migrations" ENABLE ROW LEVEL SECURITY;
    `);

    const appliedRes = await client.query(`SELECT filename, sha256 FROM "public"."avt_schema_migrations"`);
    const applied = new Map(appliedRes.rows.map((r) => [r.filename, r.sha256]));

    // Baseline check for databases whose initial 33 tables were created manually.
    if (!applied.has(BASELINE_FILE)) {
      const existsRes = await client.query(
        `SELECT to_regclass('public.website_prices') AS rel`,
      );
      if (existsRes.rows[0]?.rel) {
        const baseline = migrations.find((m) => m.filename === BASELINE_FILE);
        if (baseline) {
          await client.query(
            `INSERT INTO "public"."avt_schema_migrations" (filename, sha256) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [baseline.filename, baseline.sha256],
          );
          applied.set(baseline.filename, baseline.sha256);
          console.log(`Baselined existing schema as ${baseline.filename}.`);
        }
      }
    }

    let appliedCount = 0;
    for (const m of migrations) {
      if (applied.has(m.filename)) {
        if (applied.get(m.filename) !== m.sha256) {
          throw new Error(`Checksum mismatch for already-applied migration ${m.filename}. Never edit applied migrations.`);
        }
        continue;
      }
      console.log(`Applying migration ${m.filename}...`);
      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query(
          `INSERT INTO "public"."avt_schema_migrations" (filename, sha256) VALUES ($1, $2)`,
          [m.filename, m.sha256],
        );
        await client.query("COMMIT");
        appliedCount++;
        console.log(`Applied ${m.filename}.`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    console.log(`Migrations complete (${appliedCount} applied, ${applied.size} previously applied).`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
