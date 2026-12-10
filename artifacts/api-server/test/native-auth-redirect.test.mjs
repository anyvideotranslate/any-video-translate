import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureNativeAuthRedirect,
  NATIVE_AUTH_REDIRECT_URL,
  FINAL_NATIVE_AUTH_REDIRECT_URL,
  NATIVE_AUTH_REDIRECT_URLS,
  shouldRegisterNativeAuthRedirects,
} from "../src/lib/native-auth-redirect.ts";

test("production callback registration uses the live server credential, not a raw publishable key", () => {
  assert.equal(shouldRegisterNativeAuthRedirects({
    NODE_ENV: "production", CLERK_SECRET_KEY: "sk_live_fixture",
  }), true);
});

test("development, test credentials and isolated production checks cannot register callbacks", () => {
  for (const env of [
    { NODE_ENV: "development", CLERK_SECRET_KEY: "sk_live_fixture" },
    { NODE_ENV: "production", CLERK_SECRET_KEY: "sk_test_fixture" },
    { NODE_ENV: "production" },
    { NODE_ENV: "production", CLERK_SECRET_KEY: "sk_live_fixture", PREPUBLISH_DB_SCHEMA: "isolated_fixture" },
  ]) assert.equal(shouldRegisterNativeAuthRedirects(env), false);
});

test("existing exact callbacks for both Android apps are left untouched", async () => {
  let writes = 0;
  await ensureNativeAuthRedirect({ redirectUrls: {
    getRedirectUrlList: async () => ({ data: NATIVE_AUTH_REDIRECT_URLS.map(url => ({ url })) }),
    createRedirectUrl: async () => { writes++; throw new Error("Unexpected write"); },
  } });
  assert.equal(writes, 0);
});

test("missing Android callbacks are added without replacing unrelated redirects", async () => {
  const writes = [];
  await ensureNativeAuthRedirect({ redirectUrls: {
    getRedirectUrlList: async () => ({ data: [{ url: "https://example.com/other-callback" }] }),
    createRedirectUrl: async (params) => { writes.push(params); return params; },
  } });
  assert.deepEqual(writes, [
    { url: "any-video-translate://sso-callback" },
    { url: "anyvideotranslate://sso-callback" },
  ]);
});

test("an existing sharetest callback is preserved and only the final callback is added", async () => {
  const writes = [];
  await ensureNativeAuthRedirect({ redirectUrls: {
    getRedirectUrlList: async () => ({ data: [{ url: NATIVE_AUTH_REDIRECT_URL }] }),
    createRedirectUrl: async (params) => { writes.push(params); return params; },
  } });
  assert.deepEqual(writes, [{ url: FINAL_NATIVE_AUTH_REDIRECT_URL }]);
});

test("an existing final callback is preserved and only the sharetest callback is added", async () => {
  const writes = [];
  await ensureNativeAuthRedirect({ redirectUrls: {
    getRedirectUrlList: async () => ({ data: [{ url: FINAL_NATIVE_AUTH_REDIRECT_URL }] }),
    createRedirectUrl: async (params) => { writes.push(params); return params; },
  } });
  assert.deepEqual(writes, [{ url: NATIVE_AUTH_REDIRECT_URL }]);
});

test("concurrent registration is accepted only after verifying the exact callback", async () => {
  let reads = 0;
  await ensureNativeAuthRedirect({ redirectUrls: {
    getRedirectUrlList: async () => ({ data: ++reads === 1
      ? [{ url: NATIVE_AUTH_REDIRECT_URL }]
      : NATIVE_AUTH_REDIRECT_URLS.map(url => ({ url })) }),
    createRedirectUrl: async () => { throw new Error("Already registered"); },
  } });
  assert.equal(reads, 2);
});

test("a legacy callback cannot mask failed registration of the final callback", async () => {
  await assert.rejects(ensureNativeAuthRedirect({ redirectUrls: {
    getRedirectUrlList: async () => ({ data: [{ url: NATIVE_AUTH_REDIRECT_URL }] }),
    createRedirectUrl: async () => { throw new Error("Final registration denied"); },
  } }), /Final registration denied/);
});

test("a different callback in the creation response is not confirmation", async () => {
  await assert.rejects(ensureNativeAuthRedirect({ redirectUrls: {
    getRedirectUrlList: async () => ({ data: [{ url: NATIVE_AUTH_REDIRECT_URL }] }),
    createRedirectUrl: async () => ({ url: NATIVE_AUTH_REDIRECT_URL }),
  } }), /did not confirm/);
});

test("repeated startup registers each missing callback only once", async () => {
  const data = [];
  const writes = [];
  const client = { redirectUrls: {
    getRedirectUrlList: async () => ({ data: [...data] }),
    createRedirectUrl: async (params) => { writes.push(params); data.push(params); return params; },
  } };
  await ensureNativeAuthRedirect(client);
  await ensureNativeAuthRedirect(client);
  assert.deepEqual(writes, NATIVE_AUTH_REDIRECT_URLS.map(url => ({ url })));
});

test("a denied registration is not reported as success", async () => {
  await assert.rejects(ensureNativeAuthRedirect({ redirectUrls: {
    getRedirectUrlList: async () => ({ data: [] }),
    createRedirectUrl: async () => { throw new Error("Permission denied"); },
  } }), /Permission denied/);
});