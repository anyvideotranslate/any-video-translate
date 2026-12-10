// Preparation only. Publishing never needs Git and never swaps the shared tree.
import {execFileSync} from "node:child_process";
import {mkdir,writeFile,readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
const tree="bf2759e9378e0677ec8dc5e67686be779ecbb96b";
const groups={
  api:"artifacts/api-server/src/",
  web:"artifacts/avt-website/src/",
  worker:"services/translation-worker/",
};
const overlays=[
  "artifacts/api-server/src/app.ts",
  ...["billing-cutover","billing-cutover-provider","billing-cutover-wallets","billing-maintenance","billing-units","billing-release-phase","minute-history","minute-history-state","revenuecat-credits","translation-billing"].map(n=>`artifacts/api-server/src/lib/${n}.ts`),
  ...["account","admin","credits","billing-cutover"].map(n=>`artifacts/api-server/src/routes/${n}.ts`),
  ...["App.tsx","components/BillingMaintenance.tsx","components/home/SiteHeader.tsx","lib/credits.ts","pages/minutes.tsx","pages/translate.tsx"].map(n=>`artifacts/avt-website/src/${n}`),
];
await mkdir("release-inputs/billing-seconds",{recursive:true});
const manifest={tree,overlays,files:[]};
for(const [group,prefix]of Object.entries(groups)){
  const paths=execFileSync("git",["ls-tree","-r","--name-only",tree,"--",prefix],{encoding:"utf8"}).trim().split("\n");
  const files={};
  for(const path of paths){
    if(!/\.(ts|tsx|js|mjs|json|css|py|txt)$/.test(path))continue;
    files[path]=execFileSync("git",["show",`${tree}:${path}`],{encoding:"utf8",maxBuffer:4*1024*1024});
  }
  for(const path of overlays.filter(p=>p.startsWith(prefix)))files[path]=await readFile(path,"utf8");
  const content=JSON.stringify(files);
  const file=`${group}.json`;
  await writeFile(`release-inputs/billing-seconds/${file}`,content);
  manifest.files.push({file,sha256:createHash("sha256").update(content).digest("hex"),count:Object.keys(files).length});
}
await writeFile("release-inputs/billing-seconds/manifest.json",JSON.stringify(manifest,null,2));
console.log(JSON.stringify({portable:true,baseline:tree,groups:manifest.files}));
