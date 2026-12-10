import {mkdtemp,readFile,writeFile,cp,mkdir,symlink,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve,relative,dirname} from "node:path";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
const phase=process.argv[2];
const installApi=process.argv.includes("--install-api");
const installWeb=process.argv.includes("--install-web");
const verifyPreparations=process.argv.includes("--verify-preparations");
const sourcesOnly=process.argv.includes("--check-sources-only");
if(!["maintenance","seconds"].includes(phase))throw Error("Explicit maintenance or seconds phase required.");
const root=process.cwd(),shadow=await mkdtemp(join(tmpdir(),"billing-release-"));
function run(command,args,cwd){
  const result=spawnSync(command,args,{cwd,stdio:"inherit",env:{...process.env,PORT:process.env.PORT||"3000",BASE_PATH:process.env.BASE_PATH||"/"}});
  if(result.status!==0)throw Error("Isolated release build failed.");
}
try{
  // Only build inputs are cloned. No source in the shared workspace is replaced.
  for(const artifact of ["api-server","avt-website"]){
    const dest=join(shadow,"artifacts",artifact);await mkdir(dest,{recursive:true});
    await cp(join(root,"artifacts",artifact),dest,{recursive:true,filter:source=>
      !relative(join(root,"artifacts",artifact),source).split("/").some(s=>["node_modules","dist","python-deps","src"].includes(s))});
    await symlink(join(root,"artifacts",artifact,"node_modules"),join(dest,"node_modules"));
  }
  await symlink(join(root,"node_modules"),join(shadow,"node_modules"));
  await symlink(join(root,"lib"),join(shadow,"lib"));
  // Python helpers resolve __file__; a symlink silently re-imports the shared
  // worker and defeats frozen-source validation.
  await cp(join(root,"scripts"),join(shadow,"scripts"),{recursive:true,filter:source=>
    !relative(join(root,"scripts"),source).split("/").some(s=>["node_modules","__pycache__"].includes(s))});
  await symlink(join(root,"scripts/node_modules"),join(shadow,"scripts/node_modules"));
  await cp(join(root,"tsconfig.base.json"),join(shadow,"tsconfig.base.json"));
  const manifest=JSON.parse(await readFile("release-inputs/billing-seconds/manifest.json","utf8"));
  for(const item of manifest.files){
    const content=await readFile(`release-inputs/billing-seconds/${item.file}`,"utf8");
    if(createHash("sha256").update(content).digest("hex")!==item.sha256)throw Error("Pinned source checksum mismatch.");
    for(const [path,text]of Object.entries(JSON.parse(content))){
      if(!manifest.overlays.includes(path)&&!path.startsWith("artifacts/")&&!path.startsWith("services/"))throw Error("Unexpected pinned path.");
      const dest=join(shadow,path);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,text);
    }
  }
  await writeFile(join(shadow,"artifacts/api-server/src/lib/billing-release-phase.ts"),
    `export const billingReleasePhase: string = ${JSON.stringify(phase)};\n`);
  // Scope both the Python launch and read-only policy/catalog paths to the
  // approved worker. These substitutions only touch the disposable clone.
  const backend=join(shadow,"artifacts/api-server/src/lib/translation-backend.ts");
  const backendSource=await readFile(backend,"utf8");
  if(!backendSource.includes('cwd: path.join(root, "services/translation-worker")'))throw Error("Worker launch source changed; review isolation.");
  await writeFile(backend,backendSource.replace('cwd: path.join(root, "services/translation-worker")',
    'cwd: process.env.BILLING_WORKER_ROOT || path.join(root, "services/translation-worker")'));
  for(const [file,anchor]of [
    ["translation-policy.ts",'[resolve(process.cwd(), "services/translation-worker/translation_policy.json"),'],
    ["language-catalog.ts",'[resolve(process.cwd(), "services/translation-worker"),'],
    ["african-languages.ts",'[resolve(process.cwd(), "services/translation-worker/language_providers.json"),'],
  ]){
    const path=join(shadow,"artifacts/api-server/src/lib",file),source=await readFile(path,"utf8");
    if(!source.includes(anchor))throw Error("Policy/catalog source changed; review isolation.");
    const newAnchor=file==="african-languages.ts"
      ? '[...(process.env.BILLING_WORKER_ROOT ? [resolve(process.env.BILLING_WORKER_ROOT,"language_providers.json")] : []),resolve(process.cwd(), "services/translation-worker/language_providers.json"),'
      : file==="translation-policy.ts"
      ? '[...(process.env.BILLING_WORKER_ROOT ? [resolve(process.env.BILLING_WORKER_ROOT,"translation_policy.json")] : []),resolve(process.cwd(), "services/translation-worker/translation_policy.json"),'
      : '[...(process.env.BILLING_WORKER_ROOT ? [process.env.BILLING_WORKER_ROOT] : []),resolve(process.cwd(), "services/translation-worker"),';
    await writeFile(path,source.replace(anchor,newAnchor));
  }
  if(verifyPreparations||sourcesOnly){
    // Exercise the source that Publish actually builds, not just the shared tree.
    const tsc=join(root,"node_modules/typescript/bin/tsc");
    for(const artifact of ["api-server","avt-website"])
      run(process.execPath,[tsc,"--noEmit","--incremental","false","-p","tsconfig.json"],
        join(shadow,"artifacts",artifact));
    if(!sourcesOnly){
    const loader=join(root,"scripts/node_modules/tsx/dist/loader.mjs");
    run(process.execPath,["--import",loader,"--experimental-test-module-mocks","--test",
      ...["translation-quota-sql","trial-limit-alerts","owner-alert-configuration","translation-proxy-quotes"]
        .map(name=>join(shadow,"artifacts/api-server/test",`${name}.test.mjs`)),
      ...["translate-flow","translate-flow-controller"]
        .map(name=>join(shadow,"artifacts/avt-website/tests",`${name}.test.mjs`)),
    ],shadow);
     await mkdir(join(shadow,"artifacts/blank-expo-app/lib"),{recursive:true});
     await cp(join(root,"artifacts/blank-expo-app/lib/bundled-languages.json"),
       join(shadow,"artifacts/blank-expo-app/lib/bundled-languages.json"));
      const result=spawnSync("python3",[join(root,"scripts/worker-regression-check.py"),join(shadow,"services/translation-worker")],{
      cwd:join(shadow,"services/translation-worker"),stdio:"inherit",
      env:{...process.env,PYTHONDONTWRITEBYTECODE:"1",
        PYTHONPATH:join(root,"artifacts/api-server/python-deps")},
    });
    if(result.status!==0)throw Error("Frozen worker preparation tests failed.");
    }
  }
  if(!sourcesOnly){
  run(process.execPath,["build.mjs"],join(shadow,"artifacts/api-server"));
  run("pnpm",["exec","vite","build"],join(shadow,"artifacts/avt-website"));
  run(process.execPath,["scripts/prerender.mjs"],join(shadow,"artifacts/avt-website"));
  // API and web production builders can run in parallel. Their staging outputs
  // must not delete/overwrite each other's in-progress files.
  const output=join(root,"generated-artifacts","seconds-billing","build",
    phase+(installApi?"-api":installWeb?"-web":""));
  await rm(output,{recursive:true,force:true});await mkdir(output,{recursive:true});
  await cp(join(shadow,"artifacts/api-server/dist"),join(output,"api"),{recursive:true});
  await cp(join(shadow,"artifacts/avt-website/dist/public"),join(output,"web"),{recursive:true});
  await cp(join(shadow,"services/translation-worker"),join(output,"worker"),{recursive:true});
  await writeFile(join(output,"manifest.json"),JSON.stringify({phase,source:manifest,isolated:true},null,2));
  if(installApi||installWeb){
    // Production outputs only, never source or schemas. Publishing uses these
    // conventional artifact output paths rather than ignored test reports.
    if(installWeb)await cp(join(output,"web"),join(root,"artifacts/avt-website/dist/public"),{recursive:true});
    if(installApi){
      await cp(join(output,"api"),join(root,"artifacts/api-server/dist"),{recursive:true});
      const shipped=join(root,"artifacts/api-server/dist/billing-release");
      await mkdir(shipped,{recursive:true});
      await cp(join(output,"worker"),join(shipped,"worker"),{recursive:true});
      await cp(join(output,"manifest.json"),join(shipped,"manifest.json"));
    }
  }
  console.log(`Verified isolated ${phase} build: ${relative(root,output)}`);
  }
}finally{await rm(shadow,{recursive:true,force:true})}
