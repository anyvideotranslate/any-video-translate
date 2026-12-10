import { mock, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

const requests=[];
let active=true,failed=false;
const unexpectedDependency = async () => { throw Error("History route called an unrelated fixture dependency"); };
mock.module("@clerk/express",{namedExports:{
  getAuth:req=>({userId:req.header("x-test-user")||null}),
  clerkClient:{users:{getUser:unexpectedDependency}},
}});
mock.module("../src/lib/translation-billing.ts",{namedExports:{
  getCreditBalance:async()=>({balance:5,reserved:0,available:5}),
  grantStarterMinutes:async()=>({granted:false,balance:5}),
}});
mock.module("../src/lib/account-state.ts",{namedExports:{isAccountActive:async()=>active}});
// Tester redemption is a different route. Mock its boundary rather than loading
// its real lock/database dependencies through the deliberately partial mocks.
mock.module("../src/lib/tester-codes.ts",{namedExports:{redeemTesterCode:unexpectedDependency}});
mock.module("../src/lib/billing-units.ts",{namedExports:{
  billingConfiguration:async()=>({version:2,active:true,paused:false,cutoverAt:null}),
}});
mock.module("../src/lib/owner-testing.ts",{namedExports:{hasOwnerTestingAccess:async()=>false,OWNER_TEST_AVAILABLE_MINUTES:10000}});
mock.module("../src/lib/promo-minutes.ts",{namedExports:{welcomeMinutes:async()=>5}});
mock.module("../src/lib/revenuecat-credits.ts",{namedExports:{revenueCatMinutesCurrencyCode:"minutes"}});
mock.module("../src/lib/minute-history.ts",{namedExports:{getMinuteHistory:async id=>{
  requests.push(id);
  if(failed)throw Error("fixture outage");
  return {items:[],purchaseHistoryAvailable:true,unit_version:2};
}}});
const {default:router}=await import("../src/routes/credits.ts");

test("minutes history requires auth, account admission and never accepts another user ID",async()=>{
  const app=express();app.use(express.json());app.use("/api/credits",router);
  const server=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  const url=`http://127.0.0.1:${server.address().port}/api/credits/history`;
  const headers={"x-billing-unit-version":"2"};
  try{
    let response=await fetch(url,{headers});
    assert.equal(response.status,401);assert.equal(requests.length,0);
    active=false;
    response=await fetch(url,{headers:{...headers,"x-test-user":"owner"}});
    assert.equal(response.status,403);assert.equal(requests.length,0);
    active=true;
    response=await fetch(`${url}?userId=other`,{headers:{...headers,"x-test-user":"owner"}});
    assert.equal(response.status,200);assert.deepEqual(await response.json(),{items:[],purchaseHistoryAvailable:true,unit_version:2});
    assert.deepEqual(requests,["owner"]);
    assert.match(response.headers.get("cache-control"),/no-store/);
    response=await fetch(url,{headers:{"x-test-user":"owner"}});
    assert.equal(response.status,426);
    assert.deepEqual(requests,["owner"]);
    failed=true;
    response=await fetch(url,{headers:{...headers,"x-test-user":"owner"}});
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{error:"Minutes history is temporarily unavailable. Please try again."});
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
