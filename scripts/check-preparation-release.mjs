import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const dir = "release-inputs/billing-seconds";
const manifest = JSON.parse(await readFile(`${dir}/manifest.json`, "utf8"));
const hash = value => createHash("sha256").update(value).digest("hex");
// Digests of all original inputs outside the explicit approved path list.
const preserved = manifest.approvedCombinedRelease?.preserved ?? {
  api: "5f79ee557817e2a2a2dc5a8ba6a09320c286030407e09fba0b828bd306403814",
  web: "498c46af68d2a0dfd8abfa906fa02dd9c4a5dfeac4529a1638cec5d1c3e1b408",
  worker: "ede34ac0c70a4264b341490f076f3bce883e9bc9b8444aee18bf85acb2476e5c",
};
const groups = {};
for (const group of Object.keys(preserved)) {
  const text = await readFile(`${dir}/${group}.json`, "utf8");
  const entry = manifest.files.find(item => item.file === `${group}.json`);
  assert.equal(hash(text), entry.sha256, `${group}: pinned checksum`);
  groups[group] = JSON.parse(text);
  assert.equal(Object.keys(groups[group]).length, entry.count);
  const changed = (manifest.approvedCombinedRelease ?? manifest.approvedPreparationRelease).changed[group];
  const keep = Object.keys(groups[group]).filter(path => !changed.includes(path)).sort();
  assert.equal(hash(JSON.stringify(keep.map(path => [path, groups[group][path]]))), preserved[group],
    `${group}: unrelated pinned inputs changed`);
}
const source = (group, suffix) => {
  const paths = Object.keys(groups[group]).filter(path => path.endsWith("/" + suffix));
  assert.equal(paths.length, 1, suffix);
  return groups[group][paths[0]];
};
for (const text of Object.values(groups.api)) assert.doesNotMatch(text, /\btranslation_test_quota\b/);
assert.match(source("api", "translation-test-quota.ts"), /kind==="job"\?20:60/);
assert.match(source("api", "translation-test-quota.ts"), /kind==="job"\?40:120/);
assert.match(source("api", "translation-proxy.ts"), /hasTrialTesterAccess\(userId\)/);
assert.match(source("api", "preparation-admission.ts"), /fingerprint=\$4/);
assert.match(source("api", "preparation-admission.ts"), /state='consumed' OR \(state='pending' AND expires_at>now\(\)\)/);
assert.match(source("api", "trial-cost-safety.ts"), /,300\)/);
assert.match(source("api", "src/index.ts"), /startProviderAlertDelivery\(\)/);
assert.match(source("api", "provider-alerts.ts"), /ownerAlertConfiguration\(\)/);
assert.match(source("worker", "translation_previews.py"), /PREVIEW_TTL = 30 \* 60/);
assert.match(source("worker", "translation_previews.py"), /hashlib\.sha256\(\)/);
assert.match(source("worker", "video_jobs.py"), /await admission\(prepared, "consume"\)/);
assert.match(source("worker", "video_jobs.py"), /PREVIEWS\.pop\(prepared.id, None\)/);
assert.match(source("worker", "video_jobs.py"), /RESULT_TTL_SEC = 24 \* 60 \* 60/);
assert.match(source("web", "UploadForm.tsx"), /Starting translation…/);
assert.match(source("web", "UploadForm.tsx"), /Deleted automatically 24 hours after it’s finished\./);
assert.match(source("web", "translate-flow.ts"), /statusOf\(e\) === 409/);
assert.match(source("web", "PendingPreparations.tsx"), /Cancel it/);
if (manifest.approvedCombinedRelease) {
  assert.match(source("worker","preparation_storage.py"), /avt-preparations/);
  assert.match(source("worker","main.py"), /initialize_preparations/);
  assert.match(source("worker","video_jobs.py"), /original_audio_percent/);
  assert.match(source("worker","audio_output.py"), /output_extension/);
  assert.match(source("worker","audio_output.py"), /require_dubbable_tracks/);
  assert.match(source("worker","video_jobs.py"), /require_dubbable_tracks\(tracks, add_subtitles, subtitles_only\)/);
  assert.match(source("worker","translation_previews.py"), /"has_video": preview.has_video/);
  assert.match(source("web","TranslateOptions.tsx"), /audioOnly/);
  assert.match(source("web","media-tracks.ts"), /isoTracks/);
  assert.match(source("web","credits.ts"), /pageshow/);
  assert.match(source("web","TranslateOptions.tsx"), /max=\{50\} step=\{5\}/);
  assert.match(source("web","home-v2.css"), /flex-wrap:\s*nowrap/);
}
console.log(manifest.approvedLiveRelease
  ? "Combined live release scope verified: all current backend inputs included; unrelated website/homepage sources preserved."
  : "Frozen release scope verified: unrelated engine protected; combined options, audio, homepage, recovery and previous safeguards present.");
