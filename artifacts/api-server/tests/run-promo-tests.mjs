import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Bundle only the test process. Production modules are never modified.
// Stub remote currency/identity calls; promotional SQL uses the real dev DB.
const directory = await mkdtemp(join(tmpdir(),"avt-promo-tests-"));
try {
  const out = join(directory,"tests.mjs");
  await build({
    entryPoints: ["tests/promo-minutes.test.mjs"], bundle:true, platform:"node", format:"esm", outfile:out,
    banner:{js:`import {createRequire} from "node:module";const require=createRequire(${JSON.stringify(join(process.cwd(),"package.json"))});`},
    plugins:[{name:"isolated-provider-stubs",setup(b) {
      b.onResolve({filter:/^@clerk\/express$/},()=>({path:"clerk-fixture",namespace:"fixture"}));
      b.onLoad({filter:/.*/,namespace:"fixture"},()=>({loader:"ts",contents:`
         export const getAuth=req=>({userId:req.header("x-test-user")||null,
           sessionId:req.header("x-test-session")||(req.header("x-test-user")?"fixture-session-"+req.header("x-test-user"):null)});
        function user(id,email,verified=true){return {id,banned:false,locked:false,
          primaryEmailAddress:{emailAddress:email,verification:{status:verified?"verified":"unverified"}}};}
        export const clerkClient={users:{
           async getUser(id){const u=user(id,["fixture-admin","fixture-unverified","fixture-banned","fixture-locked"].includes(id)
             ?"admin@anyvideotranslate.com":"ordinary@example.invalid",id!=="fixture-unverified");
             u.banned=id==="fixture-banned";u.locked=id==="fixture-locked";return u;},
          async getUserList({emailAddress}){return {data:[user("promo-admin-api-fixture",emailAddress[0])]};}
        }};
      `}));
      b.onLoad({filter:/\/revenuecat-credits\.ts$/},()=>({loader:"ts",contents:`
        export const calls = [];
        const balances=new Map(),applied=new Set();
        export async function getRevenueCatMinutes(id) { return balances.get(id)??100; }
        export async function adjustRevenueCatMinutes(id,amount,key) {
          if(!applied.has(key)){applied.add(key);calls.push({id,amount,key});balances.set(id,(balances.get(id)??100)+amount);}
        }
      `}));
      b.onLoad({filter:/\/owner-testing\.ts$/},()=>({loader:"ts",contents:
        "export const OWNER_TEST_AVAILABLE_MINUTES=10000;export async function hasOwnerTestingAccess(){return false;}"}));
      b.onLoad({filter:/\/logger\.ts$/},()=>({loader:"ts",contents:
        "export const logger={info(){},warn(){},error(){}};"}));
    }}],
  });
  const result = spawnSync(process.execPath,["--test",out],{stdio:"inherit",env:process.env});
  process.exitCode = result.status ?? 1;
} finally { await rm(directory,{recursive:true,force:true}); }
