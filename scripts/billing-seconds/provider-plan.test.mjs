import {test} from "node:test";
import assert from "node:assert/strict";
import {providerSecondsPlan,grantPolicyIdentity} from "./provider-plan.mjs";
const fixture=()=>({
  unit_version:1,complete:true,
  currencies:[{code:"minutes",product_grants:[15,60,150,400,30].map((n,i)=>({
    amount:n,trial_amount:i===4?2:0,expire_at_cycle_end:i===4,product_ids:[`product${i}`],custom_policy:"preserve"}))}],
  products:["avt_minutes_15","avt_minutes_60b","avt_minutes_150","avt_minutes_400","legacy_30"].map((store_identifier,i)=>({id:`product${i}`,store_identifier,price:100+i})),
  customers:[{id:"account",balances:[{currency_code:"minutes",balance:14}]}],
});
test("complete replacement grant policy preserves legacy/trial/expiry mappings and product identities/prices",()=>{
  const input=fixture(),original=structuredClone(input),plan=providerSecondsPlan(input);
  assert.deepEqual(input,original);
  assert.deepEqual(plan.product_grants.map(g=>g.amount),[900,3600,9000,24000,1800]);
  assert.equal(plan.product_grants[4].trial_amount,120);assert.equal(plan.product_grants[4].expire_at_cycle_end,true);
  assert.equal(plan.product_grants[4].custom_policy,"preserve");
  assert.equal(plan.wallets[0].expected_after,840);assert.equal(plan.wallets[0].adjustment,826);
});
test("missing current packs, incomplete snapshots or invalid balances refuse a plan",()=>{
  const a=fixture();a.complete=false;assert.throws(()=>providerSecondsPlan(a));
  const b=fixture();b.currencies[0].product_grants.pop();b.currencies[0].product_grants.pop();assert.throws(()=>providerSecondsPlan(b));
  const c=fixture();c.customers[0].balances[0].balance=1.5;assert.throws(()=>providerSecondsPlan(c));
});
test("policy identity ignores row/ID order, grouping and response metadata only",()=>{
  const g={object:"virtual_currency.product_grant",product_ids:["a","b"],amount:900,trial_amount:30,expire_at_cycle_end:true};
  const separate=[{...g,product_ids:["b"]},{...g,product_ids:["a"]}];
  assert.equal(grantPolicyIdentity([g]),grantPolicyIdentity(separate));
  const {object,...writable}=g;
  assert.equal(grantPolicyIdentity([g]),grantPolicyIdentity([{...writable,product_ids:["b","a"]}]));
  for(const change of [{amount:901},{trial_amount:0},{expire_at_cycle_end:false},{product_ids:["a"]},{product_ids:["a","c"]}])
    assert.notEqual(grantPolicyIdentity([g]),grantPolicyIdentity([{...g,...change}]));
  assert.throws(()=>grantPolicyIdentity([g,g]),/duplicate/);
  assert.throws(()=>grantPolicyIdentity([{...g,future_policy:true}]),/Unsupported/);
});
