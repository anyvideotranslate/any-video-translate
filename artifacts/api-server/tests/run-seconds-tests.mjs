// Real SQL in a disposable namespace; no shared billing tables or providers are
// mutated. This is test setup, not a migration or unit conversion.
import { build } from "esbuild";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
const requireDb = createRequire(resolve("../../lib/db/package.json"));
const {Pool} = requireDb("pg");
const admin = new Pool({connectionString:process.env.DATABASE_URL,max:1});
const schema = `seconds_test_${randomUUID().replaceAll("-","")}`;
const directory = await mkdtemp(join(tmpdir(),"seconds-tests-"));
try {
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const out = join(directory,"tests.mjs");
  await build({entryPoints:["tests/seconds-billing.test.mjs"],bundle:true,platform:"node",format:"esm",outfile:out,
    banner:{js:`import{createRequire as bundleCreateRequire}from"node:module";const require=bundleCreateRequire(${JSON.stringify(resolve("package.json"))});`},
    plugins:[{name:"isolated-seconds",setup(b){
      b.onResolve({filter:/^@workspace\/db$/},()=>({path:"test-db",namespace:"seconds"}));
      b.onLoad({filter:/.*/,namespace:"seconds"},()=>({loader:"js",contents:`
        import{createRequire}from"node:module";
        const rq=createRequire(${JSON.stringify(resolve("../../lib/db/package.json"))});
        const{Pool}=rq("pg");
        export const pool=new Pool({connectionString:process.env.DATABASE_URL,options:${JSON.stringify(`-c search_path=${schema}`)},max:12});
      `}));
      b.onResolve({filter:/^@clerk\/express$/},()=>({path:"clerk-fixture",namespace:"identity"}));
      b.onLoad({filter:/.*/,namespace:"identity"},()=>({loader:"js",contents:`
        export const getAuth=req=>({userId:req.headers["x-test-user"]||null});
        function user(id,email=id+"@example.invalid"){return{id,banned:false,locked:false,primaryEmailAddress:{emailAddress:email,verification:{status:"verified"}}};}
        export const clerkClient={users:{getUser:async id=>user(id),getUserList:async({emailAddress})=>({data:[user("admin-target",emailAddress[0])]})}};
      `}));
      b.onLoad({filter:/\/revenuecat-credits\.ts$/},()=>({loader:"js",contents:`
        export const revenueCatMinutesCurrencyCode="minutes";
        export const balances=new Map(),applied=new Set(),calls=[];
        export async function getRevenueCatMinutes(id){return balances.get(id)||0;}
        export async function adjustRevenueCatMinutes(id,amount,key){const k=id+":"+key;if(!applied.has(k)){applied.add(k);calls.push({id,amount,key});balances.set(id,(balances.get(id)||0)+amount);}}
        export async function getRevenueCatPurchaseHistory(){return[];}
        export function receipt(id,transaction,seconds){return adjustRevenueCatMinutes(id,seconds,"receipt:"+transaction);}
      `}));
      b.onLoad({filter:/\/owner-testing\.ts$/},()=>({loader:"js",contents:
        `export const OWNER_TEST_AVAILABLE_MINUTES=10000;export async function hasOwnerTestingAccess(id){return id==="fixture-owner";}`}));
      b.onLoad({filter:/\/language-catalog\.ts$/},()=>({loader:"js",contents:
        `export async function getLanguageCatalog(){return[{code:"en",name:"English",translationAvailable:true,voiceAvailable:true,voiceProvider:"gemini"},{code:"yo",name:"Yoruba",translationAvailable:true,voiceAvailable:true,voiceProvider:"spitch"},{code:"so",name:"Somali",translationAvailable:true,voiceAvailable:false,voiceProvider:null}];}`}));
      b.onLoad({filter:/\/logger\.ts$/},()=>({loader:"js",contents:`export const logger={warn(){},error(){},info(){}};`}));
    }}]});
  const child = spawnSync(process.execPath,["--test",out],{stdio:"inherit",cwd:process.cwd(),env:process.env});
  process.exitCode = child.status ?? 1;
} finally {
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end();
  await rm(directory,{recursive:true,force:true});
}
