import { test } from "node:test";
import assert from "node:assert/strict";
import { loadCatalogs, validateCatalogs } from "../scripts/marketing-catalogs.mjs";

test("ordinary publishing uses the verified snapshot without any HTTP requests", async () => {
  const data = await loadCatalogs({ fetchImpl: () => { throw Error("Network must not be used"); } });
  assert.deepEqual(data.pricing.packs.map(p => p.minutes), [15, 60, 150, 400]);
  assert.deepEqual(data.pricing.packs.map(p => p.amount), [3.99, 9.99, 19.99, 44.99]);
  assert.ok(data.languages.languages.length > 0);
});

test("an explicit release origin checks both live catalogs and requests USD", async () => {
  const data = await loadCatalogs();
  const calls = [];
  const result = await loadCatalogs({
    origin: "https://catalog.example",
    fetchImpl: async (url, options) => {
      calls.push({ url: url.href, headers: options.headers });
      return { ok: true, json: async () => url.pathname.endsWith("pricing") ? data.pricing : data.languages };
    },
  });
  assert.deepEqual(result, data);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { url: "https://catalog.example/api/pricing", headers: { "cf-ipcountry": "US" } });
  assert.equal(calls[1].url, "https://catalog.example/api/languages");
});

test("a live 502 fails explicitly instead of falling back to the snapshot", async () => {
  await assert.rejects(loadCatalogs({
    origin: "https://catalog.example",
    fetchImpl: async () => ({ ok: false, status: 502 }),
  }), /returned 502/);
});

test("unapproved pricing and missing language availability are rejected", async () => {
  const data = await loadCatalogs();
  const older = structuredClone(data);
  older.pricing.packs[0].minutes = 10;
  assert.throws(() => validateCatalogs(older), /approved USD packs/);
  const unavailable = structuredClone(data);
  delete unavailable.languages.languages[0].voiceAvailable;
  assert.throws(() => validateCatalogs(unavailable), /configured language availability/);
});

test("a missing snapshot fails rather than querying a server or inventing catalogs", async () => {
  await assert.rejects(loadCatalogs({
    file: new URL("./missing-marketing-snapshot.json", import.meta.url),
    fetchImpl: () => { throw Error("Network must not be used"); },
  }), /ENOENT/);
});
