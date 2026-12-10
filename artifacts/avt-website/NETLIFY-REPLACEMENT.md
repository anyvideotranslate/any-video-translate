# Replace the existing Netlify website

This replaces the old site's pages with the approved AVT marketing design.
Do not delete the Netlify site or change its domain/DNS.

## Build

Run `pnpm --filter @workspace/avt-website run build:netlify`.
The deploy directory is `artifacts/avt-website/dist/netlify`.
The normal Replit output in `dist/public` is not overwritten.

Normal Replit builds use a checked-in snapshot of the real, approved public
catalogs so publishing does not depend on an active development server or
the previous deployment. Browser pages still request the live API.
After approved catalog changes, refresh the snapshot with:
`pnpm --filter @workspace/avt-website run catalog:refresh <public-api-origin>`.
This only reads the anonymous pricing and languages endpoints.
An explicit PRERENDER_API_ORIGIN always requires a successful live check;
it never silently falls back to the snapshot.

The production build checks the live API and requires the approved
15/60/150/400-minute configuration. The published API has now been verified
to report those packs. Use the replacement ZIP built against that live API,
not the earlier preview ZIP.
A preview can be built from the approved workspace API using an explicit
PRERENDER_API_ORIGIN override; that is not proof the live API is updated.

Eight pages contain real HTML: home, how-it-works, languages, pricing, FAQ,
privacy, terms and refunds. The build also includes root sitemap.xml,
robots.txt, the 1200×630 share-image.png and a styled 404.
Canonical and image addresses use https://anyvideotranslate.com.

## Publish over the existing site

1. Open the existing site that owns anyvideotranslate.com in Netlify.
2. Open its Deploys page and use the manual deployment upload/drop area.
3. Upload the extracted `dist/netlify` contents as the site's new deploy.
   The folder's root must contain index.html, _redirects and assets/.
4. Ensure the new deploy is the production/published deploy for that existing site.
5. Do not create a new site, remove the domain, delete users or reset credits.
   If Git auto-publishing is enabled, update its build settings/source before
   the next automatic build so it does not restore the old website.

## App continuity

Sign-in, Translate, Library and Watch redirect to the current published
Replit app. Public language and price requests are proxied to its API.
This release does not move authentication, purchased balances or media
storage to Netlify. No server secret is needed in the upload.

## Live verification after publishing

Check the actual HTTP responses at:

- https://anyvideotranslate.com/
- https://anyvideotranslate.com/share-image.png
- https://anyvideotranslate.com/sitemap.xml
- https://anyvideotranslate.com/robots.txt

The home source must contain an absolute domain-root share image address,
1200×630 metadata and a zoom-enabled viewport. Sitemap must be XML, robots
must be plain text, and the image must be a real 1200×630 PNG.
Check Sign in and Start translating open the existing Replit app.
