import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";

// Real concurrent PostgreSQL, isolated schema; no live accounts/providers.
const schema=`avt_quota_test_${process.pid}_${Date.now()}`;
assert.match(schema,/^avt_quota_test_\d+_\d+$/);
process.env.PGOPTIONS=`-c search_path=${schema}`;
const {pool}=await import("@workspace/db");
mock.module("../src/lib/translation-priority.ts",{namedExports:{
  translationPriority:async id=>id==="paid"||id==="owner"?"paid":"free",
}});
mock.module("../src/lib/trial-limit-alerts.ts",{namedExports:{deliverTrialLimitAlerts:async()=>{}}});
mock.module("@clerk/express",{namedExports:{getAuth:req=>({userId:req.header("x-fixture-user")??null})}});
const quota=await import("../src/lib/translation-test-quota.ts");
const safety=await import("../src/lib/trial-cost-safety.ts");
const {preparationAdmission}=await import("../src/lib/preparation-admission.ts");
before(async()=>{
  await pool.query(`CREATE SCHEMA "${schema}"`);
  for (const table of ["trial_preparation_admissions","trial_daily_usage","trial_limit_settings","trial_cost_reservations","trial_limit_alerts",
    "translation_tester_redemptions","translation_promo_grants","translation_starter_grants","provider_alert_settings"]) {
    await pool.query(`CREATE TABLE "${schema}".${table} (LIKE public.${table} INCLUDING ALL)`);
  }
  assert.equal((await pool.query("SELECT current_schema() AS schema")).rows[0].schema,schema);
});
after(async()=>{await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);await pool.end();});
const admit=(kind,account,device)=>quota.reserveTranslationTestAdmission(kind,account,device);
const accepted=async promises=>(await Promise.allSettled(promises)).filter(x=>x.status==="fulfilled");
const op=i=>`job:${i.toString(16).padStart(32,"0")}`;

test("pending replacements, cancellations, expiry and repeated file content do not exhaust daily preparations",async()=>{
  const input=(i,action="reserve",fingerprint=i)=>({userId:"prep-user",jobId:i.toString(16).padStart(32,"0"),
    deviceId:"a".repeat(64),fingerprint:fingerprint.toString(16).padStart(64,"0"),action});
  for(let i=1;i<=70;i++) await preparationAdmission(input(i));
  assert.equal((await pool.query(`SELECT count(*)::int AS used FROM trial_preparation_admissions
    WHERE user_id='prep-user' AND state='pending'`)).rows[0].used,1);
  await preparationAdmission(input(70,"cancel"));
  await preparationAdmission(input(71));
  await pool.query("UPDATE trial_preparation_admissions SET expires_at=now()-interval '1 second' WHERE user_id='prep-user'");
  await preparationAdmission(input(72));
  await preparationAdmission(input(72,"consume"));
  for(let i=73;i<=140;i++) {
    await preparationAdmission(input(i,"reserve",72));
    await preparationAdmission(input(i,"cancel",72));
  }
  assert.equal((await pool.query(`SELECT count(*)::int AS used FROM trial_preparation_admissions
    WHERE user_id='prep-user' AND state='consumed'`)).rows[0].used,1);
  // Distinct consumed file identities retain the real daily safeguard.
  for(let i=200;i<259;i++) {
    await preparationAdmission(input(i));
    await preparationAdmission(input(i,"consume"));
  }
  await assert.rejects(preparationAdmission(input(300)),e=>e.code==="trial_account_limit");
  await preparationAdmission(input(301,"reserve",72)); // same file at the limit is still reusable
});

test("free account limits are 20 starts / 60 preparations and other accounts remain independent",async()=>{
  assert.equal((await accepted(Array.from({length:35},()=>admit("job","a","d")))).length,20);
  await assert.rejects(admit("job","a","new-device"),e=>e.code==="trial_account_limit"&&e.message===quota.FREE_LIMIT_MESSAGE);
  assert.equal((await accepted(Array.from({length:75},()=>admit("intent","a","d")))).length,60);
  await admit("job","b","other-device");
  const row=(await pool.query("SELECT starts,preparations FROM trial_daily_usage WHERE subject='account:a'")).rows[0];
  assert.deepEqual(row,{starts:20,preparations:60});
});
test("device backstop is 40 starts / 120 preparations, atomic with account admission",async()=>{
  assert.equal((await accepted(Array.from({length:75},(_,i)=>admit("job",`device-user-${i%5}`,"shared")))).length,40);
  await assert.rejects(admit("job","fresh-user","shared"),e=>e.code==="trial_device_limit");
  assert.equal((await pool.query("SELECT * FROM trial_daily_usage WHERE subject='account:fresh-user'")).rows.length,0,
    "device rejection must roll back the account increment");
  assert.equal((await accepted(Array.from({length:150},(_,i)=>admit("intent",`prep-user-${i%5}`,"shared-prep")))).length,120);
});
test("confirmed pre-admission rejection releases both subjects on the original UTC day only",async()=>{
  const token=await admit("job","release-user","release-device");
  await quota.releaseTranslationTestAdmission("job",token);
  assert.equal((await pool.query("SELECT starts FROM trial_daily_usage WHERE subject='account:release-user'")).rows[0].starts,0);
  assert.ok(quota.secondsUntilNextUtcDay()>=1&&quota.secondsUntilNextUtcDay()<=86400);
  await pool.query("INSERT INTO trial_daily_usage(day,subject,starts) VALUES('2000-01-01','account:tomorrow-user',999)");
  await admit("job","tomorrow-user","tomorrow-device");
  assert.equal((await pool.query("SELECT starts FROM trial_daily_usage WHERE subject='account:tomorrow-user' ORDER BY day DESC")).rows[0].starts,1);
});
test("only redeemed, unexpired server-side tester grants qualify; zero remaining is still a tester",async()=>{
  await pool.query(`INSERT INTO translation_promo_grants
    (id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note,expires_at)
    VALUES ('tester-grant','tester','fixture@example.test',1800,0,'admin','admin@example.test','fixture',now()+interval '1 day')`);
  await pool.query("INSERT INTO translation_tester_redemptions(code_id,user_id,grant_id) VALUES('fixture-code','tester','tester-grant')");
  assert.equal(await quota.hasTrialTesterAccess("tester"),true);
  assert.equal(await quota.hasTrialTesterAccess("forged-tester"),false);
  await pool.query("UPDATE translation_promo_grants SET expires_at=now()-interval '1 day' WHERE id='tester-grant'");
  assert.equal(await quota.hasTrialTesterAccess("tester"),false);
});
test("300-minute safety net is atomic, weighted, idempotent, and alerts deduplicate at 80/100 percent",async()=>{
  const results=await accepted(Array.from({length:45},(_,i)=>safety.reserveTrialCost("tester",op(i),600)));
  assert.equal(results.length,30);
  const data=await safety.trialLimitData();
  assert.equal(data.dailyMinutes,300);assert.equal(data.usedSeconds,18000);
  assert.deepEqual(data.alerts.map(x=>x.threshold),[80,100]);
  await assert.rejects(safety.reserveTrialCost("free",op(99),5),e=>e.code==="trial_site_limit"&&e.message===quota.SITE_LIMIT_MESSAGE);
  const stored=(await pool.query("SELECT operation FROM trial_cost_reservations LIMIT 1")).rows[0].operation;
  await safety.reserveTrialCost("tester",stored,600); // repeat can't double count
  await safety.reserveTrialCost("tester",stored,5); // never shrink spent allowance
  await assert.rejects(safety.reserveTrialCost("different-user",stored,600),/Conflicting/);
  await safety.reserveTrialCost("paid",op(99),5000);
  await safety.reserveTrialCost("owner",op(100),5000);
  assert.equal((await safety.trialLimitData()).usedSeconds,18000);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM trial_limit_alerts")).rows[0].n,2);
});
test("admin cap changes apply immediately, validate input and never overwrite usage",async()=>{
  await safety.setTrialDailyMinutes(400);
  await safety.reserveTrialCost("free",op(999),600);
  assert.equal((await safety.trialLimitData()).usedSeconds,18600);
  assert.equal((await safety.trialLimitData()).dailyMinutes,400);
  for(const invalid of [0,-1,1.5,"300",100001]) await assert.rejects(safety.setTrialDailyMinutes(invalid));
  await safety.setTrialDailyMinutes(300);
  await assert.rejects(safety.reserveTrialCost("free",op(1000),5),e=>e.code==="trial_site_limit");
});
test("unavailable quota storage fails closed",async()=>{
  await pool.query("ALTER TABLE trial_daily_usage RENAME TO saved_usage");
  try {await assert.rejects(admit("job","unavailable","unavailable"));}
  finally {await pool.query("ALTER TABLE saved_usage RENAME TO trial_daily_usage");}
});

test("gateway exempts paid and server-verified tester accounts on a shared device; free accounts retain their own limit",async()=>{
  await pool.query("UPDATE translation_promo_grants SET expires_at=now()+interval '1 day' WHERE id='tester-grant'");
  const {default:express}=await import("express");
  const {translationProxy}=await import("../src/routes/translation-proxy.ts");
  const oldSecret=process.env.SESSION_SECRET,oldBackend=process.env.TRANSLATION_BACKEND_URL;
  process.env.SESSION_SECRET="fixture-only";
  const worker=express().use((req,res)=>{req.resume();req.on("end",()=>res.json({ok:true}));}).listen(0,"127.0.0.1");
  await new Promise(r=>worker.once("listening",r));
  process.env.TRANSLATION_BACKEND_URL=`http://127.0.0.1:${worker.address().port}`;
  const server=express().use(translationProxy).listen(0,"127.0.0.1");
  await new Promise(r=>server.once("listening",r));
  const send=(id,path)=>fetch(`http://127.0.0.1:${server.address().port}${path}`,{
    method:"POST",headers:{"x-fixture-user":id,"x-billing-unit-version":"2","x-trial-device":"closed-test-shared-device"},
  });
  try {
    const before=(await pool.query("SELECT count(*)::int AS n FROM trial_daily_usage")).rows[0].n;
    for (const id of ["paid","tester"]) for(let i=0;i<24;i++) {
      assert.equal((await send(id,"/jobs")).status,200);
      assert.equal((await send(id,"/previews")).status,200);
    }
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM trial_daily_usage")).rows[0].n,before);
    for(let i=0;i<20;i++) assert.equal((await send("gateway-free","/jobs")).status,200);
    const blocked=await send("gateway-free","/jobs");
    assert.equal(blocked.status,429);
    assert.deepEqual(await blocked.json(),{code:"trial_account_limit",detail:quota.FREE_LIMIT_MESSAGE});
    assert.ok(Number(blocked.headers.get("retry-after"))>0);
    // Free accounts on the same IP do not share an account quota.
    assert.equal((await send("different-free","/jobs")).status,200);
    // Cheap upload-intent handshakes do not burn preparation slots.
    assert.equal((await send("gateway-free","/upload-intents")).status,200);
  } finally {
    for(const s of [server,worker]){s.closeAllConnections();await new Promise(r=>s.close(r));}
    if(oldSecret===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=oldSecret;
    if(oldBackend===undefined)delete process.env.TRANSLATION_BACKEND_URL;else process.env.TRANSLATION_BACKEND_URL=oldBackend;
  }
});
