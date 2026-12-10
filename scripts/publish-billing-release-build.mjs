import {readFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {resolve} from "node:path";
const artifact=process.argv[2];
if(!["api","web"].includes(artifact))throw Error("Specify api or web.");
const {phase}=JSON.parse(await readFile("release-inputs/billing-seconds/phase.json","utf8"));
if(!["maintenance","seconds"].includes(phase))throw Error("Invalid approved release phase.");
let result=spawnSync(process.execPath,["scripts/build-billing-release.mjs",phase,`--install-${artifact}`],{stdio:"inherit",env:process.env});
if(result.status!==0)process.exit(result.status??1);
if(artifact==="api"){
  // Dependency installation only. Never schema or financial data mutations.
  result=spawnSync("uv",["pip","install","--target","python-deps","--python","python3","-r",
    "dist/billing-release/worker/requirements.txt"],
    {cwd:resolve("artifacts/api-server"),stdio:"inherit",env:process.env});
  if(result.status!==0)process.exit(result.status??1);
}
