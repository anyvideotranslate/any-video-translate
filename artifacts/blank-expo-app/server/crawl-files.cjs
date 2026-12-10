// This server owns "/" on Replit. Expose the website's generated crawl files
// without coupling mobile startup to the presence of the website artifact.
const fs = require("node:fs");
const path = require("node:path");
const publicDir = path.resolve(__dirname, "../../avt-website/dist/public");

function serveCrawlFile(req, res, pathname) {
  if (!["GET", "HEAD"].includes(req.method)) return false;
  const type = pathname === "/sitemap.xml" ? "application/xml; charset=utf-8" :
    pathname === "/robots.txt" ? "text/plain; charset=utf-8" : null;
  if (!type) return false;
  fs.readFile(path.join(publicDir, pathname.slice(1)), (error, data) => {
    if (error) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Website crawl files are not available in this build.");
      return;
    }
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=300", "Content-Length": data.length });
    res.end(req.method === "HEAD" ? undefined : data);
  });
  return true;
}
module.exports = { serveCrawlFile };
