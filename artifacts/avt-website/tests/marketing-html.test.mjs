import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
const output = new URL("../dist/public/", import.meta.url);
const routes = ["", "how-it-works", "languages", "pricing", "faq", "privacy", "terms", "refunds"];

test("all eight marketing documents contain real HTML without JS and unique metadata", async () => {
  const titles = new Set(), descriptions = new Set(), urls = new Set();
  for (const route of routes) {
    const html = await fs.readFile(new URL((route ? route + "/" : "") + "index.html", output), "utf8");
    assert.match(html, /<main[\s>]/); assert.match(html, /<h1[\s>]/);
    assert.match(html, /hello@anyvideotranslate\.com/);
    if (route) {
      assert.match(html, /Stockholm, Sweden/);
      assert.match(html, /href="[^"]*\/refunds"/);
    } else {
      assert.match(html, /© 2026 Any Video Translate/);
      assert.match(html, /Gender detection\*/);
    }
    assert.doesNotMatch(html, /maximum-scale/);
    assert.match(html, /name="robots" content="index, follow"/);
    for (const key of ["og:title", "og:description", "og:url"]) assert.match(html, new RegExp(`property="${key}" content="[^"]+"`));
    for (const key of ["og:image", "twitter:image"]) assert.match(html, new RegExp(`(?:property|name)="${key}" content="https://[^"]+/share-image.png"`));
    titles.add(html.match(/<title>(.*?)<\/title>/)[1]);
    descriptions.add(html.match(/name="description" content="([^"]+)"/)[1]);
    urls.add(html.match(/property="og:url" content="([^"]+)"/)[1]);
  }
  assert.equal(titles.size,8); assert.equal(descriptions.size,8); assert.equal(urls.size,8);
});
test("home description and body, catalogs and refund terms are present in source", async () => {
  const home = await fs.readFile(new URL("index.html", output), "utf8");
  assert.match(home, /Upload or share any video and hear it in your language, spoken like a native\./);
  assert.match(home, /Any video\./);
  assert.match(home, /Your language\./);
  assert.match(home, /A real voice\./);
  assert.equal((home.match(/<h1[\s>]/g) || []).length, 1);
  assert.match(home, /data-testid="homepage-demo-card"/);
  const pricing = await fs.readFile(new URL("pricing/index.html", output), "utf8");
  for (const price of ["3.99","9.99","19.99","44.99"]) assert.ok(pricing.includes(price));
  assert.match(pricing, /Most popular/); assert.match(pricing, /Best value/);
  const languages = await fs.readFile(new URL("languages/index.html", output), "utf8");
  assert.match(languages, /English/); assert.match(languages, /Tamil/);
  const refunds = await fs.readFile(new URL("refunds/index.html", output), "utf8");
  assert.match(refunds, /non-refundable/); assert.match(refunds, /14 days/); assert.match(refunds, /automatically/);
});
test("app source stays empty/non-indexable; sitemap excludes private pages", async () => {
  for (const route of ["translate","library","watch","sign-in","admin"]) {
    const html = await fs.readFile(new URL(route + "/index.html", output), "utf8");
    assert.match(html, /<div id="root"><\/div>/);
    assert.match(html, /name="robots" content="noindex, nofollow, noarchive"/);
  }
  const sitemap = await fs.readFile(new URL("sitemap.xml", output), "utf8");
  assert.equal((sitemap.match(/<loc>/g)||[]).length, 8);
  assert.doesNotMatch(sitemap, /\/(translate|library|watch|admin|sign-in)[<\/]/);
  assert.match(await fs.readFile(new URL("robots.txt", output), "utf8"), /Sitemap: https:\/\/.*\/sitemap.xml/);
  const notfound = await fs.readFile(new URL("404.html", output), "utf8");
  assert.match(notfound, /Back to home/); assert.match(notfound, /noindex/);
});
test("share image is a real PNG at exactly 1200 by 630", async () => {
  const png = await fs.readFile(new URL("share-image.png", output));
  assert.equal(png.subarray(1,4).toString(), "PNG");
  assert.equal(png.readUInt32BE(16), 1200); assert.equal(png.readUInt32BE(20), 630);
});
