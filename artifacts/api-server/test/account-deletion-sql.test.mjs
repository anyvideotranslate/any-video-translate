import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import { pool } from "@workspace/db";

after(() => pool.end());

test("deletion transitions infer PostgreSQL parameters and mark the final timestamp", async () => {
  const schema = process.env.PREPUBLISH_DB_SCHEMA;
  assert.match(schema ?? "", /^avt_prepublish_\d+_\d+$/);
  const source = await readFile(
    new URL("../src/lib/account-deletion.ts", import.meta.url), "utf8",
  );
  const statement = source.match(/`(UPDATE account_deletion_state[\s\S]*?)`/);
  assert.ok(statement, "The actual deletion transition SQL must be tested");
  const client = await pool.connect();
  let prepared = false;
  try {
    const current = await client.query("SELECT current_schema() AS schema");
    assert.equal(current.rows[0].schema, schema, "Never write to the real billing schema");
    await client.query("BEGIN");
    const owner = `sql-check-${randomUUID()}`;
    await client.query(
      "INSERT INTO account_deletion_state (user_id, status) VALUES ($1, 'deleting')",
      [owner],
    );
    // No explicit parameter types: reproduce node-postgres inference rather
    // than hiding conflicting varchar/text casts behind a typed PREPARE.
    await client.query(`PREPARE avt_deletion_transition AS ${statement[1]}`);
    prepared = true;
    const stages = ["deleting", "media_purged", "revenuecat_deleted", "clerk_deleted", "deleted"];
    for (let index = 1; index < stages.length; index += 1) {
      await client.query(
        `EXECUTE avt_deletion_transition('${owner}', '${stages[index]}', '${stages[index - 1]}')`,
      );
    }
    const result = await client.query(
      "SELECT status, deleted_at FROM account_deletion_state WHERE user_id = $1", [owner],
    );
    assert.equal(result.rows[0].status, "deleted");
    assert.ok(result.rows[0].deleted_at);
  } finally {
    await client.query("ROLLBACK");
    if (prepared) await client.query("DEALLOCATE avt_deletion_transition");
    client.release();
  }
});