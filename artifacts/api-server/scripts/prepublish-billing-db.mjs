import assert from "node:assert/strict";
import { pool } from "@workspace/db";

const schema = process.env.PREPUBLISH_DB_SCHEMA ?? "";
if (!/^avt_prepublish_[0-9]+_[0-9]+$/.test(schema)) {
  throw new Error("Refusing to use a non-ephemeral prepublish database schema.");
}

const qualifiedSchema = `"${schema}"`;
const billingTables = [
  "translation_credit_reservations",
  "translation_starter_grants",
  "translation_billing_worker",
  "account_deletion_state",
  "translation_credit_settings",
  "website_prices",
  "translation_promo_grants",
  "minute_history_references",
  "trial_limit_settings",
  "trial_daily_usage",
  "trial_preparation_admissions",
  "trial_cost_reservations",
  "trial_limit_alerts",
  "provider_alert_settings",
  "provider_incidents",
];

try {
  switch (process.argv[2]) {
    case "snapshot-worker": {
      const result = await pool.query(
        `SELECT generation, worker_started_at::text
         FROM public.translation_billing_worker
         WHERE worker_name = 'translation'`,
      );
      process.stdout.write(JSON.stringify(result.rows[0] ?? null));
      break;
    }
    case "create-schema": {
      await pool.query("BEGIN");
      try {
        await pool.query(`CREATE SCHEMA ${qualifiedSchema}`);
        for (const table of billingTables) {
          await pool.query(
            `CREATE TABLE ${qualifiedSchema}."${table}"
             (LIKE public."${table}" INCLUDING ALL)`,
          );
        }
        await pool.query("COMMIT");
      } catch (error) {
        await pool.query("ROLLBACK");
        throw error;
      }
      break;
    }
    case "verify-search-path": {
      const result = await pool.query(
        "SELECT current_schema() AS schema, current_setting('search_path') AS search_path",
      );
      assert.equal(result.rows[0]?.schema, schema, "Node pg did not honor PGOPTIONS search_path");
      assert.equal(
        result.rows[0]?.search_path,
        schema,
        "Temporary API search_path must not fall back to public",
      );
      break;
    }
    case "drop-schema":
      await pool.query(`DROP SCHEMA IF EXISTS ${qualifiedSchema} CASCADE`);
      break;
    case "assert-worker-unchanged": {
      const expected = process.env.PREPUBLISH_EXPECTED_WORKER;
      if (expected === undefined) throw new Error("Expected public worker snapshot is missing.");
      const result = await pool.query(
        `SELECT generation, worker_started_at::text
         FROM public.translation_billing_worker
         WHERE worker_name = 'translation'`,
      );
      assert.deepEqual(result.rows[0] ?? null, JSON.parse(expected), "Prepublish changed the real worker generation.");
      break;
    }
    default:
      throw new Error("Choose a supported prepublish DB helper action.");
  }
} finally {
  await pool.end();
}