import assert from "node:assert/strict";
import { test } from "node:test";
import { Writable } from "node:stream";
import http from "node:http";
import pino from "pino";
import {
  TRANSLATION_BACKEND_STARTUP_TIMEOUT_MS,
  waitForTranslationBackend,
} from "../src/lib/translation-backend-readiness.ts";
import { logger } from "../src/lib/logger.ts";

const healthy = {
  ffmpeg_installed: true,
  api_keys: { speech: true, translation: true },
  worker_generation: "fixture-generation",
  worker_started_at: "123456789",
  durable_storage: true,
  gender_model_ready: true,
  resources_ready: true,
  billing_ready: true,
};

function fixture(probe) {
  let elapsed = 0;
  let attempts = 0;
  const sleeps = [];
  const waiting = [];
  const backend = { exitCode: null, signalCode: null };
  const options = {
    now: () => elapsed,
    sleep: async (ms) => { sleeps.push(ms); elapsed += ms; },
    fetchHealth: async (url, init) => {
      assert.equal(url, "http://127.0.0.1:54321/health");
      assert.ok(init.signal instanceof AbortSignal);
      attempts += 1;
      return probe({ elapsed, attempts, advance: (ms) => { elapsed += ms; }, backend, signal: init.signal });
    },
    onWaiting: (status) => waiting.push(status),
  };
  return {
    backend, options, sleeps, waiting,
    elapsed: () => elapsed,
    attempts: () => attempts,
    run: (overrides = {}) => waitForTranslationBackend(backend, 54321, { ...options, ...overrides }),
  };
}

const response = (status = healthy) => new Response(JSON.stringify(status));

test("a cold worker can become ready after the old 30-attempt window", async () => {
  const f = fixture(({ elapsed }) => {
    if (elapsed < 75_000) throw new Error("connection refused");
    return response();
  });
  assert.deepEqual(await f.run(), {
    generation: healthy.worker_generation,
    startedAt: healthy.worker_started_at,
  });
  assert.equal(f.elapsed(), 75_000);
  assert.equal(f.attempts(), 76);
  assert.deepEqual(f.waiting.map((s) => s.elapsedMs), [15_000, 30_000, 45_000, 60_000]);
  assert.match(f.waiting[0].lastError.message, /connection refused/);
});

test("a fast worker is admitted immediately without an extra sleep", async () => {
  const f = fixture(() => response());
  await f.run();
  assert.equal(f.attempts(), 1);
  assert.equal(f.elapsed(), 0);
});

test("the default deadline is 180 seconds and preserves the last failure", async () => {
  const f = fixture(() => { throw new Error("connection refused"); });
  await assert.rejects(f.run(), (error) => {
    assert.match(error.message, /within 180 seconds.*connection refused/);
    assert.match(error.cause.message, /connection refused/);
    return true;
  });
  assert.equal(TRANSLATION_BACKEND_STARTUP_TIMEOUT_MS, 180_000);
  assert.equal(f.elapsed(), 180_000);
  assert.equal(f.attempts(), 180);
});

test("probe time counts toward the deadline and the final sleep cannot overrun it", async () => {
  const f = fixture(({ advance }) => {
    advance(2000);
    throw new Error("health request timed out");
  });
  await assert.rejects(f.run({ timeoutMs: 8500 }), /within 8.5 seconds/);
  assert.equal(f.elapsed(), 8500);
  assert.deepEqual(f.sleeps, [1000, 1000, 500]);
  assert.equal(f.attempts(), 3);
});

for (const [description, override, message] of [
  ["missing provider credentials", { api_keys: { speech: false } }, /missing: speech/],
  ["missing ffmpeg", { ffmpeg_installed: false }, /missing: ffmpeg\/ffprobe/],
  ["unavailable private storage", { durable_storage: false }, /missing: private translation App Storage bucket/],
  ["unavailable gender model", { gender_model_ready: false }, /loaded and warmed gender model/],
  ["incomplete worker resources", { resources_ready: false }, /worker resources/],
]) {
  test(`${description} still fails immediately instead of retrying`, async () => {
    const f = fixture(() => response({ ...healthy, ...override }));
    await assert.rejects(f.run(), message);
    assert.equal(f.attempts(), 1);
    assert.equal(f.elapsed(), 0);
  });
}

for (const override of [
  { worker_generation: "" },
  { worker_started_at: "not-a-timestamp" },
]) {
  test(`invalid worker identity is never admitted: ${JSON.stringify(override)}`, async () => {
    const f = fixture(() => response({ ...healthy, ...override }));
    await assert.rejects(f.run({ timeoutMs: 3000 }), /did not report a worker generation/);
    assert.equal(f.elapsed(), 3000);
  });
}

test("HTTP failures and malformed JSON can recover before the deadline", async () => {
  const f = fixture(({ attempts }) => {
    if (attempts === 1) return new Response("", { status: 503 });
    if (attempts === 2) return new Response("invalid JSON");
    return response();
  });
  await f.run();
  assert.equal(f.attempts(), 3);
});

test("a healthy response received after the deadline cannot admit the worker", async () => {
  const f = fixture(({ advance }) => { advance(3000); return response(); });
  await assert.rejects(f.run({ timeoutMs: 3000 }), /within 3 seconds/);
});

for (const stopped of [{ exitCode: 1, signalCode: null }, { exitCode: null, signalCode: "SIGTERM" }]) {
  test(`an exited worker fails without probing: ${JSON.stringify(stopped)}`, async () => {
    const f = fixture(() => response());
    Object.assign(f.backend, stopped);
    await assert.rejects(f.run(), /stopped before becoming ready/);
    assert.equal(f.attempts(), 0);
  });
}

test("a worker that exits while waiting is detected on the next poll", async () => {
  const f = fixture(({ backend }) => {
    backend.exitCode = 1;
    throw new Error("connection refused");
  });
  await assert.rejects(f.run(), /stopped before becoming ready/);
  assert.equal(f.attempts(), 1);
});

test("health fetch receives a bounded abort signal", async () => {
  const f = fixture(async ({ signal }) => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(signal.aborted, true);
    throw signal.reason;
  });
  // Only this check uses a real clock to exercise AbortSignal's actual timer.
  await assert.rejects(f.run({ timeoutMs: 10, now: () => performance.now() }), /within 0.01 seconds/);
});

test("the registered production error serializer emits messages, stacks and causes", () => {
  let output = "";
  const stream = new Writable({
    write(chunk, _encoding, callback) { output += chunk.toString(); callback(); },
  });
  const log = pino({ serializers: logger[pino.symbols.serializersSym] }, stream);
  const error = new Error("readiness deadline expired", { cause: new Error("connection refused") });
  log.error({ error }, "Cannot start translation API");
  const record = JSON.parse(output);
  assert.equal(record.error.type, "Error");
  assert.match(record.error.message, /readiness deadline expired/);
  assert.match(record.error.stack, /backend-startup.test.mjs/);
  assert.match(record.error.stack, /connection refused/);
  assert.notDeepEqual(record.error, {});
  log.error({ err: error }, "Existing err convention");
  const existing = JSON.parse(output.trim().split("\n")[1]);
  assert.match(existing.err.message, /readiness deadline expired/);
  assert.match(existing.err.stack, /connection refused/);
});

async function withHealthServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    return await run(server.address().port);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("real local HTTP health recovers from a 503 without any provider calls", async () => {
  let calls = 0;
  await withHealthServer((req, res) => {
    assert.equal(req.url, "/health");
    assert.equal(req.method, "GET");
    calls += 1;
    if (calls === 1) {
      res.writeHead(503);
      res.end();
    } else {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(healthy));
    }
  }, async (port) => {
    const identity = await waitForTranslationBackend(
      { exitCode: null, signalCode: null }, port,
      { timeoutMs: 5000, sleep: async () => {} },
    );
    assert.equal(identity.generation, healthy.worker_generation);
    assert.equal(calls, 2);
  });
});

test("a stalled real HTTP response body cannot keep startup waiting indefinitely", async () => {
  await withHealthServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write('{"worker_generation":');
    // Deliberately never complete the body; the real fetch must abort it.
  }, async (port) => {
    const startedAt = performance.now();
    await assert.rejects(
      waitForTranslationBackend({ exitCode: null, signalCode: null }, port, { timeoutMs: 100 }),
      /within 0.1 seconds/,
    );
    assert.ok(performance.now() - startedAt < 1500, "stalled health body exceeded its bounded deadline");
  });
});
