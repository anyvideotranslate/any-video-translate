// Real PostgreSQL coverage, transactional fixtures only; no provider requests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import { welcomeMinutes, promoBalance, allocatePromo, debitPromo } from "../src/lib/promo-minutes.ts";
import { reserveMinutes, settleMinutes, releaseMinutes, getCreditBalance } from "../src/lib/translation-billing.ts";
// Exported only by the test runner's provider stub.
import { calls } from "../src/lib/revenuecat-credits.ts";
import express from "express";
import adminRouter from "../src/routes/admin.ts";
import { hasAfricanAccess } from "../src/lib/african-languages.ts";
import { getLanguageCatalog } from "../src/lib/language-catalog.ts";

test("promo allocation, expiry, idempotent debit and release preserve paid separation", async () => {
  const c = await pool.connect();
  const user = `promo-test-${randomUUID()}`, job = randomUUID(), next = randomUUID();
  const first = randomUUID(), expired = randomUUID(), second = randomUUID();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO translation_promo_grants
      (id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note,expires_at)
      VALUES($1,$4,'fixture@example.invalid',30,30,'fixture','fixture@example.invalid','Yoruba tester',now()+interval '30 days'),
      ($2,$4,'fixture@example.invalid',99,99,'fixture','fixture@example.invalid','expired',now()-interval '1 second'),
      ($3,$4,'fixture@example.invalid',10,10,'fixture','fixture@example.invalid','later',now()+interval '31 days')`,
      [first,expired,second,user]);
    let b = await promoBalance(user,c);
    assert.equal(b.available,40); assert.equal(b.grants.length,2);
    assert.equal(b.grants[0].message,"30 bonus minutes from the Any Video Translate team");
    await c.query("INSERT INTO translation_credit_reservations(job_id,user_id,minutes) VALUES($1,$2,35)",[job,user]);
    assert.equal(await allocatePromo(user,job,35,c),35);
    await c.query("UPDATE translation_credit_reservations SET promo_minutes=35 WHERE job_id=$1",[job]);
    assert.equal((await promoBalance(user,c)).available,5);
    const allocations = await c.query("SELECT grant_id,minutes FROM translation_promo_allocations WHERE job_id=$1",[job]);
    assert.equal(allocations.rows.find(r=>r.grant_id===first).minutes,30);
    assert.equal(allocations.rows.find(r=>r.grant_id===second).minutes,5);
    await debitPromo(user,job,c); await debitPromo(user,job,c);
    assert.equal((await promoBalance(user,c)).available,5);
    await c.query("UPDATE translation_credit_reservations SET status='cancelled' WHERE job_id=$1",[job]);
    assert.equal((await promoBalance(user,c)).available,5, "consumed promo is never refunded");
    await c.query("INSERT INTO translation_credit_reservations(job_id,user_id,minutes) VALUES($1,$2,5)",[next,user]);
    assert.equal(await allocatePromo(user,next,5,c),5);
    assert.equal((await promoBalance(user,c)).available,0);
    await c.query("UPDATE translation_credit_reservations SET status='released' WHERE job_id=$1",[next]);
    assert.equal((await promoBalance(user,c)).available,5,"unconsumed hold can be released");
    await c.query("UPDATE translation_promo_grants SET expires_at=now()-interval '1 second' WHERE user_id=$1",[user]);
    assert.equal((await promoBalance(user,c)).available,0);
  } finally { await c.query("ROLLBACK"); c.release(); }
});

test("welcome settings change new claims, never the original grant snapshot", async () => {
  const c = await pool.connect(), user = `promo-test-${randomUUID()}`;
  try {
    await c.query("BEGIN");
    await c.query("UPDATE translation_credit_settings SET welcome_minutes=7 WHERE id=1");
    assert.equal(await welcomeMinutes(c),7);
    await c.query(`INSERT INTO translation_starter_grants(user_id,device_id,granted_minutes,guest_remaining_minutes,status)
      VALUES($1::text,$1::varchar,$2,$2,'granted')`,[user,await welcomeMinutes(c)]);
    await c.query("UPDATE translation_credit_settings SET welcome_minutes=12 WHERE id=1");
    assert.equal(await welcomeMinutes(c),12);
    const claim = await c.query("SELECT granted_minutes,guest_remaining_minutes FROM translation_starter_grants WHERE user_id=$1",[user]);
    assert.equal(claim.rows[0].granted_minutes,7); assert.equal(claim.rows[0].guest_remaining_minutes,7);
    await c.query("UPDATE translation_credit_settings SET welcome_minutes=0 WHERE id=1");
    assert.equal(await welcomeMinutes(c),0);
  } finally { await c.query("ROLLBACK"); c.release(); }
});
test("full billing spends promo first, refunds only paid, and releases unconsumed promo", async () => {
  const user = `promo-billing-test-${randomUUID()}`, grant = randomUUID();
  const mixed = randomUUID(), cancel = randomUUID(), concurrent = randomUUID();
  try {
    await pool.query(`INSERT INTO translation_promo_grants
      (id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note)
      VALUES($1,$2,'fixture@example.invalid',30,30,'fixture','fixture@example.invalid','Yoruba tester')`,[grant,user]);
    // Reservation retries are idempotent; overlapping holds cannot reuse the bonus.
    await reserveMinutes(user,mixed,40); await reserveMinutes(user,mixed,40);
    await reserveMinutes(user,concurrent,5);
    let credits = await getCreditBalance(user);
    assert.equal(credits.bonusMinutes,0); assert.equal(credits.available,85);
    await releaseMinutes(user,concurrent);
    assert.equal(await settleMinutes(user,mixed,false),"settlement_applied");
    assert.equal(await settleMinutes(user,mixed,false),"settlement_applied");
    assert.equal(calls.filter(c=>c.id===user && c.amount<0).length,1);
    assert.equal(calls.find(c=>c.id===user && c.amount<0).amount,-10);
    assert.equal((await promoBalance(user)).available,0);
    await releaseMinutes(user,mixed);
    assert.equal(calls.find(c=>c.id===user && c.amount>0).amount,10);
    assert.equal((await promoBalance(user)).available,0,"no promo restored on refund");
    await pool.query(`INSERT INTO translation_promo_grants
      (id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note)
      VALUES($1,$2,'fixture@example.invalid',30,30,'fixture','fixture@example.invalid','second')`,[randomUUID(),user]);
    await reserveMinutes(user,cancel,10);
    await releaseMinutes(user,cancel);
    assert.equal((await promoBalance(user)).available,30);
    credits = await getCreditBalance(user);
    assert.equal(credits.paidBalance,100); assert.equal(credits.bonusMinutes,30);
    assert.equal(credits.bonusGrants[0].message,"30 bonus minutes from the Any Video Translate team");
    // A durable debit awaiting worker acknowledgement may temporarily retain
    // a paid hold larger than the remote balance. It must not block fresh promo.
    const awaitingAck = randomUUID(), promoOnly = randomUUID();
    await reserveMinutes(user,awaitingAck,100);
    assert.equal(await settleMinutes(user,awaitingAck,false),"settlement_applied");
    await pool.query(`INSERT INTO translation_promo_grants
      (id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note)
      VALUES($1,$2,'fixture@example.invalid',40,40,'fixture','fixture@example.invalid','fresh bonus')`,[randomUUID(),user]);
    assert.equal((await getCreditBalance(user)).available,40);
    await reserveMinutes(user,promoOnly,40);
    assert.equal((await promoBalance(user)).available,0);
    await releaseMinutes(user,promoOnly);
    await releaseMinutes(user,awaitingAck);
  } finally {
    await pool.query("DELETE FROM translation_credit_reservations WHERE user_id=$1",[user]);
    await pool.query("DELETE FROM translation_promo_grants WHERE user_id=$1",[user]);
  }
});
test("private admin grants are authorized, idempotent, noted and audited without currency writes", async () => {
  const app = express(); app.use(express.json()); app.use("/api/admin",adminRouter);
  const server = app.listen(0);
  await new Promise(resolve => server.once("listening",resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/admin`;
  const id = randomUUID(), email = `promo-${randomUUID()}@example.invalid`;
  async function request(path,identity="fixture-admin",body) {
    const r = await fetch(base+path,{method:body===undefined?"GET":"POST",
      headers:{"x-test-user":identity,"Content-Type":"application/json"},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,body:await r.json().catch(()=>null)};
  }
  try {
    for (const identity of ["fixture-ordinary","fixture-unverified"]) {
      assert.equal((await request("/translation-test",identity)).status,403);
      assert.equal((await request("/african/settings",identity)).status,403);
      assert.equal((await request("/african/grants",identity,{id,email,minutes:30,note:"Yoruba tester"})).status,403);
    }
    const before = await request("/african/settings");
    assert.equal(before.status,200);
    assert.equal((await request("/african/welcome","fixture-admin",{minutes:-1})).status,400);
    assert.equal((await request("/african/grants","fixture-admin",{id,email,minutes:30})).status,400);
    const remoteCount = calls.length;
    const payload={id,email,minutes:30,note:"Yoruba tester"};
    assert.equal((await request("/african/grants","fixture-admin",payload)).status,200);
    assert.equal((await request("/african/grants","fixture-admin",payload)).status,200);
    assert.equal(calls.length,remoteCount,"no RevenueCat adjustment for a promo");
    const after = (await request("/african/settings")).body;
    assert.equal(after.totalGrantedMinutes-before.body.totalGrantedMinutes,30);
    const rows = after.grants.filter(g=>g.id===id);
    assert.equal(rows.length,1); assert.equal(rows[0].email,email);
    assert.equal(rows[0].admin_email,"admin@anyvideotranslate.com");
    assert.equal(rows[0].note,"Yoruba tester"); assert.equal(rows[0].remaining_minutes,30);
    const duration = Date.parse(rows[0].expires_at)-Date.parse(rows[0].created_at);
    assert.ok(Math.abs(duration-30*86400000)<60000);
    assert.equal((await request("/african/grants","fixture-admin",{...payload,note:"different"})).status,503);
  } finally {
     await pool.query("DELETE FROM translation_promo_grants WHERE id=$1",[id]);
     await pool.query("DELETE FROM admin_audit_log WHERE session_id LIKE 'fixture-session-%'");
    await new Promise(resolve => server.close(resolve));
  }
});
test("African list is public but translation requires an active verified account", async () => {
  const languages = await getLanguageCatalog();
  for (const code of ["yo","ha","ig","am"]) assert.ok(languages.find(l=>l.code===code)?.voiceAvailable);
  assert.equal(languages.some(l=>l.code==="sw"),false);
  assert.equal(await hasAfricanAccess("fixture-ordinary"),true,"no tester allowlist needed");
  for (const user of [null,"fixture-unverified","fixture-banned","fixture-locked"])
    assert.equal(await hasAfricanAccess(user),false);
});
test("one owner-only guard protects every admin route and records requests and session sign-ins", async () => {
  const app=express(); app.use(express.json()); app.use("/api/admin",adminRouter);
  const server=app.listen(0); await new Promise(resolve=>server.once("listening",resolve));
  const base=`http://127.0.0.1:${server.address().port}/api/admin`;
  const previous=process.env.AVT_ADMIN_EMAILS;
  process.env.AVT_ADMIN_EMAILS="ordinary@example.invalid";
  try {
    const endpoints=[
      ["GET","/translation-test"],["GET","/translation-feedback"],["GET","/translation-feedback/summary"],
      ["GET","/translation-feedback/email-settings"],["POST","/translation-feedback/email-settings"],
      ["DELETE","/translation-feedback/email-settings"],["GET","/users"],["GET","/users/fixture-admin"],
      ["GET","/african/settings"],["GET","/african/jobs"],["POST","/african/accounts"],
      ["POST","/african/welcome"],["POST","/african/grants"],["GET","/audit"],["POST","/sign-in"],
      ["POST","/unknown"],
    ];
    for (const user of ["","fixture-ordinary","fixture-unverified","fixture-banned","fixture-locked"]) {
      for (const [method,path] of endpoints) {
        const response=await fetch(base+path,{method,headers:{"x-test-user":user,"x-test-session":"fixture-session-"+(user||"anonymous")}});
        assert.equal(response.status,user?403:401,`${user} ${method} ${path}`);
        assert.match(response.headers.get("x-robots-tag"),/noindex/);
      }
    }
    for (let i=0;i<2;i++) {
      const response=await fetch(base+"/sign-in",{method:"POST",headers:{"x-test-user":"fixture-admin"}});
      assert.equal(response.status,200);
    }
    const result=await fetch(base+"/audit",{headers:{"x-test-user":"fixture-admin"}});
    assert.equal(result.status,200);
    const events=(await result.json()).events;
    assert.equal(events.filter(e=>e.event_type==="sign_in"&&e.user_id==="fixture-admin").length,1);
    assert.ok(events.some(e=>e.user_id==="fixture-ordinary"&&e.status_code===403));
    assert.ok(events.some(e=>e.user_id==="fixture-admin"&&e.path==="/api/admin/sign-in"&&e.method==="POST"));
  } finally {
    if (previous===undefined) delete process.env.AVT_ADMIN_EMAILS; else process.env.AVT_ADMIN_EMAILS=previous;
    await pool.query("DELETE FROM admin_audit_log WHERE session_id LIKE 'fixture-session-%'");
    await new Promise(resolve=>server.close(resolve));
  }
});
test.after(async () => { await pool.end(); });
