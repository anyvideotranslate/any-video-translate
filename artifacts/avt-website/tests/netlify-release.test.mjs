import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
const root = new URL("../dist/netlify/", import.meta.url);

test("Netlify marketing pages have root assets, real content and final-domain images", async () => {
  for (const route of ["", "how-it-works", "languages", "pricing", "faq", "privacy", "terms", "refunds"]) {
    const html = await fs.readFile(new URL((route ? route + "/" : "") + "index.html", root), "utf8");
    assert.match(html, /<main[\s>]/);
    assert.match(html, /<h1[\s>]/);
    assert.match(html, /property="og:image" content="https:\/\/anyvideotranslate\.com\/share-image\.png"/);
    assert.match(html, /name="twitter:image" content="https:\/\/anyvideotranslate\.com\/share-image\.png"/);
    assert.match(html, /src="\/assets\//);
    assert.doesNotMatch(html, /maximum-scale|src="\/website\/assets\//);
  }
  const pricing = await fs.readFile(new URL("pricing/index.html", root), "utf8");
  for (const amount of ["3.99", "9.99", "19.99", "44.99"]) assert.ok(pricing.includes(amount));
});

test("Netlify keeps app sessions on the existing host and routes public catalogs before 404", async () => {
  const redirects = await fs.readFile(new URL("_redirects", root), "utf8");
  for (const route of ["translate", "library", "watch", "sign-in", "admin"]) {
    const entry = `/${route} https://plum-pastel-objectmodel.replit.app/website/${route} 302!`;
    assert.ok(redirects.includes(entry));
    assert.ok(redirects.indexOf(entry) < redirects.indexOf("/* /404.html 404"));
  }
  for (const route of ["pricing", "languages"]) {
    assert.ok(redirects.includes(`/api/${route} https://plum-pastel-objectmodel.replit.app/api/${route} 200`));
  }
  const sitemap = await fs.readFile(new URL("sitemap.xml", root), "utf8");
  assert.equal((sitemap.match(/<loc>/g) || []).length, 8);
  assert.doesNotMatch(sitemap, /replit|\/website\//);
  const robots = await fs.readFile(new URL("robots.txt", root), "utf8");
  assert.match(robots, /Sitemap: https:\/\/anyvideotranslate\.com\/sitemap.xml/);
});
