import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { StartupState, startupGate, initializeUntilReady, cpuInformation } from "../src/lib/startup-state.ts";

test("liveness works immediately; every public operation stays 503 until fully ready", async () => {
  const state = new StartupState();
  const app = express();
  app.get("/api/healthz", (_req, res) => res.json({ status: "ok", ready: state.ready }));
  app.use("/api", startupGate(state));
  let handled = 0;
  app.use("/api", (_req, res) => { handled++; res.json({ accepted: true }); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const phase of ["cold", "database ready only"]) {
      if (phase === "database ready only") state.databaseReady = true;
      const health = await fetch(base + "/api/healthz");
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { status: "ok", ready: false });
      for (const [path, method] of [
        ["/api/translation/jobs", "POST"], ["/api/translation/health", "GET"],
        ["/api/web/quote", "POST"], ["/api/credits", "GET"],
        ["/api/account", "DELETE"], ["/api/account", "PATCH"],
        ["/api/internal/billing/worker-start", "POST"], ["/api/internal/billing/reserve", "POST"],
        ["/api/admin", "POST"], ["/api/guest/session", "POST"],
      ]) {
        const r = await fetch(base + path, { method });
        assert.equal(r.status, 503, `${phase}: ${method} ${path}`);
        assert.equal(r.headers.get("retry-after"), "5");
        assert.equal(r.headers.get("cache-control"), "no-store");
        assert.deepEqual(await r.json(), { error: "starting, retry shortly" });
      }
    }
    assert.equal(handled, 0);
    state.complete(state.revision);
    assert.equal((await fetch(base + "/api/web/quote", { method: "POST" })).status, 200);
    state.invalidate();
    assert.equal((await fetch(base + "/api/credits")).status, 503);
    assert.equal((await fetch(base + "/api/healthz")).status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test("exact failures are reported and initialization keeps retrying; never ready in between", async () => {
  const state = new StartupState();
  const errors = [], pauses = [];
  let tries = 0;
  await initializeUntilReady(state, async () => {
    assert.equal(state.ready, false);
    tries++;
    if (tries <= 2) throw new Error(`failure-${tries}`);
    state.databaseReady = true;
  }, (error, attempt) => errors.push([error.message, attempt]), async ms => {
    assert.equal(state.ready, false);
    assert.equal(state.databaseReady, false);
    pauses.push(ms);
  });
  assert.deepEqual(errors, [["failure-1", 1], ["failure-2", 2]]);
  assert.deepEqual(pauses, [2000, 4000]);
  assert.equal(state.ready, true);
});

test("worker changes during startup prevent a stale ready declaration", async () => {
  const state = new StartupState();
  state.databaseReady = true;
  const revision = state.revision;
  state.invalidate();
  state.databaseReady = true;
  assert.throws(() => state.complete(revision), /Worker changed/);
  assert.equal(state.ready, false);
});

test("CPU evidence distinguishes available threads from quota", () => {
  const evidence = cpuInformation();
  assert.ok(evidence.cpuCount > 0);
  assert.ok(evidence.availableCpuThreads > 0);
  assert.ok(evidence.quotaVcpus === null || evidence.quotaVcpus > 0);
});
