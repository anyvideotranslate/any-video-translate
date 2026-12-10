// Narrow, owner-approved release update. Never regenerate the pinned source tree.
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const base = "release-inputs/billing-seconds";
const manifest = JSON.parse(await readFile(`${base}/manifest.json`, "utf8"));
const hash = text => createHash("sha256").update(text).digest("hex");
const expected = {
  api: "3ab387f3ebd6ffce32002bc978e7cf0f75574bba669f30ec3b5b97838331f276",
  web: "6c9029d6cb4fc9ab4769fed540431a4931e1e2843aaf4eb85daabfab939c4124",
  worker: "924f602284be8e61ec8bcfd85d9ee842f3b277f180adfd270c6e2ab4f3192432",
};
const groups = {};
const originals = {};
for (const group of Object.keys(expected)) {
  const text = await readFile(`${base}/${group}.json`, "utf8");
  if (hash(text) !== expected[group]) throw Error(`Review changed ${group} baseline before updating.`);
  groups[group] = JSON.parse(text);
  originals[group] = { ...groups[group] };
}
function replace(text, before, after) {
  if (!text.includes(before) || text.indexOf(before) !== text.lastIndexOf(before))
    throw Error(`Ambiguous release anchor: ${before.slice(0, 100)}`);
  return text.replace(before, after);
}
async function current(group, path, transform = text => text) {
  groups[group][path] = transform(await readFile(path, "utf8"));
}
function edit(group, path, before, after) {
  groups[group][path] = replace(groups[group][path], before, after);
}
const api = "artifacts/api-server/src/";
for (const path of [
  "index.ts", "lib/admin-audit.ts", "lib/feedback-email.ts", "routes/admin.ts",
  "lib/translation-test-quota.ts", "lib/preparation-admission.ts",
  "lib/trial-cost-safety.ts", "lib/trial-limits-page.ts", "lib/trial-limit-alerts.ts",
  "lib/provider-alerts.ts", "lib/provider-alerts-page.ts", "lib/owner-alert-configuration.ts",
]) await current("api", api + path);

// Include the quota gateway but not the separate failed-job retry feature.
await current("api", api + "routes/translation-proxy.ts", text => {
  text = replace(text, '      : /^\\/jobs\\/[a-f0-9]{32}\\/retry$/.test(pathname) ? "retry"\n', "");
  text = text.replaceAll(' || kind === "retry"', "").replaceAll(' && kind !== "retry"', "");
  return text;
});
const internal = api + "routes/internal-billing.ts";
edit("api", internal, 'import { assertSecondsBilling } from "../lib/billing-units";',
  'import { assertSecondsBilling } from "../lib/billing-units";\n' +
  'import { reserveTrialCost } from "../lib/trial-cost-safety";\n' +
  'import { preparationAdmission } from "../lib/preparation-admission";\n' +
  'import { recordProviderFailure } from "../lib/provider-alerts";');
const internalNow = await readFile(internal, "utf8");
const gatewayStart = internalNow.indexOf('router.use(requireWorkerGateway);');
const gatewayEnd = internalNow.indexOf('router.use(async (req, res, next)', gatewayStart);
if (gatewayStart < 0 || gatewayEnd < 0) throw Error("Internal gateway anchors changed.");
edit("api", internal, "router.use(requireWorkerGateway);\n", internalNow.slice(gatewayStart, gatewayEnd));
for (const call of [
  "    await reserveMinutes(userId, jobId, minutes, workerGeneration, parentJobId);",
  "    await reserveMinutes(userId, jobId, minutes, workerGeneration);",
]) edit("api", internal, call, call + '\n    await reserveTrialCost(userId,`job:${jobId}`,minutes);');

const web = "artifacts/avt-website/src/";
for (const path of [
  "components/translate/PendingPreparations.tsx", "lib/translate-flow.ts",
  "lib/trial-limit.ts", "lib/translation-failure.ts", "lib/api.ts", "lib/billing-format.ts",
]) await current("web", web + path);
// Keep the existing accepted-file formats; do not bundle the unrelated audio-output work.
const upload = web + "components/translate/UploadForm.tsx";
const oldAccept = originals.web[upload].split("\n").find(line => line.startsWith("const ACCEPT"));
await current("web", upload, text => text.replace(/^const ACCEPT.*$/m, oldAccept));

const worker = "services/translation-worker/";
await current("worker", worker + "translation_previews.py");
await current("worker", worker + "test_translation_previews.py");
await current("worker", worker + "provider_failures.py");
const jobs = worker + "video_jobs.py";
edit("worker", jobs,
  "# Finished media and captions share the same one-hour expiry.\nRESULT_TTL_SEC = 60 * 60\nSTALE_JOB_SEC = 3 * 60 * 60          # fallback cleanup for old terminal records",
  "# Finished media and captions share the same 24-hour expiry.\nRESULT_TTL_SEC = 24 * 60 * 60\nSTALE_JOB_SEC = 27 * 60 * 60        # fallback; must never preempt finished retention");
edit("worker", jobs, '        registered = True\n        await _save_history(job)',
  '        registered = True\n        if prepared:\n            from translation_previews import admission\n' +
  '            try:\n                await admission(prepared, "consume")\n            except Exception:\n' +
  '                logging.getLogger(__name__).warning("Preparation allowance consumption pending")\n' +
  '        await _save_history(job)');
edit("worker", jobs, "        if prepared:\n            await file.close()\n        if not registered:",
  "        if prepared:\n            await file.close()\n            if registered:\n" +
  "                from translation_previews import PREVIEWS\n                PREVIEWS.pop(prepared.id, None)\n" +
  "                shutil.rmtree(prepared.directory, ignore_errors=True)\n        if not registered:");
edit("worker", jobs, '            job.stage in {"done", "failed"}\n            and now - job.created > STALE_JOB_SEC',
  '            job.stage in {"done", "failed"}\n            and job.finished is None\n            and now - job.created > STALE_JOB_SEC');
// Add passive incident hooks, preserving the approved engine/retry implementation.
for (const [path, anchor, timeout] of [
  ["pipeline.py", "HTTP", "httpx.Timeout(180.0, connect=20.0)"],
  ["spitch_api.py", "CLIENT", "httpx.Timeout(180, connect=20)"],
]) edit("worker", worker + path,
  `${anchor} = httpx.Client(timeout=${timeout})`,
  `from provider_failures import report as report_provider_failure\n${anchor} = httpx.Client(timeout=${timeout},\n` +
  '                    event_hooks={"response": [lambda response: (response.read(), report_provider_failure(response))]})');

const changed = {};
for (const group of Object.keys(groups)) {
  changed[group] = Object.keys(groups[group]).filter(path => groups[group][path] !== originals[group][path]);
  const text = JSON.stringify(groups[group]);
  await writeFile(`${base}/${group}.json`, text);
  const entry = manifest.files.find(item => item.file === `${group}.json`);
  entry.sha256 = hash(text);
  entry.count = Object.keys(groups[group]).length;
}
manifest.approvedPreparationRelease = {
  baseline: expected, changed,
  scope: ["per-account daily trial limits and tester exemption", "300-minute non-paid site budget",
    "content-based preparation replacement and expiry", "direct translation start and 24-hour retention",
    "configured owner alert delivery"],
};
await writeFile(`${base}/manifest.json`, JSON.stringify(manifest, null, 2) + "\n");
console.log(JSON.stringify({ updated: changed, preservedHomepageAndEngine: true }, null, 2));
