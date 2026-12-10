import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { loadCatalogs } from "./marketing-catalogs.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, process.env.MARKETING_OUTPUT_DIR || "dist/public");
const base = (process.env.BASE_PATH || "/").replace(/\/$/, "");
await build({
  configFile: false, root, logLevel: "warn",
  resolve: { alias: {
    "@": path.join(root, "src"),
    "@clerk/react": path.join(root, "scripts/prerender-auth.tsx"),
  }},
  esbuild: { jsx: "automatic" },
  build: { ssr: path.join(root, "src/entry-prerender.tsx"), outDir: path.join(root, "dist/prerender"), emptyOutDir: true },
});
const { render, MARKETING_PAGES, pageSeo, PUBLIC_ASSET_URL, htmlDocument: documentHtml, escapeHtml: escape } =
  await import(pathToFileURL(path.join(root, "dist/prerender/entry-prerender.js")));
// Default builds are reproducible and offline. The snapshot is captured from
// the actual approved public API; browser queries still load live catalogs.
// Explicit origins remain strict live checks, with no silent fallback.
const { pricing, languages } = await loadCatalogs({ origin: process.env.PRERENDER_API_ORIGIN });
const template = await fs.readFile(path.join(output, "index.html"), "utf8");
function html(pathname, body = "") {
  return documentHtml(template, pathname, body);
}
const routes = Object.keys(MARKETING_PAGES);
for (const route of routes) {
  const destination = path.join(output, route === "/" ? "index.html" : route.slice(1) + "/index.html");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  let body = render(route, base, { pricing, languages });
  if (route === "/pricing") body += '<noscript><p>These are USD reference prices. Live location-based display estimates require JavaScript. Web purchases are not connected.</p></noscript>';
  await fs.writeFile(destination, html(route, body));
}
// App pages retain their client-only shell, with non-indexable source.
await fs.writeFile(path.join(output, "app-shell.html"), html("/translate"));
for (const app of ["/translate", "/library", "/minutes", "/watch", "/sign-in", "/admin"]) {
  const destination = path.join(output, app.slice(1), "index.html");
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, html(app));
}
await fs.writeFile(path.join(output, "404.html"), html("/not-found", render("/not-found", base, { pricing, languages })));
const site = new URL(pageSeo("/").url);
await fs.writeFile(path.join(output, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${routes.map(p => `  <url><loc>${escape(pageSeo(p).url)}</loc></url>`).join("\n")}\n</urlset>\n`);
const privatePaths = ["translate", "library", "minutes", "watch", "sign-in", "admin", "account"];
const disallowed = [...new Set(privatePaths.flatMap(p => [`/${p}`, `${base}/${p}`]))];
await fs.writeFile(path.join(output, "robots.txt"), `User-agent: *\nAllow: /\n${disallowed.map(p => `Disallow: ${p}`).join("\n")}\nDisallow: /api\nSitemap: ${PUBLIC_ASSET_URL}/sitemap.xml\n`);
const redirects = [
  `${base}/listen ${base}/listen/index.html 200!`,
  `${base}/listen/ ${base}/listen/index.html 200!`,
  ...(process.env.VITE_MARKETING_ONLY === "true" ? [
    `/api/languages https://plum-pastel-objectmodel.replit.app/api/languages 200`,
    `/api/pricing https://plum-pastel-objectmodel.replit.app/api/pricing 200`,
    ...["translate", "library", "minutes", "watch", "sign-in", "admin"].flatMap(p =>
      [`/${p} https://plum-pastel-objectmodel.replit.app/website/${p} 302!`,
       `/${p}/* https://plum-pastel-objectmodel.replit.app/website/${p}/:splat 302!`]),
  ] : []),
  ...routes.filter(p => p !== "/").flatMap(p => [`${base}${p} ${base}${p}/index.html 200`, `${base}${p}/ ${base}${p}/index.html 200`]),
  ...["translate", "library", "minutes", "watch", "sign-in", "admin"].flatMap(p =>
    [`${base}/${p} ${base}/${p}/index.html 200`, `${base}/${p}/* ${base}/${p}/index.html 200`]),
  `${base}/* ${base}/404.html 404`,
];
await fs.writeFile(path.join(output, "_redirects"), redirects.join("\n") + "\n");
await fs.writeFile(path.join(output, "_headers"), ["/app-shell.html", "/translate/*", "/library/*", "/minutes/*", "/watch/*", "/sign-in/*", "/admin/*", "/404.html"]
  .map(p => `${base}${p}\n  X-Robots-Tag: noindex, nofollow, noarchive`).join("\n") + "\n");
console.log(`Pre-rendered ${routes.length} marketing pages; app routes remain client-rendered.`);
