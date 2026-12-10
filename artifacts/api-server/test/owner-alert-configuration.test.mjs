import { test } from "node:test";
import assert from "node:assert/strict";
import { ownerAlertConfiguration, ownerAlertRecipientAllowed, senderEmailAddress } from "../src/lib/owner-alert-configuration.ts";

test("display-name parsing rejects header injection and malformed senders",()=>{
  assert.equal(senderEmailAddress("Any Video Translate Alerts <alerts@anyvideotranslate.com>"),"alerts@anyvideotranslate.com");
  assert.equal(senderEmailAddress("alerts@example.test"),"alerts@example.test");
  for(const invalid of ["Alerts <bad>","a@example.test\r\nBcc: other@example.test","a@example.test,other@example.test","<a@example.test>"])
    assert.throws(()=>senderEmailAddress(invalid));
});
test("a separate recipient is allowed only by explicit server configuration and a verified owner",()=>{
  delete process.env.OWNER_ALERT_FROM;
  delete process.env.OWNER_ALERT_TO;
  const owner={primaryEmailAddress:{emailAddress:"admin@anyvideotranslate.com",verification:{status:"verified"}}};
  assert.equal(ownerAlertConfiguration(),undefined);
  assert.equal(ownerAlertRecipientAllowed(owner,"hello@anyvideotranslate.com"),false);
  process.env.OWNER_ALERT_FROM="Any Video Translate Alerts <alerts@anyvideotranslate.com>";
  assert.throws(()=>ownerAlertConfiguration(),/both/);
  process.env.OWNER_ALERT_TO="hello@anyvideotranslate.com";
  assert.equal(ownerAlertRecipientAllowed(owner,"hello@anyvideotranslate.com"),true);
  assert.equal(ownerAlertRecipientAllowed(owner,"other@example.test"),false);
  assert.equal(ownerAlertRecipientAllowed({...owner,banned:true},"hello@anyvideotranslate.com"),false);
  assert.equal(ownerAlertRecipientAllowed({...owner,locked:true},"hello@anyvideotranslate.com"),false);
  assert.equal(ownerAlertRecipientAllowed({primaryEmailAddress:{...owner.primaryEmailAddress,verification:{status:"unverified"}}},"hello@anyvideotranslate.com"),false);
  assert.equal(ownerAlertRecipientAllowed({primaryEmailAddress:{...owner.primaryEmailAddress,emailAddress:"hello@anyvideotranslate.com"}},"hello@anyvideotranslate.com"),false);
  delete process.env.OWNER_ALERT_FROM;
  delete process.env.OWNER_ALERT_TO;
});
