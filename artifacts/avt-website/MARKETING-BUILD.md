# Static marketing pages

The build emits real HTML for home, how-it-works, languages, pricing, FAQ,
privacy, terms and refunds. It renders the existing React components, not a
second hand-maintained website. App routes remain client-rendered and noindex.

The preview also serves rendered marketing HTML. Browser navigation updates
page metadata without changing translate, library or watch behavior.

## Build and verification

```sh
PORT=25769 BASE_PATH=/website/ pnpm --filter @workspace/avt-website run build
node --test artifacts/avt-website/tests/marketing-html.test.mjs
```

Builds read the real public language and USD price catalogs. Replit builds use
the routed development API; outside Replit, set PRERENDER_API_ORIGIN to the
approved API origin. Unavailable/old catalogs fail the build explicitly.
Country-specific pricing still reloads in the browser. No-JavaScript pricing
is marked as USD reference pricing.

SITE_URL is the approved final address, https://anyvideotranslate.com.
That domain currently serves the older Netlify site, separately from Replit.
PUBLIC_ASSET_URL keeps the share image and advertised sitemap on the verified
Replit /website host until the replacement files are installed on Netlify.
For the final Netlify build, use BASE_PATH=/, set PUBLIC_ASSET_URL to SITE_URL,
and provide PRERENDER_API_ORIGIN pointing at the approved live API.
Rebuild after changes. Do not use a development URL for social metadata.

dist/public is the static publish directory. It contains sitemap.xml,
robots.txt, a PNG share image, separate app shells and 404.html. Generated
Netlify _redirects route marketing pages to their own HTML, app pages to
their client-only shells and unknown URLs to an actual HTTP 404.
_headers marks app pages non-indexable. The registered Replit static artifact's
legacy catch-all rewrite must also be replaced before any Replit static launch;
its protected configuration was not changed by this implementation.
Do not force all URLs to index.html: that loses page-specific source/metadata.

The root Replit domain is owned by the Expo landing server. It exposes the
website's generated /sitemap.xml and /robots.txt through an exact-path,
read-only handler; Android manifests and application routes remain unchanged.

The cookie notice covers essential sign-in cookies (not optional tracking
consent). It shows in EU/EEA countries, and also when location is unavailable.
Acknowledgement is stored locally when browser storage permits.
