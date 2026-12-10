import { mock, test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";

const balances=new Map(), adjustments=new Map();
let loseResponse=false;
mock.module("../src/lib/revenuecat-credits.ts",{namedExports:{
  getRevenueCatMinutes:async id=>balances.get(id)??0,
  adjustRevenueCatMinutes:async(id,amount,key)=>{
    if(!adjustments.has(key)){adjustments.set(key,amount);balances.set(id,(balances.get(id)??0)+amount)}
    if(loseResponse){loseResponse=false;throw Error("fixture response lost")}
  },
}});
const { grantStarterMinutes }=await import("../src/lib/translation-billing.ts");
after(()=>pool.end());

test("real PostgreSQL starter claims grant fresh accounts 300 seconds once, with concurrent and lost-response retries",async()=>{
  const schema=(await pool.query("SELECT current_schema() AS schema")).rows[0].schema;
  assert.match(schema,/^avt_prepublish_\d+_\d+$/,"Only an isolated fixture schema may be used");
  // Activate seconds only inside the verified ephemeral schema. The real ledger
  // and provider are untouched; missing cutover metadata must fail closed.
  await pool.query(`INSERT INTO translation_credit_settings
    (id,welcome_minutes,unit_version,financial_state) VALUES(1,300,2,'active')
    ON CONFLICT(id) DO UPDATE SET welcome_minutes=300,unit_version=2,financial_state='active'`);
  const id=`fixture-${randomUUID()}`,device=`fixture-device-${randomUUID()}`;
  const results=await Promise.all(Array.from({length:5},()=>grantStarterMinutes(id,device)));
  assert.equal(results.filter(r=>r.granted).length,1);
  assert.equal(balances.get(id),300);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM translation_starter_grants WHERE user_id=$1",[id])).rows[0].n,1);
  await grantStarterMinutes(id,`web-account:${id}`); // Android/web share account eligibility.
  assert.equal(balances.get(id),300);
  await assert.rejects(grantStarterMinutes(`fixture-${randomUUID()}`,device),/already been claimed/);
  const retry=`fixture-${randomUUID()}`;
  loseResponse=true;
  await assert.rejects(grantStarterMinutes(retry,`web-account:${retry}`),/response lost/);
  assert.equal(balances.get(retry),300);
  await grantStarterMinutes(retry,`web-account:${retry}`);
  assert.equal(balances.get(retry),300);
  assert.equal(adjustments.get(`starter-minutes:${retry}`),300);
});
