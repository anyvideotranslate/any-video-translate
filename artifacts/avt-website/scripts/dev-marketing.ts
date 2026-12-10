import fs from "node:fs/promises";
import path from "node:path";
import type { Plugin } from "vite";

// Preview serves real marketing HTML as well; app routes still use Vite's SPA shell.
export function marketingPreview(root: string, base: string): Plugin {
  return {
    name: "avt-marketing-html",
    enforce: "pre",
    resolveId(source, _importer, options) {
      if ((options.ssr || this.environment?.name === "ssr") && source === "@clerk/react") {
        return path.join(root, "scripts/prerender-auth.tsx");
      }
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!["GET", "HEAD"].includes(req.method || "")) return next();
        const pathname = new URL(req.url || "/", "http://preview.invalid").pathname;
        // The API service must keep ownership when the website is mounted at /.
        if (/^\/api(?:\/|$)/.test(pathname)) return next();
        if (pathname === "/website" || pathname.startsWith("/website/")) {
          const url = new URL(req.url || "/", "http://preview.invalid");
          res.statusCode = 308;
          res.setHeader("Location", "/" + pathname.slice("/website".length).replace(/^\/+/, "") + url.search);
          res.end();
          return;
        }
        if (!pathname.startsWith(base + "/") || pathname.includes(".") && !/\/(robots\.txt|sitemap\.xml)$/.test(pathname)) return next();
        const route = pathname.slice(base.length).replace(/\/+$/, "") || "/";
        // Vite's extensionless runtime modules are assets, not website pages.
        if (/^\/(@|__|node_modules\/|src\/)/.test(route)) return next();
        try {
          if (route === "/listen") {
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.end(await fs.readFile(path.join(root, "public/listen/index.html"), "utf8"));
            return;
          }
          const entry = await server.ssrLoadModule("/src/entry-prerender.tsx");
          if (route === "/robots.txt" || route === "/sitemap.xml") {
            const site = new URL(entry.pageSeo("/").url);
            res.setHeader("Content-Type", route === "/robots.txt" ? "text/plain" : "application/xml");
            res.end(route === "/robots.txt" ?
              `User-agent: *\nAllow: /\nDisallow: /translate\nDisallow: /library\nDisallow: /watch\nDisallow: /admin\nDisallow: /account\nDisallow: /sign-in\nDisallow: ${base}/translate\nDisallow: ${base}/library\nDisallow: ${base}/watch\nDisallow: ${base}/sign-in\nDisallow: ${base}/admin\nDisallow: ${base}/account\nDisallow: /api\nSitemap: ${entry.PUBLIC_ASSET_URL}/sitemap.xml\n` :
              `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Object.keys(entry.MARKETING_PAGES).map(p => `<url><loc>${entry.escapeHtml(entry.pageSeo(p).url)}</loc></url>`).join("")}</urlset>`);
            return;
          }
          const isMarketing = route in entry.MARKETING_PAGES;
          const isApp = /^\/(translate|library|watch|sign-in|admin)(\/|$)/.test(route);
          const catalogs = { pricing: undefined, languages: undefined };
          if (route === "/pricing" || route === "/languages") {
            const endpoint = route === "/pricing" ? "/api/pricing" : "/api/languages";
            const response = await fetch(`http://127.0.0.1:8080${endpoint}`, {
              headers: { "cf-ipcountry": "US" }, signal: AbortSignal.timeout(8000),
            });
            if (!response.ok) throw Error("Marketing catalog unavailable");
            catalogs[route === "/pricing" ? "pricing" : "languages"] = await response.json();
          }
          let body = isApp ? "" : entry.render(isMarketing ? route : "/not-found", base, catalogs);
          if (route === "/pricing") body += '<noscript><p>USD reference prices. Live location-based display estimates require JavaScript.</p></noscript>';
          const template = await fs.readFile(path.join(root, "index.html"), "utf8");
          const html = entry.htmlDocument(template, route, body);
          res.statusCode = isMarketing || isApp ? 200 : 404;
          if (!isMarketing) res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          // Vite's dev HTML pass also rebases SSR-emitted asset URLs.
          // Those URLs already contain BASE_PATH; avoid adding it twice.
          const transformed = await server.transformIndexHtml(pathname, html);
          res.end(base ? transformed.replaceAll(`${base}${base}/`, `${base}/`) : transformed);
        } catch (error) {
          server.config.logger.error(String(error));
          res.statusCode = 503;
          res.setHeader("Content-Type", "text/plain");
          res.end("The marketing page could not be rendered. Please try again.");
        }
      });
    },
  };
}
