# Published Android API smoke check

Local `pnpm check:publish` cannot detect live sharing gates or publishing settings
drift. Run this check **after each publish and before standalone Android testing**.
It reports failures with a nonzero exit code and never follows redirects.

## Refresh metadata, then run

Ask Replit Agent to fetch fresh `getDeploymentInfo()` metadata and run the
published smoke check. The agent can export it using:

```javascript
const deployment = await getDeploymentInfo();
await writeFile({
  path: "/tmp/avt-deployment-smoke.json",
  content: JSON.stringify({ fetchedAt: new Date().toISOString(), deployment }),
});
```

Then from the project root:

```sh
pnpm check:published --metadata /tmp/avt-deployment-smoke.json
```

The snapshot expires after 15 minutes. Refresh it **after** republishing, never
reuse a pre-publish snapshot or fill in the URL from memory, `.replit`,
`REPLIT_DOMAINS`, or `REPLIT_DEV_DOMAIN`. The command uses only the metadata's
`primaryUrl` and compares it with the Android standalone build profile.
Metadata is a supplied snapshot, not an automatic query to the publishing
service; obtaining it fresh is a required step.

## What it checks

- Live metadata: active successful build, always-on `vm` target and `public`
  visibility. The current worker holds upload intents and queue state in one
  process; autoscaling is not an equivalent target.
- Unauthenticated `GET /api/translation/health`: exactly HTTP 200, JSON worker
  readiness, FFmpeg, durable storage and configured provider flags.
- A reusable synthetic guest session, one bodyless upload-intent reservation,
  and immediate cancellation acknowledged by the worker.
- No redirects, access tokens, media uploads, job submissions or calls to paid
  translation/speech providers. The guest token is kept in memory and not logged.

The synthetic device `avt-postpublish-smoke-v1` creates one guest eligibility
record on its first run and reuses it afterward. Every successful reservation
uses **one trial intent admission** from the normal daily safeguard; it does not
spend minutes or reserve a paid translation. Run manually after publishing, not
as a frequent uptime poll. Failed cancellations are reported explicitly with
the reservation ID; the unused reservation expires normally.

## When it fails

- **3xx**: inspect the reported destination for a sharing/access gate or route
  redirect. Even a redirect ending at a 200 login page is a failure.
- **401/403**: check public visibility and whether the new public health route
  has actually been published. Do not add a protection-bypass token.
- **502 / network timeout**: inspect publishing logs and API/worker startup.
- **Target / visibility / unsuccessful build mismatch**: correct Publishing
  settings and republish, then fetch fresh metadata.
- **Android URL mismatch**: update `standalone-test` from the verified production
  origin before building the APK.
- **429**: wait for the daily admission reset rather than weakening the limit.
- **Cancellation 404**: investigate worker replacement or routing between
  instances; a health-only pass does not prove state continuity.

Passing this check does not prove native Android upload or dubbing behavior.
Regression tests for the checker: `pnpm test:published`.

Public health gateway regression tests:

```sh
pnpm --filter @workspace/scripts exec tsx --experimental-test-module-mocks --test \
  "$PWD/artifacts/api-server/test/translation-health.test.mjs"
```
