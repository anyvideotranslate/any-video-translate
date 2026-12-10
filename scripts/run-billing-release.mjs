import {resolve} from "node:path";
import {readFile,access} from "node:fs/promises";
const root=process.cwd(),release=resolve(root,"artifacts/api-server/dist/billing-release");
const metadata=JSON.parse(await readFile(resolve(release,"manifest.json"),"utf8"));
if(!["maintenance","seconds"].includes(metadata.phase)||metadata.isolated!==true)throw Error("Approved billing build is missing.");
await access(resolve(release,"worker/main.py"));
// An approved worker is launched from its own directory. Do not replace the
// shared source tree or read the independently modified development worker.
process.env.NODE_ENV="production";
process.env.BILLING_WORKER_ROOT=resolve(release,"worker");
await import(resolve(root,"artifacts/api-server/dist/index.mjs"));
