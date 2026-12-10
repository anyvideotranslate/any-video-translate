import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { createDatabasePool } from "../src/pool.ts";
import { SyntheticClient, config } from "./fixtures/pool-client.mjs";

const adminDisconnect = () => Object.assign(
  new Error("terminating connection due to administrator command"), { code: "57P01" });

test("the real pg idle-client event throws without the new listener", async () => {
  const pool = new pg.Pool(config);
  const client = await pool.connect();
  client.release();
  const error = adminDisconnect();
  assert.throws(() => client.emit("error", error), value => value === error);
  assert.equal(pool.totalCount, 0);
  await pool.end();
});

test("a separate Node process survives the real idle-client failure and opens a replacement", () => {
  const poolModule = new URL("../src/pool.ts", import.meta.url).href;
  const fixture = new URL("./fixtures/pool-client.mjs", import.meta.url).href;
  const child = spawnSync(process.execPath, [
    ...process.execArgv.filter(arg => arg !== "--test"),
    "--input-type=module", "-e", `
      import { createDatabasePool } from ${JSON.stringify(poolModule)};
      import { config } from ${JSON.stringify(fixture)};
      const pool = createDatabasePool(config);
      const old = await pool.connect();
      old.release();
      old.emit("error", Object.assign(new Error("terminating connection due to administrator command"), {code:"57P01"}));
      if (pool.totalCount !== 0) throw new Error("failed connection retained");
      const replacement = await pool.connect();
      if (replacement === old) throw new Error("failed connection reused");
      replacement.release();
      await pool.query("SELECT 1");
      await pool.end();
      console.log("API_PROCESS_SURVIVED");
    `,
  ], { encoding: "utf8", timeout: 15_000 });
  assert.equal(child.error, undefined);
  assert.equal(child.signal, null);
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /API_PROCESS_SURVIVED/);
  const record = child.stderr.split("\n").filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).find(record => record?.event === "database_pool_idle_error");
  assert.equal(record?.code, "57P01");
});

test("repeated idle failures remove clients and later queries use fresh connections", async t => {
  const records = [];
  t.mock.method(console, "error", value => records.push(JSON.parse(value)));
  const pool = createDatabasePool(config);
  t.after(() => pool.end());
  for (let i = 0; i < 3; i++) {
    const client = await pool.connect();
    client.release();
    assert.doesNotThrow(() => client.emit("error", adminDisconnect()));
    assert.equal(pool.totalCount, 0);
    assert.equal(pool.idleCount, 0);
    assert.equal(client._ending, true);
    assert.deepEqual((await pool.query("SELECT 1")).rows, [{ ok: 1 }]);
  }
  assert.equal(records.length, 3);
});

test("active SQL failures still reject and are never automatically replayed", async t => {
  const records = [];
  t.mock.method(console, "error", value => records.push(value));
  const pool = createDatabasePool(config);
  t.after(() => pool.end());
  const client = await pool.connect();
  const error = Object.assign(new Error("synthetic statement failure"), { code: "23505" });
  client.queryError = error;
  client.release();
  const before = SyntheticClient.queries.length;
  await assert.rejects(pool.query("SYNTHETIC_FAILED_WRITE"), value => value === error);
  assert.equal(SyntheticClient.queries.length, before + 1);
  assert.equal(records.length, 0);
  assert.deepEqual((await pool.query("SELECT 1")).rows, [{ ok: 1 }]);
});

test("a connection failure during an active query rejects instead of reporting success", async t => {
  t.mock.method(console, "error", () => {});
  const pool = createDatabasePool(config);
  t.after(() => pool.end());
  const client = await pool.connect();
  const error = Object.assign(new Error("synthetic socket failure"), { code: "ECONNRESET" });
  client.connectionError = error;
  client.release();
  const before = SyntheticClient.queries.length;
  await assert.rejects(pool.query("SYNTHETIC_ACTIVE_WRITE"), value => value === error);
  assert.equal(SyntheticClient.queries.length, before + 1);
  assert.deepEqual((await pool.query("SELECT 1")).rows, [{ ok: 1 }]);
});

test("diagnostics never serialize credentials, arbitrary error details or the attached client", async t => {
  const logs = [];
  t.mock.method(console, "error", value => logs.push(value));
  const pool = createDatabasePool(config);
  t.after(() => pool.end());
  const client = await pool.connect();
  client.release();
  const error = Object.assign(new Error("private-message-sentinel"), {
    code: "ECONNRESET", detail: "private-statement-sentinel",
  });
  client.emit("error", error);
  assert.equal(error.client, client, "exercise pg's credential-bearing client attachment");
  assert.equal(JSON.parse(logs[0]).code, "ECONNRESET");
  for (const sentinel of ["private-client-sentinel", "private-message-sentinel", "private-statement-sentinel"]) {
    assert.ok(!logs[0].includes(sentinel));
  }
});

test("a diagnostic logger failure cannot throw out of the pool error listener", async t => {
  t.mock.method(console, "error", () => { throw new Error("synthetic logging failure"); });
  const writes = [];
  t.mock.method(process.stderr, "write", value => { writes.push(value); return true; });
  const pool = createDatabasePool(config);
  t.after(() => pool.end());
  const client = await pool.connect();
  client.release();
  assert.doesNotThrow(() => client.emit("error", adminDisconnect()));
  assert.equal(writes.length, 1);
  assert.match(writes[0], /diagnostic logging failed/);
  assert.deepEqual((await pool.query("SELECT 1")).rows, [{ ok: 1 }]);
});
