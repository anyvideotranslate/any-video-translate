import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const routes = ["", "how-it-works", "languages", "pricing", "faq", "privacy", "terms", "refunds"];
const outputs = ["public", "netlify"];
const footnote = "Each speaker’s voice is matched automatically.";

for (const output of outputs) {
  test(`${output}: Android availability is plain text on all marketing pages`, async () => {
    for (const route of routes) {
      const html = await fs.readFile(new URL(`../dist/${output}/${route ? route + "/" : ""}index.html`, import.meta.url), "utf8");
      assert.match(html, /Android app coming soon/, route || "home");
      assert.doesNotMatch(html, /Get the Android app|Get it on Google Play|#google-play|google-play-badge\.png/, route || "home");
      for (const interactive of html.match(/<(a|button)\b[^>]*>[\s\S]*?<\/\1>/g) || []) {
        assert.doesNotMatch(interactive, /Android app coming soon/, route || "home");
      }
    }
  });

  test(`${output}: gender footnotes appear only with the starred claim`, async () => {
    for (const route of routes) {
      const html = await fs.readFile(new URL(`../dist/${output}/${route ? route + "/" : ""}index.html`, import.meta.url), "utf8");
      const usesClaim = html.includes("Automatic gender detection*") || html.includes("Gender detection*");
      assert.equal(html.includes("*" + footnote), usesClaim, route || "home");
      if (!route) assert.ok(usesClaim, "Home must keep its existing starred claim");
    }
  });

  test(`${output}: missing clips stay honest without simulated playback`, async () => {
    const home = await fs.readFile(new URL(`../dist/${output}/index.html`, import.meta.url), "utf8");
    assert.match(home, /data-testid="homepage-demo-card"/);
    assert.doesNotMatch(home, /Tap to hear it|\[Demo clip/);
    assert.doesNotMatch(home, /<audio\b/, "No samples should be advertised as playable before real clips arrive");
  });
}
