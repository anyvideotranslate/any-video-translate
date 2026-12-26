import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {pool} from "@workspace/db";
import {translationQuote} from "../src/lib/translation-policy";
import {billingConfiguration,assertSecondsBilling} from "../src/lib/billing-units";
import {grantStarterMinutes,getCreditBalance,reserveMinutes,settleMinutes,releaseMinutes,
  acknowledgeSettlement,settlePartialMinutes,previewPartialMinutes,
  startReservation,renewReservationLease,reconcilePendingCreditOperations} from "../src/lib/translation-billing";
import {getMinuteHistory} from "../src/lib/minute-history";
import {issueTesterCode,redeemTesterCode} from "../src/lib/tester-codes";
import {balances,calls,receipt} from "../src/lib/revenuecat-credits";
import {claimGuestTrial} from "../src/lib/guest-access";
import {lapsedJobStatus} from "../src/lib/lapsed-job";
import {formatSeconds,costSentence,signedSeconds} from "../../avt-website/src/lib/billing-format";
import * as native from "../../blank-expo-app/lib/billing-format";
import express from "express";
import africanAdmin from "../src/routes/african-admin";
const fresh=()=>randomUUID().replaceAll("-","");
before(async()=>{
  await pool.query(`
    CREATE TABLE translation_credit_settings(id int PRIMARY KEY,welcome_minutes int,unit_version int,financial_state text,updated_by text,updated_at timestamptz default now());
    INSERT INTO translation_credit_settings VALUES(1,300,2,'active',NULL,now());
    CREATE TABLE account_deletion_state(user_id text PRIMARY KEY,status text);
    CREATE TABLE guest_account_transfers(guest_id text PRIMARY KEY,user_id text,seconds int,created_at timestamptz default now());
    CREATE TABLE translation_billing_worker(worker_name text PRIMARY KEY,generation text,worker_started_at bigint,updated_at timestamptz default now());
    INSERT INTO translation_billing_worker VALUES('translation','fixture','1',now());
    CREATE TABLE translation_starter_grants(user_id text PRIMARY KEY,device_id text UNIQUE,status text,granted_minutes int default 300,guest_remaining_minutes int,created_at timestamptz default now(),updated_at timestamptz default now());
    CREATE TABLE translation_credit_reservations(job_id text PRIMARY KEY,user_id text,minutes int,status text default 'reserved',worker_generation text,billing_exempt boolean default false,promo_minutes int default 0,promo_debited boolean default false,partial_original_minutes int,refunded_paid_minutes int,refunded_at timestamptz,refunded_promo_minutes int default 0,system_failure_refund boolean default false,lease_expires_at timestamptz,job_started_at timestamptz,lease_lapsed_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());
    CREATE TABLE translation_promo_grants(id varchar(64) PRIMARY KEY,user_id text,email text,minutes int,remaining_minutes int,admin_id text,admin_email text,note text,created_at timestamptz default now(),expires_at timestamptz default now()+interval '30 days');
    CREATE TABLE translation_promo_allocations(job_id text,grant_id text,minutes int,PRIMARY KEY(job_id,grant_id));
    CREATE TABLE translation_web_history(job_id text PRIMARY KEY,user_id text,state jsonb,correction_job_id text,updated_at timestamptz default now());
    CREATE TABLE minute_history_references(reference text PRIMARY KEY,user_id text,kind text,source_id text,UNIQUE(user_id,kind,source_id));
    CREATE TABLE billing_unit_conversions(operation_key text PRIMARY KEY,user_id text,unit_version int,before_amount int,expected_amount int,status text,verified_at timestamptz);
    CREATE TABLE translation_tester_codes(id text PRIMARY KEY,code_hash text UNIQUE,max_uses int,uses int default 0,admin_id text,admin_email text,expires_at timestamptz default now()+interval '30 days');
    CREATE TABLE translation_tester_redemptions(code_id text,user_id text,grant_id text,PRIMARY KEY(code_id,user_id));
  `);
});
after(()=>pool.end());
test("server pricing: source ceil, final minimum, max 2x/4x, combined subtitle rounding",async()=>{
  for(const [duration,source,target,subs,expected] of [
    [0.1,"en","en",false,5],[5,"en","en",false,5],[12.3,"en","en",false,13],[108,"en","en",false,108],
    [12.3,"yo","en",false,26],[12.3,"en","yo",false,52],[12.3,"yo","yo",false,52],
    [12.3,"en","en",true,17],[0.1,"yo","so",true,5],[12.3,"yo","so",true,7],
  ]){const q=await translationQuote(duration,source,target,subs);assert.equal(q.minutes,expected);assert.equal(q.unit_version,2);}
  await assert.rejects(translationQuote(0,"en","en"),/readable/);
});
test("web/app formats match, including exact minimum wording and history signs",()=>{
  assert.equal(costSentence(5,887,2),"This video costs 0:05 (5-second minimum) · You have 14:47");
  for(const n of [0,5,13,887,900,3600,9000,24000])assert.equal(formatSeconds(n),native.formatSeconds(n));
  assert.equal(`${signedSeconds(-13)} · voice-note.mp4`,"−0:13 · voice-note.mp4");
  assert.equal(`${native.signedSeconds(900)} · 15-minute pack`,"+15:00 · 15-minute pack");
});
test("signup 300 seconds once across concurrent, reinstalled and web/app claims",async()=>{
  const user=fresh(),device=fresh();
  await Promise.all([grantStarterMinutes(user,device),grantStarterMinutes(user,device)]);
  await grantStarterMinutes(user,`web-account:${user}`);
  assert.equal((await getCreditBalance(user)).available,300);
  assert.equal(calls.filter(c=>c.id===user && c.amount>0).length,1);
  await assert.rejects(grantStarterMinutes(fresh(),device),/already been claimed/);
});
test("guest claims 300 seconds once per device, spends 13 atomically, never creates a provider wallet",async()=>{
  const device=fresh(),{id:user}=await claimGuestTrial(device),job=fresh();
  assert.equal((await claimGuestTrial(device)).id,user);
  assert.equal((await getCreditBalance(user)).available,300);
  await reserveMinutes(user,job,13,"fixture");await settleMinutes(user,job);await settleMinutes(user,job);
  assert.equal((await getCreditBalance(user)).available,287);
  assert.equal(calls.filter(c=>c.id===user).length,0);
});
test("purchase fixture gives 900 seconds once on receipt replay, then translation debits 13 once",async()=>{
  const user=fresh(),job=fresh();
  await receipt(user,"same-store-receipt",900);await receipt(user,"same-store-receipt",900);
  assert.equal((await getCreditBalance(user)).available,900);
  await reserveMinutes(user,job,13,"fixture");await reserveMinutes(user,job,13,"fixture");
  assert.equal((await getCreditBalance(user)).available,887);
  await settleMinutes(user,job);await settleMinutes(user,job);
  assert.equal((await getCreditBalance(user)).available,887);
  assert.equal(calls.filter(c=>c.id===user && c.amount<0).length,1);
  const history=await getMinuteHistory(user);assert.equal(history.items[0].minutes,-13);
});
test("not enough balance or a conflicting changed price never debits",async()=>{
  const user=fresh(),job=fresh();balances.set(user,12);
  await assert.rejects(reserveMinutes(user,job,13,"fixture"),/needs 0:13/);
  assert.equal((await getCreditBalance(user)).available,12);
  balances.set(user,100);await reserveMinutes(user,job,13,"fixture");
  await assert.rejects(reserveMinutes(user,job,26,"fixture"),/conflicting/);
  assert.equal(calls.filter(c=>c.id===user).length,0);
});
test("failed job and cancellation before output release every second",async()=>{
  const user=fresh(),job=fresh();balances.set(user,300);
  await reserveMinutes(user,job,17,"fixture");await releaseMinutes(user,job);await releaseMinutes(user,job);
  assert.equal((await getCreditBalance(user)).available,300);assert.equal(calls.filter(c=>c.id===user).length,0);
});
test("cancellation after unacknowledged debit refunds once; completed debit stays charged",async()=>{
  const user=fresh(),job=fresh();balances.set(user,300);
  await reserveMinutes(user,job,13,"fixture");await settleMinutes(user,job,false);
  await releaseMinutes(user,job);await releaseMinutes(user,job);
  assert.equal((await getCreditBalance(user)).available,300);
  const done=fresh();await reserveMinutes(user,done,13,"fixture");await settleMinutes(user,done);
  await releaseMinutes(user,done);assert.equal((await getCreditBalance(user)).available,287);
});
test("partial cancel charges saved seconds, releases the remainder and cannot be repriced",async()=>{
  const user=fresh(),job=fresh();balances.set(user,300);await reserveMinutes(user,job,108,"fixture");
  assert.equal((await previewPartialMinutes(user,job,13)).consumedMinutes,13);
  const result=await settlePartialMinutes(user,job,13);assert.equal(result.releasedMinutes,95);
  await acknowledgeSettlement(user,job);await settlePartialMinutes(user,job,13);
  assert.equal((await getCreditBalance(user)).available,287);
  await assert.rejects(settlePartialMinutes(user,job,12),/already finalized/);
});
test("owner access does not create a finite gift or debit",async()=>{
  const job=fresh();await reserveMinutes("fixture-owner",job,52,"fixture");await settleMinutes("fixture-owner",job);
  assert.equal((await getCreditBalance("fixture-owner")).unlimited,true);
  assert.equal(calls.filter(c=>c.id==="fixture-owner").length,0);
});
test("tester codes add 1800 once, enforce limit/expiry, spend promo first, expose real history",async()=>{
  const id=randomUUID(),code=fresh().toUpperCase(),user=fresh();
  await issueTesterCode(id,code,1,"admin","admin@example.invalid");
  await issueTesterCode(id,code,1,"admin","admin@example.invalid");
  const results=await Promise.all([redeemTesterCode(user,"tester@example.invalid",code),redeemTesterCode(user,"tester@example.invalid",code)]);
  assert.equal(results.filter(r=>r.redeemed).length,1);assert.equal((await getCreditBalance(user)).available,1800);
  await assert.rejects(redeemTesterCode(fresh(),"other@example.invalid",code),/limit/);
  const history=await getMinuteHistory(user);assert.equal(history.items[0].minutes,1800);
  const job=fresh();await reserveMinutes(user,job,13,"fixture");await settleMinutes(user,job);
  assert.equal((await getCreditBalance(user)).available,1787);assert.equal(calls.filter(c=>c.id===user).length,0);
  await pool.query("UPDATE translation_tester_codes SET expires_at=now()-interval '1 second' WHERE id=$1",[id]);
  assert.equal((await redeemTesterCode(user,"tester@example.invalid",code)).alreadyRedeemed,true);
  const expiredId=randomUUID(),expired=fresh();await issueTesterCode(expiredId,expired,2,"admin","admin@example.invalid");
  await pool.query("UPDATE translation_tester_codes SET expires_at=now()-interval '1 second' WHERE id=$1",[expiredId]);
  await assert.rejects(redeemTesterCode(fresh(),"x@example.invalid",expired),/expired/);
});
test("admin email grant converts 30 minutes to 1800 seconds and repeated request is idempotent",async()=>{
  const app=express();app.use(express.json());app.use((req,res,next)=>{res.locals.adminUserId="admin";res.locals.adminEmail="admin@example.invalid";next();});app.use(africanAdmin);
  const server=app.listen(0,"127.0.0.1");await new Promise(r=>server.once("listening",r));
  try{
    const body={id:randomUUID(),email:"tester@example.invalid",minutes:30,note:"seconds regression"};
    for(let i=0;i<2;i++){const r=await fetch(`http://127.0.0.1:${server.address().port}/grants`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});assert.equal(r.status,200);assert.equal((await r.json()).minutes,1800);}
    assert.equal((await getCreditBalance("admin-target")).available,1800);
  }finally{await new Promise(r=>server.close(r));}
});
test("paused or minute-based configuration blocks any new financial writes",async()=>{
  await pool.query("UPDATE translation_credit_settings SET financial_state='paused' WHERE id=1");
  await assert.rejects(assertSecondsBilling(),/cutover/);
  await assert.rejects(reserveMinutes(fresh(),fresh(),5,"fixture"),/cutover/);
  await pool.query("UPDATE translation_credit_settings SET unit_version=1,welcome_minutes=5,financial_state='active' WHERE id=1");
  assert.equal((await billingConfiguration()).active,false);
  await assert.rejects(grantStarterMinutes(fresh(),fresh()),/cutover/);
  await pool.query("UPDATE translation_credit_settings SET unit_version=2,welcome_minutes=300,financial_state='active' WHERE id=1");
});

test("leases: queued wait, running cap from job start, lapse releases and fails the job",async()=>{
  const {id:user}=await claimGuestTrial(fresh()),job=fresh();
  const at=(column)=>pool.query(`SELECT extract(epoch FROM ${column}-now())::int AS s FROM translation_credit_reservations WHERE job_id=$1`,[job]).then(r=>r.rows[0].s);
  await reserveMinutes(user,job,13,"fixture");
  assert.ok(await at("lease_expires_at")>3500);
  // Queued for 40 minutes: still startable, and the running cap counts from now.
  await pool.query("UPDATE translation_credit_reservations SET created_at=now()-interval '40 minutes' WHERE job_id=$1",[job]);
  assert.equal((await startReservation(user,job,"one")).started,true);
  assert.equal((await startReservation(user,job,"two")).reason,"already_started");
  assert.ok(await at("lease_expires_at")<=300);
  assert.equal((await renewReservationLease(user,job)).renewed,true);
  await pool.query("INSERT INTO translation_web_history(job_id,user_id,state) VALUES($1,$2,'{\"stage\":\"dubbing\"}')",[job,user]);
  await pool.query("UPDATE translation_credit_reservations SET lease_expires_at=now()-interval '1 second' WHERE job_id=$1",[job]);
  assert.equal(await lapsedJobStatus(user,job),null);
  assert.equal((await reconcilePendingCreditOperations()).expired,1);
  const shown=await lapsedJobStatus(user,job);
  assert.deepEqual([shown.stage,shown.billing_released,shown.released_minutes,shown.error],
    ["failed",true,13,"This translation failed. Your seconds were returned."]);
  assert.equal(await lapsedJobStatus("someone-else",job),null);
  assert.equal((await getCreditBalance(user)).available,300);
  assert.equal((await pool.query("SELECT state->>'stage' AS stage FROM translation_web_history WHERE job_id=$1",[job])).rows[0].stage,"failed");
  assert.equal((await startReservation(user,job,"one")).started,false);
});
