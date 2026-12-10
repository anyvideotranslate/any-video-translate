import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stablePreview } from "../scripts/stable-preview.ts";
import { mp4Duration } from "../src/lib/mp4-duration.ts";
import { blobReader, probeTracks } from "../src/lib/media-tracks.ts";
import { createRequire } from "node:module";

test("the shipped Vite client reloads on a reconnect, stable preview removes every autonomous reload", () => {
  const require = createRequire(import.meta.url);
  const path = require.resolve("vite").replace(/dist\/node\/index\.js$/, "dist/client/client.mjs");
  const client = readFileSync(path, "utf8");
  assert.match(client, /await waitForSuccessfulPing\(url.href\);\s*location.reload\(\)/);
  const guarded = stablePreview().transform(client, path).code;
  assert.doesNotMatch(guarded, /location.reload\(\)/);
  assert.match(guarded, /Automatic reload suppressed/);
});

test("large gallery MP4 reads only small metadata slices, never the complete video", async () => {
  const data = readFileSync(new URL("../../../generated-artifacts/result-redesign/portrait/output.mp4", import.meta.url));
  const file = new Blob([data]);
  let bytes = 0, largest = 0;
  const tracked = {
    // Virtual sparse tail proves size-independent probing without allocating
    // half a gigabyte in the test process.
    size: 500 * 1024 * 1024,
    slice(start, end) { const part = file.slice(start, end); bytes += part.size; largest = Math.max(largest, part.size); return part; },
    arrayBuffer() { throw Error("Whole video read forbidden"); },
  };
  assert.ok(await mp4Duration(tracked) > 0);
  assert.equal((await probeTracks(blobReader(tracked))).hasVideo, true);
  assert.ok(largest <= 64);
  assert.ok(bytes < 2048);
});
