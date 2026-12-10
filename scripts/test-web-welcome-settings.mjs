import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const path = "artifacts/avt-website/src/pages/translate.tsx";
const pinnedPath = "release-inputs/billing-seconds/web.json";
const pinnedText = await readFile(pinnedPath, "utf8");
const pinned = JSON.parse(pinnedText);

for (const [name, source] of [
  ["workspace", await readFile(path, "utf8")],
  ["pinned publication", pinned[path]],
]) {
  test(`${name} welcome-settings read works with active seconds billing`, async () => {
    const call = source.match(/const r = await (fetch\("\/api\/credits\/settings",[^\n]*\));/);
    assert.ok(call, "Expected the actual welcome-settings fetch expression");
    let requests = 0;
    const response = await vm.runInNewContext(call[1], {
      fetch: async (url, options) => {
        requests += 1;
        assert.equal(url, "/api/credits/settings");
        assert.equal(options.method ?? "GET", "GET");
        assert.equal(options.credentials, "include");
        const headers = new Headers(options.headers);
        assert.equal(headers.get("Accept"), "application/json");
        return headers.get("X-Billing-Unit-Version") === "2"
          ? Response.json({ welcomeMinutes: 300, unit_version: 2 })
          : Response.json({ error: "Update the app to read seconds-based balances." }, { status: 426 });
      },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { welcomeMinutes: 300, unit_version: 2 });
    assert.equal(requests, 1);
  });
}

test("pinned release manifest matches the corrected web inputs", async () => {
  const manifest = JSON.parse(await readFile("release-inputs/billing-seconds/manifest.json", "utf8"));
  const web = manifest.files.find((entry) => entry.file === "web.json");
  assert.ok(web);
  assert.equal(web.sha256, createHash("sha256").update(pinnedText).digest("hex"));
  assert.equal(web.count, Object.keys(pinned).length);
});
