import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPublished } from "./postpublish-check.mjs";

const origin = "https://published.example.test";
const now = Date.parse("2026-10-06T12:00:00Z");
const id = "a".repeat(32);
const ready = { status: "ok", ffmpeg_installed: true, durable_storage: true, api_keys: { speech: true } };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

function fixture({ info = {}, timestamp = now, androidApiBase = `${origin}/api/translation`, replies } = {}) {
  const calls = [];
  const logs = [];
  const queue = replies ?? [
    json(ready), json({ token: "avtguest.synthetic" }),
    json({ upload_id: id }), json({ cancelled: true }),
  ];
  return {
    calls, logs,
    run: () => checkPublished({
      now, androidApiBase,
      snapshot: {
        fetchedAt: new Date(timestamp).toISOString(),
        deployment: {
          success: true, isDeployed: true, primaryUrl: origin,
          deploymentType: "vm", visibility: "public", hasSuccessfulBuild: true,
          ...info,
        },
      },
      log: message => logs.push(message),
      fetchImpl: async (url, options) => {
        calls.push({ url, ...options });
        assert.ok(queue.length, `unexpected request ${url}`);
        const reply = queue.shift();
        if (reply instanceof Error) throw reply;
        return reply;
      },
    }),
  };
}

test("success checks metadata, anonymous health, reusable guest reservation and cancellation only", async () => {
  const f = fixture();
  await f.run();
  assert.deepEqual(f.calls.map(c => [c.method, new URL(c.url).pathname]), [
    ["GET", "/api/translation/health"], ["POST", "/api/guest/session"],
    ["POST", "/api/translation/upload-intents"], ["DELETE", `/api/translation/upload-intents/${id}`],
  ]);
  assert.deepEqual(f.calls[0].headers, {});
  assert.equal(f.calls[0].body, undefined);
  assert.equal(f.calls[2].body, undefined);
  assert.equal(JSON.parse(f.calls[1].body).deviceId, "avt-postpublish-smoke-v1");
  assert.deepEqual(f.calls[2].headers, { "x-guest-token": "avtguest.synthetic" });
  for (const call of f.calls) {
    assert.equal(call.redirect, "manual");
    assert.equal(call.credentials, "omit");
    assert.equal(call.cache, "no-store");
    assert.ok(call.signal instanceof AbortSignal);
  }
  assert.doesNotMatch(f.logs.join("\n"), /avtguest\.synthetic/);
});

for (const [label, info, expected] of [
  ["private", { visibility: "private" }, /Visibility mismatch/],
  ["password", { visibility: "password" }, /Visibility mismatch/],
  ["autoscale", { deploymentType: "autoscale" }, /Stateful target mismatch/],
  ["static", { deploymentType: "static" }, /Stateful target mismatch/],
  ["unknown target", { deploymentType: "" }, /Stateful target mismatch/],
  ["failed build", { hasSuccessfulBuild: false }, /not successful/],
]) {
  test(`${label} metadata fails even when health returns 200, without reserving`, async () => {
    const f = fixture({ info });
    await assert.rejects(f.run(), /failed before reservation/);
    assert.equal(f.calls.length, 1);
    assert.match(f.logs.join("\n"), expected);
  });
}

test("all settings mismatches and HTTP failure are reported together", async () => {
  const f = fixture({ info: { visibility: "private", deploymentType: "autoscale" }, replies: [json({}, 502)] });
  await assert.rejects(f.run());
  assert.match(f.logs.join("\n"), /Visibility mismatch/);
  assert.match(f.logs.join("\n"), /Stateful target mismatch/);
  assert.match(f.logs.join("\n"), /HTTP 502/);
});

test("Android profile mismatch prevents reservation", async () => {
  const f = fixture({ androidApiBase: "https://old.example.test/api/translation" });
  await assert.rejects(f.run());
  assert.equal(f.calls.length, 1);
  assert.match(f.logs.join("\n"), /Android standalone-test API base/);
});

for (const [label, overrides, expected] of [
  ["stale", { timestamp: now - 16 * 60000 }, /stale/],
  ["future", { timestamp: now + 120000 }, /stale/],
  ["unavailable", { info: { success: false } }, /unavailable/],
  ["not published", { info: { isDeployed: false } }, /No active/],
  ["development URL", { info: { primaryUrl: "https://workspace.replit.dev" } }, /published HTTPS/],
  ["HTTP URL", { info: { primaryUrl: "http://published.example.test" } }, /published HTTPS/],
  ["URL with token", { info: { primaryUrl: "https://published.example.test/?token=secret" } }, /published HTTPS/],
]) {
  test(`${label} metadata fails before any HTTP requests`, async () => {
    const f = fixture(overrides);
    await assert.rejects(f.run(), expected);
    assert.equal(f.calls.length, 0);
  });
}

for (const status of [301, 302, 307, 308]) {
  test(`HTTP ${status} protection redirect is rejected and query secrets are not logged`, async () => {
    const f = fixture({ replies: [new Response(null, { status, headers: { location: "https://replit.com/__replshield?token=do-not-log" } })] });
    await assert.rejects(f.run());
    assert.equal(f.calls.length, 1);
    assert.match(f.logs.join("\n"), new RegExp(`HTTP ${status} redirect`));
    assert.doesNotMatch(f.logs.join("\n"), /do-not-log/);
  });
}

for (const status of [401, 403, 404, 429, 502, 503]) {
  test(`health HTTP ${status} fails without guest or upload requests`, async () => {
    const f = fixture({ replies: [json({}, status)] });
    await assert.rejects(f.run());
    assert.equal(f.calls.length, 1);
    assert.match(f.logs.join("\n"), new RegExp(`${status}`));
  });
}

for (const [label, reply, expected] of [
  ["HTML login page", new Response("<html>Login</html>"), /API JSON/],
  ["worker not ready", json({ ...ready, status: "starting" }), /readiness/],
  ["missing FFmpeg", json({ ...ready, ffmpeg_installed: false }), /FFmpeg/],
  ["storage unavailable", json({ ...ready, durable_storage: false }), /storage/],
  ["missing provider key", json({ ...ready, api_keys: { speech: false } }), /configuration/],
  ["empty provider flags", json({ ...ready, api_keys: {} }), /configuration/],
  ["network timeout", new Error("synthetic timeout"), /timeout/],
]) {
  test(`${label} is not a health pass`, async () => {
    const f = fixture({ replies: [reply] });
    await assert.rejects(f.run());
    assert.match(f.logs.join("\n"), expected);
    assert.equal(f.calls.length, 1);
  });
}

test("session failure never attempts reservation", async () => {
  const f = fixture({ replies: [json(ready), json({}, 503)] });
  await assert.rejects(f.run(), /503/);
  assert.equal(f.calls.length, 2);
});

test("reservation failure does not invoke jobs or attempt cancellation with unknown ID", async () => {
  const f = fixture({ replies: [json(ready), json({ token: "avtguest.synthetic" }), json({}, 429)] });
  await assert.rejects(f.run(), /Trial admission limit/);
  assert.equal(f.calls.length, 3);
});

test("malformed upload ID cannot inject a job path", async () => {
  const f = fixture({ replies: [json(ready), json({ token: "avtguest.synthetic" }), json({ upload_id: "../jobs" })] });
  await assert.rejects(f.run(), /invalid upload_id/);
  assert.equal(f.calls.length, 3);
});

for (const reply of [json({}, 404), json({ cancelled: false, completed: true }), new Error("lost connection")]) {
  test("failed cancellation reports unused reservation and worker continuity", async () => {
    const f = fixture({ replies: [json(ready), json({ token: "avtguest.synthetic" }), json({ upload_id: id }), reply] });
    await assert.rejects(f.run(), new RegExp(`Reservation ${id}.*may remain.*worker continuity`));
    assert.equal(f.calls.length, 4);
  });
}
