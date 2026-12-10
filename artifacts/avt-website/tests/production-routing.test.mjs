import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { readFile } from "node:fs/promises";
import { createWebsiteServer } from "../scripts/serve-website.mjs";

let server;
let origin;
before(async () => {
  server = createWebsiteServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(resolve => server.close(resolve)));

test("www redirects to HTTPS apex with path/query intact, including forwarded hosts", async () => {
  for (const headers of [{ Host: "www.anyvideotranslate.com" }, { "X-Forwarded-Host": "www.anyvideotranslate.com" }]) {
    for (const route of ["/", "/pricing?from=www", "/sign-in/sso-callback?redirect_url=%2Ftranslate", "/api/pricing"]) {
      // Node's fetch replaces Host; use a real HTTP request to test host routing.
      const r = await new Promise((resolve, reject) => {
        request(origin + route, { headers }, res => {
          let body = "";
          res.on("data", chunk => { body += chunk; });
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
        }).on("error", reject).end();
      });
      assert.equal(r.status, 308);
      assert.equal(r.headers.location, "https://anyvideotranslate.com" + route);
      assert.equal(r.body, "");
    }
  }
});

test("robots allows public pages and blocks account, admin and all API paths", async () => {
  const r = await fetch(origin + "/robots.txt");
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.match(text, /^Allow: \/$/m);
  for (const route of ["admin", "account", "api", "translate", "library"]) {
    assert.match(text, new RegExp(`^Disallow: /${route}$`, "m"));
  }
  for (const route of ["pricing", "how-it-works", "languages", "faq"]) {
    assert.doesNotMatch(text, new RegExp(`^Disallow: /${route}`, "m"));
    assert.equal((await fetch(origin + "/" + route)).headers.get("x-robots-tag"), null);
  }
});

test("all public website pages load at root with root-relative assets and links", async () => {
  for (const route of ["/", "/pricing", "/how-it-works", "/languages", "/faq", "/privacy", "/terms", "/refunds"]) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200, route);
    const html = await response.text();
    assert.match(html, /<h1[\s>]/, route);
    assert.match(html, /src="\/assets\//, route);
    assert.doesNotMatch(html, /(?:src|href)="\/website\//, route);
    assert.doesNotMatch(html, /Opening in Expo Go|qr-code-styling/, route);
  }
});

test("app and nested Clerk/watch URLs load the client shell without static account state", async () => {
  for (const route of ["/sign-in", "/sign-in/sso-callback", "/translate", "/library", "/watch/example"]) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
    const html = await response.text();
    assert.match(html, /src="\/assets\//);
    assert.doesNotMatch(html, /Opening in Expo Go|qr-code-styling/);
  }
});

test("legacy website URLs permanently redirect without leaving the host or losing query parameters", async () => {
  for (const [old, target] of [
    ["/website", "/"], ["/website/", "/"], ["/website/pricing", "/pricing"],
    ["/website/sign-in/sso-callback?redirect_url=%2Ftranslate", "/sign-in/sso-callback?redirect_url=%2Ftranslate"],
    ["/website/watch/example?mode=video", "/watch/example?mode=video"],
    ["/website//example.com", "/example.com"],
  ]) {
    const response = await fetch(origin + old, { redirect: "manual" });
    assert.equal(response.status, 308, old);
    assert.equal(response.headers.get("location"), target, old);
  }
});

test("API requests must reach the unchanged API service, never an HTML fallback", async () => {
  for (const route of ["/api/pricing", "/api/__clerk/v1/environment", "/api/translation/health"]) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 503);
    assert.match(response.headers.get("content-type"), /application\/json/);
  }
  const manifest = await readFile(new URL("../../api-server/.replit-artifact/artifact.toml", import.meta.url), "utf8");
  assert.match(manifest, /paths = \["\/api"\]/);
});

test("production has one root owner; Expo remains development-only", async () => {
  const website = await readFile(new URL("../.replit-artifact/artifact.toml", import.meta.url), "utf8");
  const mobile = await readFile(new URL("../../blank-expo-app/.replit-artifact/artifact.toml", import.meta.url), "utf8");
  assert.match(website, /paths = \[ "\/" \]/);
  assert.match(website, /BASE_PATH = "\/"/);
  assert.match(website, /serve-website\.mjs/);
  assert.match(mobile, /\[services\.development\]/);
  assert.doesNotMatch(mobile, /\[services\.production/);
});

test("assets, crawl files, HEAD and real 404 responses have correct HTTP semantics", async () => {
  const home = await (await fetch(origin)).text();
  const asset = home.match(/src="(\/assets\/[^"]+\.js)"/)[1];
  const js = await fetch(origin + asset);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);
  assert.match(js.headers.get("cache-control"), /immutable/);
  for (const [route, type] of [["/robots.txt", /text\/plain/], ["/sitemap.xml", /application\/xml/], ["/share-image.png", /image\/png/]]) {
    const response = await fetch(origin + route, { method: "HEAD" });
    assert.equal(response.status, 200, route);
    assert.match(response.headers.get("content-type"), type);
    assert.equal(await response.text(), "");
  }
  for (const route of ["/missing-page", "/assets/missing.js", "/mobile-preview/"]) {
    assert.equal((await fetch(origin + route)).status, 404, route);
  }
  assert.equal((await fetch(origin, { method: "POST" })).status, 405);
});
