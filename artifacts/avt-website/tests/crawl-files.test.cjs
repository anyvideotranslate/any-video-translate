const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { serveCrawlFile } = require("../../blank-expo-app/server/crawl-files.cjs");

test("root crawl routes serve actual XML/text, support HEAD and leave app routes alone", async () => {
  const server = http.createServer((req, res) => {
    const handled = serveCrawlFile(req, res, new URL(req.url, "http://test").pathname);
    if (!handled) { res.writeHead(404); res.end("Not Found"); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const sitemap = await fetch(base + "/sitemap.xml");
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get("content-type"), /application\/xml/);
    const xml = await sitemap.text();
    assert.equal((xml.match(/<loc>/g) || []).length, 8);
    assert.match(xml, /https:\/\/anyvideotranslate\.com\//);
    assert.doesNotMatch(xml, /<html|\/translate<\/loc>/);
    const robots = await fetch(base + "/robots.txt");
    assert.equal(robots.status, 200);
    assert.match(robots.headers.get("content-type"), /text\/plain/);
    const text = await robots.text();
    assert.match(text, /Disallow: \/translate/);
    assert.match(text, /Disallow: \/website\/translate/);
    assert.match(text, /Sitemap: https:\/\/plum-pastel-objectmodel\.replit\.app\/website\/sitemap\.xml/);
    const head = await fetch(base + "/sitemap.xml", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.ok(Number(head.headers.get("content-length")) > 0);
    assert.equal(await head.text(), "");
    for (const route of ["/", "/manifest", "/api/healthz", "/sitemap.xml/extra", "/website/translate"]) {
      assert.equal((await fetch(base + route)).status, 404);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
