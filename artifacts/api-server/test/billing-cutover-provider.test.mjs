import test from "node:test";
import assert from "node:assert/strict";
import {grantPolicyUpdateBody} from "../src/lib/billing-cutover-provider.ts";

const grant=()=>({object:"virtual_currency.product_grant",product_ids:["current","legacy"],
  amount:24000,trial_amount:120,expire_at_cycle_end:true});

test("grant updates strip read-only metadata and preserve all writable policy fields",()=>{
  const original=grant(),before=structuredClone(original);
  const body=grantPolicyUpdateBody([original]);
  assert.deepEqual(body,{product_grants:[{product_ids:["current","legacy"],amount:24000,
    trial_amount:120,expire_at_cycle_end:true}]});
  assert.deepEqual(original,before);
  assert.notEqual(body.product_grants[0].product_ids,original.product_ids);
});

test("recovery accepts the original minute policy without changing its values",()=>{
  const original={...grant(),amount:400,trial_amount:2,expire_at_cycle_end:false};
  assert.deepEqual(grantPolicyUpdateBody([original]).product_grants[0],
    {product_ids:["current","legacy"],amount:400,trial_amount:2,expire_at_cycle_end:false});
});

test("unknown policy fields and malformed amounts fail rather than lose settings",()=>{
  assert.throws(()=>grantPolicyUpdateBody([{...grant(),future_policy:true}]),/Unsupported/);
  assert.throws(()=>grantPolicyUpdateBody([{...grant(),amount:1.5}]),/Invalid/);
  assert.throws(()=>grantPolicyUpdateBody([{...grant(),product_ids:[]}]),/Invalid/);
  assert.throws(()=>grantPolicyUpdateBody([{...grant(),expire_at_cycle_end:null}]),/Invalid/);
});
