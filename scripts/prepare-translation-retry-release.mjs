// Refresh only the retry/refund delta in the pinned production inputs.
// Never copy complete development API/worker files over the release baseline.
import {readFile, writeFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
const dir = "release-inputs/billing-seconds";
const hash = text => createHash("sha256").update(text).digest("hex");
const manifest = JSON.parse(await readFile(`${dir}/manifest.json`, "utf8"));
if (manifest.translationRetryFix) {
  if (process.argv[2] !== "--finalize-billing-wiring") throw Error("Retry-fix inputs already prepared; review before refreshing.");
  const file = `${dir}/worker.json`, text = await readFile(file,"utf8");
  const item = manifest.files.find(x => x.file === "worker.json");
  if (hash(text) !== item.sha256) throw Error("Pinned input checksum mismatch");
  const sources = JSON.parse(text), path = "services/translation-worker/video_jobs.py";
  const before = '        return await _release_credit_hold_for(job.owner_id, job.id, system_failure=job.stage == "error")';
  const after = '        return await _release_credit_hold_for(job.owner_id, job.id,\n            system_failure=job.stage in {"failed", "error"} and not job.stop_requested)';
  if (sources[path].split(before).length !== 2 || !(await readFile(path,"utf8")).includes(after))
    throw Error("Unexpected billing-wiring source; refusing refresh");
  sources[path] = sources[path].replace(before,after);
  const test = "services/translation-worker/test_bounded_translation.py";
  sources[test] = await readFile(test,"utf8");
  const next = JSON.stringify(sources);
  item.sha256 = hash(next);
  await writeFile(file,next);
  await writeFile(`${dir}/manifest.json`,JSON.stringify(manifest,null,2)+"\n");
  console.log("Finalized only the failure-stage predicate and its new regression test.");
  process.exit(0);
}
const api = [
  "artifacts/api-server/src/lib/translation-billing.ts",
  "artifacts/api-server/src/lib/promo-minutes.ts",
  "artifacts/api-server/src/routes/internal-billing.ts",
];
const worker = [
  "audio_output.py", "pipeline.py", "translation_v2.py", "translation_v2_client.py",
  "translation_v2_grouped.py", "translation_v2_jobs.py", "translation_v2_numbers.py",
  "video_jobs.py", "video_render.py", "processing_deadlines.py", "translation_retry_policy.py",
  "test_bounded_translation.py", "test_translation_v2.py", "test_translation_v2_grouped.py",
  "test_translation_v2_experiments.py",
].map(name => `services/translation-worker/${name}`);
function scopedDelta(original, patch, path) {
  const hunks = patch.split(/^@@ .* @@.*\n/m).slice(1);
  if (!hunks.length) throw Error(`No scoped delta: ${path}`);
  for (const hunk of hunks) {
    let old = "", next = "";
    for (const line of hunk.split("\n")) {
      if (line.startsWith(" ")) {old += line.slice(1)+"\n"; next += line.slice(1)+"\n";}
      else if (line.startsWith("-")) old += line.slice(1)+"\n";
      else if (line.startsWith("+")) next += line.slice(1)+"\n";
    }
    if (!old || original.split(old).length !== 2)
      throw Error(`Pinned context differs; refusing unrelated refresh: ${path}`);
    original = original.replace(old, next);
  }
  return original;
}
const pending = [];
const preserved = {};
for (const [group, paths] of [["api",api],["worker",worker]]) {
  const file = `${dir}/${group}.json`, text = await readFile(file, "utf8");
  const item = manifest.files.find(x => x.file === `${group}.json`);
  if (hash(text) !== item.sha256) throw Error("Pinned input checksum mismatch");
  const sources = JSON.parse(text);
  const untouched = Object.keys(sources).filter(path => !paths.includes(path)).sort();
  preserved[group] = hash(JSON.stringify(untouched.map(path => [path, sources[path]])));
  for (const path of paths) {
    if (!(path in sources)) {
      if (group !== "worker" || !["processing_deadlines.py","translation_retry_policy.py","test_bounded_translation.py"].includes(path.split("/").at(-1)))
        throw Error(`Unapproved new source ${path}`);
      sources[path] = await readFile(path, "utf8");
    } else {
      const patch = execFileSync("git", ["diff","--no-ext-diff","--unified=3","HEAD","--",path], {encoding:"utf8"});
      sources[path] = scopedDelta(sources[path], patch, path);
    }
  }
  if (preserved[group] !== hash(JSON.stringify(untouched.map(path => [path,sources[path]]))))
    throw Error("An unrelated pinned input changed");
  const next = JSON.stringify(sources);
  item.sha256 = hash(next);
  item.count = Object.keys(sources).length;
  pending.push([file,next]);
}
manifest.translationRetryFix = {
  scope: "Bounded translation validation, Unicode/written-Arabic number comparison, progress deadlines and full system-failure compensation",
  guestBackendIncluded: false, api, worker, preserved,
  requiredMigration: [
    "ALTER TABLE translation_credit_reservations ADD COLUMN system_failure_refund boolean NOT NULL DEFAULT false;",
    "ALTER TABLE translation_credit_reservations ADD COLUMN refunded_promo_minutes integer NOT NULL DEFAULT 0;",
  ],
  noPublishWithoutMigrationReview: true,
};
for (const [file,text] of pending) await writeFile(file,text);
await writeFile(`${dir}/manifest.json`,JSON.stringify(manifest,null,2)+"\n");
console.log(JSON.stringify(manifest.translationRetryFix,null,2));
