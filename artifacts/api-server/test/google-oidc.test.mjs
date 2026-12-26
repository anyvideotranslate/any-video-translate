import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { verifyGoogleIdToken } from "../src/lib/google-oidc.ts";

const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const { publicKey, privateKey } = pair();
const keys = async () => [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }];
const expected = { audience: "avt-reconciler", email: "avt-scheduler@p.iam.gserviceaccount.com" };
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(overrides = {}, key = privateKey) {
  const body = `${b64({ alg: "RS256", kid: "k1" })}.${b64({ iss: "https://accounts.google.com",
    aud: expected.audience, email: expected.email, email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 60, ...overrides })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}

test("accepts only the scheduler's current Google token", async () => {
  assert.equal(await verifyGoogleIdToken(token(), expected, keys), true);
  for (const bad of [token({ aud: "other" }), token({ email: "a@b.c" }), token({ email_verified: false }),
    token({ exp: 1 }), token({ iss: "https://evil.example" }), token({}, pair().privateKey), "a.b.c", ""]) {
    assert.equal(await verifyGoogleIdToken(bad, expected, keys), false);
  }
});
