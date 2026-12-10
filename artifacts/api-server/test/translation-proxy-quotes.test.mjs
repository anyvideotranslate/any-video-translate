import test, { mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

await mock.module("@clerk/express", { namedExports: { getAuth: () => ({ userId: "quote-test-user" }) } });
await mock.module("../src/lib/translation-priority.ts", { namedExports: { translationPriority: async () => "paid" } });
await mock.module("../src/lib/translation-test-quota.ts", { namedExports: {
  releaseTranslationTestAdmission: async () => {},
  reserveTranslationTestAdmission: async () => "unused",
  secondsUntilNextUtcDay: () => 1,
  hasTrialTesterAccess: async()=>false,
  trialDevice: async()=>"fixture",
} });
const { default: express } = await import("express");
const { translationProxy } = await import("../src/routes/translation-proxy.ts");

test("requotes and corrections forward consumed JSON bodies without invalid headers", async (t) => {
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url, body: JSON.parse(body) });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ minutes: 5 }));
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  process.env.TRANSLATION_BACKEND_URL = `http://127.0.0.1:${upstream.address().port}`;
  process.env.SESSION_SECRET = "isolated-quote-test-secret";
  const app = express();
  app.use(express.json());
  app.use(translationProxy);
  const server = await new Promise(resolve => {
    const value = app.listen(0, "127.0.0.1", () => resolve(value));
  });
  t.after(() => {
    server.closeAllConnections(); upstream.closeAllConnections();
    server.close(); upstream.close();
  });
  const body = { target_lang: "en", source_lang: "auto", add_subtitles: true };
  for (const path of ["/previews/" + "a".repeat(32) + "/quote", "/jobs/" + "b".repeat(32) + "/correct", "/jobs/" + "c".repeat(32) + "/stop"]) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).minutes, 5);
    assert.deepEqual(received.at(-1), { path, body });
  }
});
