import { mock, test } from "node:test";
import assert from "node:assert/strict";

delete process.env.OWNER_ALERT_FROM;
delete process.env.OWNER_ALERT_TO;
const incidents = [], deliveries = [], emails = [];
let now = Date.now(), configured = true, rejectEmail = false, verified = true, banned = false;
const settings = {sender:"alerts@example.test",recipient:"admin@anyvideotranslate.com",userId:"fixture-owner"};
const query = async (sql, values=[]) => {
  if (sql.includes("pg_try_advisory_lock")) return {rows:[{locked:true}]};
  if (sql.includes("pg_advisory_unlock")) return {rows:[]};
  if (sql.includes("FROM provider_alert_settings")) return {rows:configured?[settings]:[]};
  if (sql.includes("INSERT INTO provider_incidents")) {
    incidents.push({id:incidents.length+1,provider:values[0],status:values[1],detail:values[2],
      reference:values[3],created_at:new Date(now),sent_at:null});
    return {rows:[]};
  }
  if (sql.includes("DISTINCT ON (provider)")) {
    const pending = incidents.filter(i=>!i.sent_at);
    return {rows:pending.filter((i,index)=>pending.findIndex(p=>p.provider===i.provider)===index)};
  }
  if (sql.includes("SELECT 1 FROM feedback_email_deliveries"))
    return {rows:deliveries.filter(i=>i.key.startsWith(values[0].slice(0,-1))&&i.time>now-3600000)};
  if (sql.includes("INSERT INTO feedback_email_deliveries")) {
    deliveries.push({key:values[0],time:now}); return {rows:[]};
  }
  if (sql.includes("UPDATE provider_incidents")) {
    for (const i of incidents) if(i.provider===values[0]&&i.created_at<=values[1]&&!i.sent_at) i.sent_at=new Date(now);
    return {rows:[]};
  }
  throw Error("Unexpected fixture SQL: "+sql);
};
mock.module("@workspace/db",{namedExports:{pool:{query,connect:async()=>({query,release(){}})}}});
mock.module("@clerk/express",{namedExports:{clerkClient:{users:{getUser:async()=>({
  banned,primaryEmailAddress:{verification:{status:verified?"verified":"unverified"},emailAddress:"admin@anyvideotranslate.com"},
}),getUserList:async()=>({data:[{id:"fixture-owner",primaryEmailAddress:{
  verification:{status:"verified"},emailAddress:"admin@anyvideotranslate.com",
}}]})}}}});
mock.module("@replit/connectors-sdk",{namedExports:{ReplitConnectors:class {
  async proxy(provider,path,init) {
    assert.equal(provider,"resend");assert.equal(path,"/emails");
    if(rejectEmail)return Response.json({error:"fixture outage"},{status:503});
    emails.push(init);return Response.json({id:"fixture-receipt"});
  }
}}});
const {recordProviderFailure,deliverProviderAlerts,providerBillingFailure} =
  await import("../src/lib/provider-alerts.ts");

test("provider incidents alert immediately and at most once per provider per rolling hour",async()=>{
  assert.equal(providerBillingFailure(402,""),true);
  assert.equal(providerBillingFailure(401,""),true);
  assert.equal(providerBillingFailure(403,""),true);
  assert.equal(providerBillingFailure(429,"insufficient_quota"),true);
  assert.equal(providerBillingFailure(429,"per-minute rate limit"),false);
  const incident={provider:"spitch",status:402,detail:"Out of credits",jobId:"a".repeat(32)};
  await recordProviderFailure(incident);
  assert.equal(emails.length,1);
  assert.match(emails[0].body.text,/spitch/);
  assert.match(emails[0].body.text,/Out of credits/);
  assert.deepEqual(emails[0].body.to,[settings.recipient]);
  await recordProviderFailure(incident);
  assert.equal(emails.length,1);
  await recordProviderFailure({...incident,provider:"google",status:403});
  assert.equal(emails.length,2);
  now+=3600001;
  await deliverProviderAlerts();
  assert.equal(emails.length,3);
  await deliverProviderAlerts();
  assert.equal(emails.length,3);
});
test("missing sender and rejected email retain unsent incidents",async()=>{
  configured=false;
  await recordProviderFailure({provider:"groq",status:401,detail:"Authentication failed"});
  const pending=incidents.at(-1);
  assert.equal(pending.sent_at,null);
  configured=true;rejectEmail=true;
  await assert.rejects(deliverProviderAlerts(),/not accepted/);
  assert.equal(pending.sent_at,null);
  rejectEmail=false;
  await deliverProviderAlerts();
  assert.ok(pending.sent_at);
});
test("server configuration enables the approved separate inbox on an empty published settings table",async()=>{
  process.env.OWNER_ALERT_FROM="Any Video Translate Alerts <alerts@anyvideotranslate.com>";
  process.env.OWNER_ALERT_TO="hello@anyvideotranslate.com";
  configured=false;
  const before=emails.length;
  await recordProviderFailure({provider:"intron",status:402,detail:"Out of credits"});
  assert.equal(emails.length,before+1);
  assert.equal(emails.at(-1).body.from,process.env.OWNER_ALERT_FROM);
  assert.deepEqual(emails.at(-1).body.to,["hello@anyvideotranslate.com"]);
  verified=false;
  await recordProviderFailure({provider:"deepgram",status:401,detail:"Authentication failed"});
  assert.equal(emails.length,before+1,"unverified owner cannot send");
  verified=true;banned=true;
  await deliverProviderAlerts();
  assert.equal(emails.length,before+1,"banned owner cannot send");
  banned=false;
  await deliverProviderAlerts();
  assert.equal(emails.length,before+2);
  delete process.env.OWNER_ALERT_FROM;
  delete process.env.OWNER_ALERT_TO;
});
