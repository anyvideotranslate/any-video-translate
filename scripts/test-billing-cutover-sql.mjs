// Actual application coordinator + real SQL, isolated schema and synthetic
// provider. No real customer, catalog or shared financial row is changed.
import {createRequire} from "node:module";
import {randomUUID} from "node:crypto";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {build} from "../artifacts/api-server/node_modules/esbuild/lib/main.js";
const rq=createRequire(resolve("lib/db/package.json"));
const {Pool}=rq("pg"),admin=new Pool({connectionString:process.env.DATABASE_URL,max:1});
const schema="cutover_test_"+randomUUID().replaceAll("-","");
const directory=await mkdtemp(join(tmpdir(),"cutover-sql-"));
try{
await admin.query(`CREATE SCHEMA "${schema}"; CREATE SCHEMA "${schema}_dev"`);
const entry=join(directory,"entry.mjs"),out=join(directory,"tests.mjs");
await writeFile(entry,`
import test from"node:test";import assert from"node:assert/strict";
import{pool}from"@workspace/db";
import{prepareCutover,convertCutover,rollbackCutover,verifyCutoverForActivation,cutoverEvidence}from"${resolve("artifacts/api-server/src/lib/billing-cutover.ts")}";
import{developmentBackup,convertDevelopment}from"${resolve("artifacts/api-server/src/lib/billing-cutover-development.ts")}";
import{rawWallet,currencyGrants,seedConvertedPolicy,grantWriteCount}from"${resolve("artifacts/api-server/src/lib/billing-cutover-provider.ts")}";
await pool.query(\`
CREATE TABLE translation_credit_settings(id int PRIMARY KEY,welcome_minutes int,unit_version int,financial_state text,seconds_cutover_at timestamptz);
INSERT INTO translation_credit_settings VALUES(1,5,1,'paused',NULL);
CREATE TABLE translation_credit_reservations(job_id text PRIMARY KEY,user_id text,minutes int,promo_minutes int,partial_original_minutes int,refunded_paid_minutes int,status text,billing_exempt bool);
INSERT INTO translation_credit_reservations VALUES('historical','synthetic',1,0,NULL,0,'settled',false);
CREATE TABLE translation_starter_grants(user_id text PRIMARY KEY,granted_minutes int,guest_remaining_minutes int);
INSERT INTO translation_starter_grants VALUES('guest:synthetic-a',5,5),('guest:synthetic-b',5,2);
CREATE TABLE translation_promo_grants(id text PRIMARY KEY,minutes int,remaining_minutes int,expires_at timestamptz);
CREATE TABLE translation_promo_allocations(job_id text,grant_id text,minutes int,PRIMARY KEY(job_id,grant_id));
CREATE TABLE african_minute_grants(id text PRIMARY KEY,user_id text,minutes int);
INSERT INTO african_minute_grants VALUES('legacy-grant','synthetic',30);
CREATE TABLE translation_web_history(job_id text PRIMARY KEY,state jsonb);
INSERT INTO translation_web_history VALUES('historical','{"minutes":1,"consumed_minutes":1,"released_minutes":0,"watched":false}');
CREATE TABLE translation_billing_worker(worker_name text PRIMARY KEY);
CREATE TABLE account_deletion_state(user_id text PRIMARY KEY);
CREATE TABLE minute_history_references(reference text PRIMARY KEY);
CREATE TABLE billing_unit_conversions(operation_key text PRIMARY KEY,user_id text,unit_version int,before_amount int,expected_amount int,status text,verified_at timestamptz);
CREATE TABLE billing_cutover_runs(id text PRIMARY KEY,status text,backup_hash text,snapshot jsonb,authorized_by text,restored bool default false,development_verified bool default false,created_at timestamptz default now());
\`);
const{Pool}=require("pg");
const development=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path=${schema}_dev",max:4});
for(const row of(await pool.query("SELECT tablename FROM pg_tables WHERE schemaname=$1",["${schema}"])).rows){
await development.query('CREATE TABLE "'+row.tablename+'" (LIKE "${schema}"."'+row.tablename+'" INCLUDING ALL)');
await development.query('INSERT INTO "'+row.tablename+'" SELECT * FROM "${schema}"."'+row.tablename+'"');
}
await development.query("UPDATE translation_starter_grants SET guest_remaining_minutes=5");
const localBackup=await developmentBackup(development);
let draft;
test("fresh protected draft measures 87 and journals all wallets without adjustment",async()=>{
draft=await prepareCutover("synthetic-owner",localBackup.hash);assert.equal(draft.total_before_minutes,87);assert.equal(await rawWallet("synthetic"),70);
assert.equal((await pool.query("SELECT status FROM billing_unit_conversions")).rows[0].status,"prepared");
});
test("wrong restore proof stops before catalog or funds change",async()=>{
await assert.rejects(convertCutover(draft.id,draft.hash,86));assert.equal(await rawWallet("synthetic"),70);
assert.equal((await currencyGrants()).product_grants[0].amount,15);
});
test("actual before/after SQL and provider reads preserve all economic value",async()=>{
await pool.query("UPDATE translation_web_history SET state=state||'{\\"watched\\":true}'::jsonb");
// The live provider accepted the policy before verification stopped the run.
// Resume must recognize it despite reordered IDs and skip a second update.
seedConvertedPolicy();
const writesBefore=grantWriteCount();
const measured=await convertCutover(draft.id,draft.hash,87);
assert.equal(grantWriteCount(),writesBefore);
assert.equal(measured.provider_measured_seconds,4200);assert.equal(measured.production_guest_measured_seconds,420);
assert.equal((await pool.query("SELECT minutes FROM african_minute_grants")).rows[0].minutes,1800);
const state=(await pool.query("SELECT state FROM translation_web_history")).rows[0].state;
assert.equal(state.minutes,60);assert.equal(state.unit_version,2);assert.equal(state.watched,true);
assert.equal((await pool.query("SELECT financial_state FROM translation_credit_settings")).rows[0].financial_state,"paused");
});
test("resuming completed conversion is a no-op, not another multiplier",async()=>{
await convertCutover(draft.id,draft.hash,87);assert.equal(await rawWallet("synthetic"),4200);
assert.equal((await pool.query("SELECT minutes FROM african_minute_grants")).rows[0].minutes,1800);
});
test("activation requires development evidence",async()=>assert.rejects(verifyCutoverForActivation(draft.id)));
test("development converts its separate ten minutes without a second shared-wallet adjustment",async()=>{
const result=await convertDevelopment(localBackup.snapshot,await cutoverEvidence(draft.id),false,development);
assert.equal(result.guest_measured,600);assert.equal(result.per_record_difference,0);assert.equal(await rawWallet("synthetic"),4200);
const again=await convertDevelopment(localBackup.snapshot,await cutoverEvidence(draft.id),false,development);
assert.equal(again.guest_measured,600);assert.equal(await rawWallet("synthetic"),4200);
});
test("post-backup ledger changes prevent any automatic wallet undo",async()=>{
await pool.query("UPDATE african_minute_grants SET minutes=minutes+1");
await assert.rejects(rollbackCutover(draft.id));assert.equal(await rawWallet("synthetic"),4200);
await pool.query("UPDATE african_minute_grants SET minutes=minutes-1");
});
test("real SQL restore and inverse provider adjustment match original values",async()=>{
await rollbackCutover(draft.id);
assert.equal(await rawWallet("synthetic"),70);
assert.equal((await currencyGrants()).product_grants[0].amount,15);
assert.equal((await pool.query("SELECT minutes FROM african_minute_grants")).rows[0].minutes,30);
const state=(await pool.query("SELECT state FROM translation_web_history")).rows[0].state;
assert.equal(state.minutes,1);assert.equal(state.unit_version,undefined);assert.equal(state.watched,true);
assert.equal((await pool.query("SELECT unit_version FROM translation_credit_settings")).rows[0].unit_version,1);
});
test("recovered operation cannot be replayed using its old idempotency keys",async()=>assert.rejects(convertCutover(draft.id,draft.hash,87)));
test("development recovery restores ten minutes while preserving the single shared-wallet undo",async()=>{
const result=await convertDevelopment(localBackup.snapshot,await cutoverEvidence(draft.id),true,development);
assert.equal(result.guest_measured,10);assert.equal(await rawWallet("synthetic"),70);
});
test.after(async()=>{await development.end();await pool.end()});
`);
await build({entryPoints:[entry],bundle:true,platform:"node",format:"esm",outfile:out,external:["pg"],
banner:{js:`import{createRequire as cr}from"node:module";const require=cr(${JSON.stringify(resolve("lib/db/package.json"))});`},
plugins:[{name:"disposable-cutover",setup(b){
b.onResolve({filter:/^@workspace\/db$/},()=>({path:"db",namespace:"fixture"}));
b.onLoad({filter:/.*/,namespace:"fixture"},()=>({loader:"js",contents:`import{createRequire}from"node:module";const rq=createRequire(${JSON.stringify(resolve("lib/db/package.json"))});const{Pool}=rq("pg");export const pool=new Pool({connectionString:process.env.DATABASE_URL,options:${JSON.stringify("-c search_path="+schema)},max:12});`}));
b.onLoad({filter:/\/billing-cutover-provider\.ts$/},()=>({loader:"js",contents:`
let amount=70,writes=0;
const grants=[15,60,150,400].map((n,i)=>({object:"virtual_currency.product_grant",amount:n,trial_amount:0,product_ids:["p"+i,"legacy"+i],expire_at_cycle_end:false}));
const currency={code:"minutes",id:"synthetic-currency",product_grants:grants};
export async function providerSnapshot(){return structuredClone({complete:true,unit_version:1,captured_at:new Date().toISOString(),currencies:[currency],products:["avt_minutes_15","avt_minutes_60b","avt_minutes_150","avt_minutes_400"].map((store_identifier,i)=>({id:"p"+i,store_identifier})),customers:[{id:"synthetic",balances:[{currency_code:"minutes",balance:amount}],purchases:[],sandboxPurchases:[]}]});}
export async function rawWallet(){return amount;}
const keys=new Set();export async function cutoverAdjustment(user,n,key){if(!keys.has(key)){amount+=n;keys.add(key)}}
export async function currencyGrants(){const copy=structuredClone(currency);copy.product_grants.forEach(g=>g.product_ids.reverse());return copy;}
export function seedConvertedPolicy(){currency.product_grants=currency.product_grants.map(g=>({...g,amount:g.amount*60,trial_amount:g.trial_amount*60}));}
export function grantWriteCount(){return writes;}
export async function setCurrencyGrants(code,g){if(code!=="minutes")throw Error("wrong currency code");writes++;currency.product_grants=structuredClone(g);}
`}));
}}]});
const child=spawnSync(process.execPath,["--test",out],{stdio:"inherit"});process.exitCode=child.status??1;
}finally{await admin.query(`DROP SCHEMA "${schema}" CASCADE; DROP SCHEMA "${schema}_dev" CASCADE`);await admin.end();await rm(directory,{recursive:true,force:true})}
