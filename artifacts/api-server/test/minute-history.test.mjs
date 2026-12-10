import { test } from "node:test";
import assert from "node:assert/strict";
import { minuteReference, reservationHistory, purchaseHistory } from "../src/lib/minute-history-state.ts";

const base = { job_id:"fixture", status:"settled", minutes:2, billing_exempt:false,
  promo_minutes:0, promo_debited:false, refunded_paid_minutes:null, refunded_at:null,
  created_at:"2026-10-13T10:00:00Z", state:{filename:"example.mp4",stage:"done"} };
test("support references are stable, bounded and scoped to account/source/kind", () => {
  const ref = minuteReference("owner", "translation", "job");
  assert.match(ref,/^AVT-[A-F0-9]{12}$/);
  assert.equal(ref,minuteReference("owner","translation","job"));
  assert.notEqual(ref,minuteReference("other","translation","job"));
  assert.notEqual(ref,minuteReference("owner","refund","job"));
});
test("completed jobs use the actual settled amount and file name",()=>{
  assert.equal(reservationHistory(base)[0].minutes,-2);
  assert.equal(reservationHistory(base)[0].description,"example.mp4");
});
test("owner tests and corrections do not invent paid deductions",()=>{
  assert.equal(reservationHistory({...base,billing_exempt:true})[0].minutes,0);
});
test("stopped partial output is Cancelled and shows only its settled charge",()=>{
  const entry = reservationHistory({...base,minutes:1,state:{...base.state,partial:true}})[0];
  assert.equal(entry.status,"Cancelled"); assert.equal(entry.minutes,-1);
});
test("released failed holds are zero, not a refund",()=>{
  const entries = reservationHistory({...base,status:"released",state:{...base.state,stage:"failed",error:"Speech unavailable"}});
  assert.equal(entries.length,1); assert.equal(entries[0].minutes,0); assert.equal(entries[0].status,"Failed");
});
test("a hold with no known outcome invents no completed/cancelled entry",()=>{
  assert.deepEqual(reservationHistory({...base,status:"released",state:null}),[]);
  assert.deepEqual(reservationHistory({...base,status:"settlement_uncertain"}),[]);
});
test("old cancelled records cannot invent a paid refund",()=>{
  const entries=reservationHistory({...base,status:"cancelled",state:{stage:"removed"}});
  assert.equal(entries.length,1); assert.equal(entries[0].minutes,0);
});
test("confirmed refunds retain debit and refund separately; consumed promo is not refunded",()=>{
  const entries=reservationHistory({...base,status:"cancelled",promo_minutes:1,promo_debited:true,
    refunded_paid_minutes:1,refunded_at:"2026-10-13T10:05:00Z",state:{...base.state,stage:"removed"}});
  assert.equal(entries[0].minutes,-2); assert.equal(entries[1].minutes,1);
  assert.equal(entries[1].status,"Refunded"); assert.match(entries[1].description,/example.mp4/);
});
test("real purchase pack and quantity, including legacy products",()=>{
  const purchase={id:"purchase",quantity:2,status:"owned",purchased_at:1791885600000};
  assert.equal(purchaseHistory(purchase,"avt_minutes_60b").minutes,120);
  assert.equal(purchaseHistory(purchase,"avt_minutes_10").minutes,20);
  assert.equal(purchaseHistory(purchase,"unknown_product"),null);
  assert.throws(()=>purchaseHistory({...purchase,status:"failed"},"avt_minutes_15"),/Invalid/);
});
test("purchase refunds never invent a minute reversal or refund timestamp",()=>{
  const item=purchaseHistory({id:"purchase",quantity:1,status:"refunded",purchased_at:1791885600000},"avt_minutes_15");
  assert.equal(item.minutes,0); assert.equal(item.status,"Refunded");
  assert.match(item.description,/purchase date; minute reversal not reported/);
});
