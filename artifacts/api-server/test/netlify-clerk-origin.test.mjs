import test from "node:test";
import assert from "node:assert/strict";
import {
  getClerkProxyHost, isNetlifyWebOrigin, NETLIFY_WEB_ORIGIN,
  CLERK_PROXY_PATH, NETLIFY_CLERK_PROXY_PATH,
} from "../src/middlewares/clerkProxyMiddleware.ts";

test("approved Netlify browser origin overrides the backend edge host", () => {
  assert.equal(getClerkProxyHost({ headers: {
    origin: NETLIFY_WEB_ORIGIN,
    host: "plum-pastel-objectmodel.replit.app",
    "x-forwarded-host": "plum-pastel-objectmodel.replit.app",
  } }), "anyvideotranslate.com");
});

test("all other origins keep the existing backend/native hostname selection", () => {
  for (const origin of [
    undefined, "null", "http://anyvideotranslate.com", "https://anyvideotranslate.com:444",
    "https://anyvideotranslate.com.evil.test", "https://evil.test",
    "https://anyvideotranslate.com@evil.test", "https://listen.anyvideotranslate.com",
    "https://www.anyvideotranslate.com",
  ]) {
    assert.equal(isNetlifyWebOrigin(origin), false);
    assert.equal(getClerkProxyHost({ headers: {
      origin, "x-forwarded-host": "plum-pastel-objectmodel.replit.app",
    } }), "plum-pastel-objectmodel.replit.app");
  }
});

test("multi-hop, array, host-only and absent header behavior is preserved", () => {
  assert.equal(getClerkProxyHost({ headers: {
    "x-forwarded-host": " first.example , second.example ",
  } }), "first.example");
  assert.equal(getClerkProxyHost({ headers: {
    "x-forwarded-host": [" first.example , second.example ", "third.example"],
  } }), "first.example");
  assert.equal(getClerkProxyHost({ headers: { host: " native.example " } }), "native.example");
  assert.equal(getClerkProxyHost({ headers: {} }), undefined);
});

test("Netlify gets a separate fixed-host route, not a secret or DNS change", () => {
  assert.equal(NETLIFY_WEB_ORIGIN, "https://anyvideotranslate.com");
  assert.equal(NETLIFY_CLERK_PROXY_PATH, "/api/netlify-clerk");
  assert.equal(CLERK_PROXY_PATH, "/api/__clerk");
});
