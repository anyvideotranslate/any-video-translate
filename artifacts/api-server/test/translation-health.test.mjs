import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createServer } from "node:http";
import express from "express";

let upstreamCalls = [];
let admissions = 0;
let backend;
let server;
let base;
let workerStatus = 200;

mock.module("@clerk/express", { namedExports: { getAuth: () => ({ userId: null }) } });
mock.module("../src/lib/logger.ts", { namedExports: { logger: { error() {} } } });
mock.module("../src/lib/translation-priority.ts", {
  namedExports: { translationPriority: async () => { throw new Error("Public health must not query paid providers"); } },
});
mock.module("../src/lib/guest-access.ts", { namedExports: { isGuestIdentity: () => false } });
mock.module("../src/lib/translation-test-quota.ts", {
  namedExports: {
    reserveTranslationTestAdmission: async () => { admissions++; return "synthetic-day"; },
    releaseTranslationTestAdmission: async () => {},
    secondsUntilNextUtcDay: () => 1,
    hasTrialTesterAccess: async()=>{throw Error("Health cannot inspect testers");},
    trialDevice: async()=>{throw Error("Health cannot inspect devices");},
  },
});

const { translationProxy } = await import("../src/routes/translation-proxy.ts");

before(async () => {
  backend = createServer((req, res) => {
    upstreamCalls.push({ url: req.url, headers: req.headers });
    res.writeHead(workerStatus, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", ffmpeg_installed: true }));
  });
  await new Promise(resolve => backend.listen(0, "127.0.0.1", resolve));
  process.env.TRANSLATION_BACKEND_URL = `http://127.0.0.1:${backend.address().port}`;
  // A public read-only health probe must not need the gateway secret.
  delete process.env.SESSION_SECRET;
  const app = express();
  app.use("/api/translation", translationProxy);
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => backend.close(resolve))]);
});

test("anonymous GET health reaches worker without quotas, identity, credentials or gateway secret", async () => {
  const response = await fetch(`${base}/api/translation/health`, {
    headers: { authorization: "Bearer synthetic", cookie: "synthetic=secret" },
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(admissions, 0);
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].url, "/health");
  assert.equal(upstreamCalls[0].headers.authorization, "");
  assert.equal(upstreamCalls[0].headers.cookie, "");
  assert.equal(upstreamCalls[0].headers["x-translation-user-id"], "");
});

test("health exception does not expose POST, DELETE, encoded paths or private jobs/intents", async () => {
  const beforeCount = upstreamCalls.length;
  for (const [method, path] of [
    ["POST", "/health"], ["DELETE", "/health"], ["GET", "/health/"],
    ["GET", "/%68ealth"], ["POST", "/upload-intents"],
    ["DELETE", `/upload-intents/${"a".repeat(32)}`],
    ["POST", "/jobs"], ["GET", "/jobs"], ["GET", "/jobs/" + "a".repeat(32)],
  ]) {
    const response = await fetch(base + "/api/translation" + path, { method });
    assert.equal(response.status, 401, `${method} ${path}`);
    await response.arrayBuffer();
  }
  assert.equal(upstreamCalls.length, beforeCount);
  assert.equal(admissions, 0);
});

test("unhealthy worker status is not rewritten to 200", async () => {
  workerStatus = 503;
  const response = await fetch(`${base}/api/translation/health`);
  assert.equal(response.status, 503);
  await response.arrayBuffer();
});

test("stopped worker produces a visible 502", async () => {
  await new Promise(resolve => backend.close(resolve));
  const response = await fetch(`${base}/api/translation/health`);
  assert.equal(response.status, 502);
  assert.match((await response.json()).detail, /unavailable/);
});
