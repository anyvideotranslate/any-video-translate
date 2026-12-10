import {mock,test} from "node:test";
import assert from "node:assert/strict";
const alerts=[],emails=[];
let configured=false,verified=true,fail=false,ambiguous=false;
const settings={sender:"alerts@example.test",recipient:"admin@anyvideotranslate.com",userId:"fixture-owner"};
const query=async(sql,values=[])=>{
  if(sql.includes("pg_try_advisory_lock"))return {rows:[{locked:true}]};
  if(sql.includes("pg_advisory_unlock"))return {rows:[]};
  if(sql.includes("FROM trial_limit_alerts"))return {rows:alerts.filter(x=>!x.sent_at)};
  if(sql.includes("UPDATE trial_limit_alerts")){
    const row=alerts.find(x=>x.day===values[0]&&x.threshold===values[1]);row.sent_at=new Date();return {rows:[]};
  }
  throw Error("Unexpected fixture SQL");
};
mock.module("@workspace/db",{namedExports:{pool:{query,connect:async()=>({query,release(){}})}}});
mock.module("../src/lib/provider-alerts.ts",{namedExports:{
  providerAlertSettings:async()=>configured?settings:undefined,
}});
mock.module("@clerk/express",{namedExports:{clerkClient:{users:{getUser:async()=>({
  primaryEmailAddress:{verification:{status:verified?"verified":"unverified"},emailAddress:"admin@anyvideotranslate.com"},
})}}}});
mock.module("@replit/connectors-sdk",{namedExports:{ReplitConnectors:class{
  async proxy(provider,path,init){
    assert.equal(provider,"resend");assert.equal(path,"/emails");emails.push(init);
    if(ambiguous)throw Error("Fixture lost acknowledgement");
    return fail?Response.json({}, {status:503}):Response.json({id:"receipt"});
  }
}}});
const {deliverTrialLimitAlerts}=await import("../src/lib/trial-limit-alerts.ts");
test("80/100% alerts remain durable without sender, send only to verified owner and deduplicate",async()=>{
  for(const threshold of [80,100])alerts.push({day:"2026-10-15",threshold,used_seconds:18000,limit_seconds:18000,sent_at:null});
  await deliverTrialLimitAlerts();assert.equal(emails.length,0);
  configured=true;verified=false;
  await deliverTrialLimitAlerts();assert.equal(emails.length,0);
  verified=true;
  await deliverTrialLimitAlerts();assert.equal(emails.length,2);
  assert.deepEqual(emails.map(x=>x.body.to),[[settings.recipient],[settings.recipient]]);
  assert.match(emails[0].body.subject,/80%/);assert.match(emails[1].body.subject,/100%/);
  await deliverTrialLimitAlerts();assert.equal(emails.length,2);
});
test("rejected/ambiguous sends retain stable idempotency keys for safe retry",async()=>{
  alerts.push({day:"2026-10-16",threshold:80,used_seconds:14400,limit_seconds:18000,sent_at:null});
  fail=true;await assert.rejects(deliverTrialLimitAlerts(),/not accepted/);
  const key=emails.at(-1).headers["Idempotency-Key"];
  assert.equal(alerts.at(-1).sent_at,null);
  fail=false;ambiguous=true;await assert.rejects(deliverTrialLimitAlerts(),/lost acknowledgement/);
  assert.equal(emails.at(-1).headers["Idempotency-Key"],key);
  ambiguous=false;await deliverTrialLimitAlerts();
  assert.equal(emails.at(-1).headers["Idempotency-Key"],key);
  assert.ok(alerts.at(-1).sent_at);
});
test("safety alerts use the explicitly configured separate inbox, never an arbitrary saved recipient",async()=>{
  process.env.OWNER_ALERT_FROM="Any Video Translate Alerts <alerts@anyvideotranslate.com>";
  process.env.OWNER_ALERT_TO="hello@anyvideotranslate.com";
  const before=emails.length;
  alerts.push({day:"2026-10-17",threshold:80,used_seconds:14400,limit_seconds:18000,sent_at:null});
  settings.recipient="other@example.test";
  await deliverTrialLimitAlerts();
  assert.equal(emails.length,before);
  settings.recipient=process.env.OWNER_ALERT_TO;
  settings.sender=process.env.OWNER_ALERT_FROM;
  await deliverTrialLimitAlerts();
  assert.equal(emails.length,before+1);
  assert.deepEqual(emails.at(-1).body.to,["hello@anyvideotranslate.com"]);
  assert.equal(emails.at(-1).body.from,process.env.OWNER_ALERT_FROM);
  delete process.env.OWNER_ALERT_FROM;
  delete process.env.OWNER_ALERT_TO;
});
