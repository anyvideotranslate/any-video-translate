import {build} from "../artifacts/api-server/node_modules/esbuild/lib/main.js";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {spawnSync} from "node:child_process";
const dir=await mkdtemp(join(tmpdir(),"billing-maintenance-"));
try {
  const gate=join(dir,"gate.mjs"),wallets=join(dir,"wallets.mjs");
  await build({entryPoints:["artifacts/api-server/src/lib/billing-maintenance.ts"],bundle:true,platform:"node",format:"esm",outfile:gate,
    plugins:[{name:"read-only-config-fixture",setup(b){
      b.onResolve({filter:/^\.\/billing-units$/},()=>({path:"configuration",namespace:"fixture"}));
      b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:
        `export async function billingConfiguration(){return{active:false,paused:true,version:1}}`,loader:"js"}));
    }}]});
  await build({entryPoints:["artifacts/api-server/src/lib/billing-cutover-wallets.ts"],bundle:true,platform:"node",format:"esm",outfile:wallets});
  const tests=join(dir,"tests.mjs");
  await writeFile(tests,`
import test from"node:test";import assert from"node:assert/strict";
import{isBillingWrite,billingMaintenanceGate,billingStatus,BILLING_MAINTENANCE_MESSAGE}from"./gate.mjs";
import{convertWallet,restoreWallet}from"./wallets.mjs";
for(const path of ["/translation/jobs","/translation/previews","/translation/upload-intents","/translation/previews/"+ "a".repeat(32)+"/quote","/translation/jobs/"+ "a".repeat(32)+"/correct","/web/quote","/credits/web-starter","/credits/redeem-tester-code","/guest/session","/admin/african/grants","/admin/african/welcome","/admin/african/tester-codes"])
test("pauses "+path,()=>assert.equal(isBillingWrite("POST",path),true));
for(const [method,path]of[["GET","/pricing"],["GET","/languages"],["GET","/credits"],["GET","/credits/history"],["GET","/account"],["PATCH","/account"],["GET","/web/library"],["GET","/web/media/x/video"],["POST","/web/jobs/x/watched"],["POST","/admin/sign-in"],["POST","/translation/jobs/"+ "a".repeat(32)+"/stop"]])
test("keeps "+method+" "+path,()=>assert.equal(isBillingWrite(method,path),false));
test("encoded/case-insensitive financial paths stay paused",()=>assert.ok(isBillingWrite("POST","/%54RANSLATION/jobs")));
test("gate returns exact friendly response before calling next",async()=>{let next=false;const headers={};const res={setHeader(k,v){headers[k]=v},status(n){this.statusCode=n;return this},json(body){this.body=body;return this}};await billingMaintenanceGate({method:"POST",path:"/translation/jobs"},res,()=>{next=true});assert.equal(next,false);assert.equal(res.statusCode,503);assert.equal(res.body.error,BILLING_MAINTENANCE_MESSAGE);assert.equal(headers["Retry-After"],"15");});
test("public status contains no balances or identities",async()=>{const res={setHeader(){},json(body){this.body=body}};await billingStatus({},res);assert.deepEqual(Object.keys(res.body).sort(),["message","paused","unitVersion"]);assert.equal(res.body.paused,true)});
function fixture(before=5){let amount=before;const calls=[],states=[],keys=new Set();return{calls,states,get amount(){return amount},io:{async read(){return amount},async adjust(user,n,key){calls.push({n,key});if(!keys.has(key)){amount+=n;keys.add(key)}},async mark(key,state){states.push(state)}},wallet:{operation_key:"seconds:test:wallet",user_id:"synthetic",before_amount:before,expected_amount:before*60,status:"prepared"}}}
test("measured conversion and exact undo preserve five minutes",async()=>{const f=fixture();await convertWallet(f.wallet,f.io);assert.equal(f.amount,300);assert.deepEqual(f.states,["submitted","verified"]);await restoreWallet({...f.wallet,status:"verified"},f.io);assert.equal(f.amount,5);assert.deepEqual(f.calls.map(c=>c.n),[295,-295])});
test("verified resume never multiplies twice",async()=>{const f=fixture();await convertWallet(f.wallet,f.io);await convertWallet({...f.wallet,status:"verified"},f.io);assert.equal(f.amount,300);assert.equal(f.calls.length,1)});
test("crash after provider commit resumes using after-read",async()=>{const f=fixture();await f.io.adjust("synthetic",295,"seconds:test:wallet");await convertWallet({...f.wallet,status:"submitted"},f.io);assert.equal(f.calls.length,1);assert.equal(f.states.at(-1),"verified")});
test("uncertain dispatch with original amount is quarantined, not retried",async()=>{const f=fixture();await assert.rejects(convertWallet({...f.wallet,status:"submitted"},f.io));assert.equal(f.calls.length,0)});
test("changed wallet aborts before any adjustment",async()=>{const f=fixture();await f.io.adjust("synthetic",1,"external");await assert.rejects(convertWallet(f.wallet,f.io));assert.equal(f.calls.length,1)});
test("post-conversion spending cannot be undone to the old backup",async()=>{const f=fixture();await convertWallet(f.wallet,f.io);await f.io.adjust("synthetic",-6,"debit");await assert.rejects(restoreWallet({...f.wallet,status:"verified"},f.io));assert.equal(f.amount,294)});
test("zero wallet records proof without a provider write",async()=>{const f=fixture(0);await convertWallet(f.wallet,f.io);assert.equal(f.calls.length,0);assert.equal(f.states.at(-1),"verified")});
`);
  const child=spawnSync(process.execPath,["--test",tests],{stdio:"inherit",cwd:resolve(".")});
  process.exitCode=child.status??1;
}finally{await rm(dir,{recursive:true,force:true})}
