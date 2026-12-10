// One-shot, explicitly scoped update. Never rebuild snapshots from the shared tree.
import { readFile, writeFile, access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, normalize, extname } from "node:path";
const dir = "release-inputs/billing-seconds";
const hash = text => createHash("sha256").update(text).digest("hex");
const manifest = JSON.parse(await readFile(`${dir}/manifest.json`, "utf8"));
if (manifest.approvedCombinedRelease) {
  const paths=process.argv.slice(2);
  if(!paths.length)throw Error("Combined inputs already updated. Pass only explicitly reviewed source paths.");
  const audioOnlyAdditions = [
    "artifacts/avt-website/src/lib/media-tracks.ts",
    "services/translation-worker/test_audio_only_options.py",
  ];
  const languageDetectionAdditions = [
    "services/translation-worker/language_script_evidence.py",
    "services/translation-worker/test_language_script_evidence.py",
  ];
  for(const path of paths) {
    const group=path.startsWith("services/")?"worker":path.startsWith("artifacts/api-server/")?"api":"web";
     if((!manifest.approvedCombinedRelease.changed[group].includes(path) &&
         !audioOnlyAdditions.includes(path) && !languageDetectionAdditions.includes(path)) ||
      ["pipeline.py","spitch_api.py","intron_comparison_provider.py"].some(p=>path.endsWith("/"+p)))
      throw Error(`Source is outside the approved refresh scope: ${path}`);
    const file=`${dir}/${group}.json`,text=await readFile(file,"utf8");
    const item=manifest.files.find(p=>p.file===`${group}.json`);
    if(hash(text)!==item.sha256)throw Error("Pinned input checksum mismatch.");
    const sources=JSON.parse(text);sources[path]=await readFile(path,"utf8");
     if (!manifest.approvedCombinedRelease.changed[group].includes(path))
       manifest.approvedCombinedRelease.changed[group].push(path);
    const next=JSON.stringify(sources);
    await writeFile(file,next);item.sha256=hash(next);item.count=Object.keys(sources).length;
  }
  const scope = paths.some(path => /(?:progressive_language|language_script_evidence)\.py$/.test(path))
    ? "bounded Indian script evidence and ranked uncertain-source choices"
    : "content-based audio-only dub options and pre-billing subtitle guards";
  if (!manifest.approvedCombinedRelease.scope.includes(scope)) manifest.approvedCombinedRelease.scope.push(scope);
  await writeFile(`${dir}/manifest.json`,JSON.stringify(manifest,null,2)+"\n");
  console.log("Refreshed only explicitly reviewed sources:",paths.join(", "));
  process.exit(0);
}
const expected = {
  api:"94a6027d4e3b5827a26c3e0c75972fcf6f5151cd58e217c2a9901ed2e1a3176b",
  web:"000bf49658811d71147e0230b2b7068da862ce0c5a57a5296bf7f4ffb2224fef",
  worker:"29c316776054762ca2a98b64501fe6c842e00a40a353a49f7454395da6202d48",
};
const approved = {
  api: [
    "lib/preparation-admission.ts","lib/translation-policy.ts","routes/internal-billing.ts",
    "routes/translation-proxy.ts","routes/web-translator.ts","lib/web-translation-history.ts",
    "lib/revenuecat-credits.ts","routes/credits.ts",
  ].map(p=>`artifacts/api-server/src/${p}`),
  web: [
    "components/home/SiteFooter.tsx","components/home/SiteHeader.tsx",
    "components/home-v2/HomeV2.tsx","components/home-v2/home-v2.css",
    "components/translate/ActiveJob.tsx","components/translate/JobCard.tsx",
    "components/translate/MediaPlayer.tsx","components/translate/RecentList.tsx",
    "components/translate/StopTranslation.tsx","components/translate/UploadForm.tsx",
    "components/translate/TranslateOptions.tsx","components/translate/translate-options.css",
    "components/translate/WrongLanguage.tsx","components/translate/useJobCompletion.ts",
    "lib/credits.ts","lib/jobs.ts","lib/translate-flow.ts",
    "pages/home.tsx","pages/translate.tsx","pages/watch.tsx",
  ].map(p=>`artifacts/avt-website/src/${p}`),
  worker: [
    "main.py","preparation_storage.py","translation_previews.py","translation_policy.py",
    "video_jobs.py","job_storage.py","audio_output.py","video_render.py",
    "test_translation_previews.py","test_preparation_storage.py","test_audio_output.py",
    "test_job_storage.py","test_video_jobs_cancel.py",
  ].map(p=>`services/translation-worker/${p}`),
};
const groups={}, before={}, previousFiles={};
for (const group of Object.keys(expected)) {
  const text=await readFile(`${dir}/${group}.json`,"utf8");
  if(hash(text)!==expected[group])throw Error(`${group}: baseline changed; stop for review.`);
  before[group]=JSON.parse(text);groups[group]={...before[group]};
  previousFiles[group]=hash(text);
  for(const path of approved[group]) groups[group][path]=await readFile(path,"utf8");
}
// Add only missing source dependencies. Existing pinned modules are never silently refreshed.
for (const group of ["api","web"]) {
  const root=group==="api"?"artifacts/api-server/src/":"artifacts/avt-website/src/";
  const queue=[...approved[group]];
  for(let i=0;i<queue.length;i++) {
    const path=queue[i], text=groups[group][path];
    for(const match of text.matchAll(/(?:from\s*|import\s*)["']([^"']+)["']/g)) {
      const spec=match[1];
      if(!spec.startsWith(".")&&!spec.startsWith("@/"))continue;
      const base=spec.startsWith("@/")?root+spec.slice(2):normalize(join(dirname(path),spec));
      const candidates=extname(base)?[base]:[base+".ts",base+".tsx",base+".css",base+"/index.ts",base+"/index.tsx"];
      let dependency;
      for(const candidate of candidates) {try{await access(candidate);dependency=candidate;break;}catch{}}
      if(!dependency||groups[group][dependency]!==undefined)continue;
      if(!dependency.startsWith(root))throw Error(`Unexpected dependency ${dependency}`);
      groups[group][dependency]=await readFile(dependency,"utf8");
      approved[group].push(dependency);queue.push(dependency);
    }
  }
}
const changed={},preserved={};
for(const group of Object.keys(groups)) {
  changed[group]=[...new Set([...manifest.approvedPreparationRelease.changed[group],...approved[group]])].sort();
  const keep=Object.keys(before[group]).filter(p=>!changed[group].includes(p)).sort();
  preserved[group]=hash(JSON.stringify(keep.map(p=>[p,before[group][p]])));
  if(hash(JSON.stringify(keep.map(p=>[p,groups[group][p]])))!==preserved[group])
    throw Error(`${group}: unrelated source changed`);
}
// These contain unrelated provider/timing changes in the working tree. Preserve the approved versions.
for(const path of ["pipeline.py","spitch_api.py","intron_comparison_provider.py"]) {
  const key=`services/translation-worker/${path}`;
  if(groups.worker[key]!==before.worker[key])throw Error(`Protected engine input changed: ${path}`);
}
manifest.approvedCombinedRelease={
  previousFiles,changed,preserved,
  scope:["durable preparation recovery and visible-screen heartbeat",
    "Back/resume balance refresh without starter-balance replay",
    "dub/subtitle choice, additive quotes and exact 0–50% audio mix",
    "original-format audio output and its player/export dependencies",
    "clickable balance, always-visible language pair and approved one-row-tab homepage",
    "retain previously approved failure UI, daily safeguards and owner alert delivery"],
};
for(const group of Object.keys(groups)) {
  const text=JSON.stringify(groups[group]);
  await writeFile(`${dir}/${group}.json`,text);
  const item=manifest.files.find(p=>p.file===`${group}.json`);
  item.sha256=hash(text);item.count=Object.keys(groups[group]).length;
}
await writeFile(`${dir}/manifest.json`,JSON.stringify(manifest,null,2)+"\n");
console.log(JSON.stringify({updated:approved,protectedEngineUnchanged:true},null,2));
