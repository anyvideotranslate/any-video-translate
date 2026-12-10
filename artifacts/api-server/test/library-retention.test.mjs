import { mock, test } from "node:test";
import assert from "node:assert/strict";

let rows=[], writes=[];
const query=async(sql,params=[])=>{
  if(sql.includes("FROM translation_web_history"))return {rows};
  if(sql.includes("INSERT INTO translation_web_history"))writes.push({sql,state:JSON.parse(params[2])});
  return {rows:[]};
};
mock.module("@workspace/db",{namedExports:{pool:{query,connect:async()=>({query,release(){}})}}});
mock.module("../src/lib/account-state.ts",{namedExports:{accountAdvisoryKey:id=>id}});
mock.module("../src/lib/guest-access.ts",{namedExports:{isGuestIdentity:()=>false}});
const {readWebJob,refreshWebJob}=await import("../src/lib/web-translation-history.ts");
const id="a".repeat(32);
const base={job_id:id,filename:"English.m4a",stage:"failed",progress:.7,target_lang:"yo",source_lang:"en",
  duration_sec:5.2,minutes:24,confirmed_multiplier:4,error:"Spitch HTTP 402 private detail",
  transcript:[{text:"private speech"}],expires_at:Date.now()/1000-1};
function fixture(overrides={},proof={}) {
  rows=[{state:{...base,...overrides},watched:false,rating:null,correction_job_id:null,...proof}];
}
test("expired failed records retain safe outcome/reference and erase transcript",async()=>{
  fixture({}, {billing_released:true,billing_checked:true,charged_seconds:0});
  const job=await readWebJob("owner",id);
  assert.equal(job.stage,"failed");
  assert.equal(job.media_available,false);
  assert.deepEqual(job.transcript,[]);
  assert.equal(job.consumed_minutes,0);
  assert.equal(job.support_reference,"AVT-AAAAAAAA");
  assert.equal(job.confirmed_multiplier,4);
  assert.match(job.error,/weren’t charged/);
  assert.doesNotMatch(job.error,/Spitch|402/);
});
test("legacy removed failures and actual paid refunds are distinct from no charge",async()=>{
  fixture({stage:"removed"},{billing_checked:true,billing_refunded:true,billing_released:false,charged_seconds:0});
  const job=await readWebJob("owner",id);
  assert.equal(job.stage,"failed");
  assert.equal(job.billing_refunded,true);
  assert.equal(job.billing_released,false);
  assert.match(job.error,/refunded/);
  fixture({}, {billing_checked:true,billing_refunded:true,charged_seconds:9});
  assert.equal((await readWebJob("owner",id)).consumed_minutes,9);
});
test("expired successful media is removed, not reclassified as a failure",async()=>{
  fixture({stage:"done",error:null},{billing_checked:true,charged_seconds:24});
  assert.equal((await readWebJob("owner",id)).stage,"removed");
  fixture({stage:"removed",error:null},{billing_released:true});
  assert.equal((await readWebJob("owner",id)).stage,"removed");
});
test("worker 404 never overwrites failure with Removed or retains expired speech",async()=>{
  fixture({}, {billing_released:true,billing_checked:true,charged_seconds:0});
  writes=[];
  const original=global.fetch;
  global.fetch=async()=>new Response("",{status:404});
  process.env.SESSION_SECRET="fixture-only";
  try {
    const job=await refreshWebJob("owner",id);
    assert.equal(job.stage,"failed");
    assert.equal(writes.at(-1).state.stage,"failed");
    assert.equal(writes.at(-1).state.media_available,false);
    assert.deepEqual(writes.at(-1).state.transcript,[]);
    assert.match(writes.at(-1).sql,/"media_available":false/);
  } finally {global.fetch=original;}
});
