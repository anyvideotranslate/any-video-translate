import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultDirectory = fileURLToPath(new URL("../dist/public/", import.meta.url));
const appRoute = /^\/(translate|library|minutes|watch|sign-in|admin)(?:\/|$)/;
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4",
};

export function legacyWebsiteRedirect(url) {
  if (url.pathname !== "/website" && !url.pathname.startsWith("/website/")) return null;
  // Force a same-origin path even for /website//example.com.
  return "/" + url.pathname.slice("/website".length).replace(/^\/+/, "") + url.search;
}

export function createWebsiteServer({ directory = defaultDirectory } = {}) {
  const root = path.resolve(directory);
  if (!fs.existsSync(path.join(root, "index.html"))) {
    throw Error("Website build is missing. Build @workspace/avt-website before starting production.");
  }
  return http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://website.invalid");
    const incomingHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase().split(":")[0];
    if (incomingHost === "www.anyvideotranslate.com") {
      res.writeHead(308, {
        Location: "https://anyvideotranslate.com" + url.pathname + url.search,
        "Cache-Control": "no-cache",
      });
      res.end();
      return;
    }
    const redirect = legacyWebsiteRedirect(url);
    if (redirect) {
      res.writeHead(308, { Location: redirect, "Cache-Control": "no-cache" });
      res.end();
      return;
    }
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      // The deployment router must dispatch these to the existing API service.
      res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ error: "API request reached the website service instead of the API service." }));
      return;
    }
    if (!["GET", "HEAD"].includes(req.method)) {
      res.writeHead(405, { Allow: "GET, HEAD" });
      res.end();
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      res.end("Invalid URL");
      return;
    }
    // Do not allow encoded separators to escape the public build directory.
    const candidate = path.resolve(root, "." + pathname);
    if (candidate !== root && !candidate.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    let file = candidate;
    let status = 200;
    try {
      if (fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    } catch {
      // Nested Clerk callback/sign-in paths and watch IDs retain the app shell.
      file = appRoute.test(pathname) && !path.extname(pathname)
        ? path.join(root, pathname.split("/")[1], "index.html")
        : path.join(root, "404.html");
      if (!appRoute.test(pathname) || path.extname(pathname)) status = 404;
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      file = path.join(root, "404.html");
      status = 404;
    }
    if (!fs.existsSync(file)) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const headers = {
      "Content-Type": contentTypes[path.extname(file)] || "application/octet-stream",
      "Content-Length": fs.statSync(file).size,
      "Cache-Control": pathname.startsWith("/assets/") && status === 200
        ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
    };
    if (appRoute.test(pathname) || status === 404) {
      headers["X-Robots-Tag"] = "noindex, nofollow, noarchive";
    }
    res.writeHead(status, headers);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 25769);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid website PORT.");
  createWebsiteServer().listen(port, "0.0.0.0", () => {
    console.log(`Production website listening on ${port}; /website/* redirects to /*.`);
  });
}
