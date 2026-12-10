import test, { mock } from "node:test";
import assert from "node:assert/strict";

// No live Clerk/provider requests or real credentials are used.
let captured;
mock.module("http-proxy-middleware", {
  namedExports: { createProxyMiddleware: options => {
    captured = options;
    return (_req, _res, next) => next();
  } },
});
const { clerkProxyMiddleware, NETLIFY_WEB_ORIGIN } =
  await import("../src/middlewares/clerkProxyMiddleware.ts");

test("fixed Netlify proxy covers no-Origin scripts and OAuth callbacks", () => {
  clerkProxyMiddleware(NETLIFY_WEB_ORIGIN);
  for (const headers of [
    { host: "plum-pastel-objectmodel.replit.app" },
    { origin: NETLIFY_WEB_ORIGIN, "x-forwarded-host": "plum-pastel-objectmodel.replit.app" },
    { referer: "https://accounts.google.com/", host: "plum-pastel-objectmodel.replit.app" },
  ]) {
    const sent = new Map();
    captured.on.proxyReq({ setHeader: (k, v) => sent.set(k, v) },
      { headers, socket: { remoteAddress: "127.0.0.1" } });
    assert.equal(sent.get("Clerk-Proxy-Url"),
      "https://anyvideotranslate.com/api/__clerk");
    assert.equal(sent.get("Clerk-Secret-Key"), "sk_live_unit_test_only");
  }
});

test("both proxy paths strip only their prefix and preserve the request query", () => {
  clerkProxyMiddleware(NETLIFY_WEB_ORIGIN);
  for (const prefix of ["/api/netlify-clerk", "/api/__clerk"]) {
    assert.equal(captured.pathRewrite(prefix + "/v1/environment?example=1"),
      "/v1/environment?example=1");
    assert.equal(captured.pathRewrite(prefix + "/v1/oauth_callback?example=1"),
      "/v1/oauth_callback?example=1");
  }
  assert.equal(captured.pathRewrite("/v1/environment?example=1"),
    "/v1/environment?example=1");
  assert.equal(captured.pathRewrite("/api/__clerk-evil/v1"), "/api/__clerk-evil/v1");
});

test("original Replit/Android proxy remains on its original public host", () => {
  clerkProxyMiddleware();
  const sent = new Map();
  captured.on.proxyReq({ setHeader: (k, v) => sent.set(k, v) }, {
    headers: {
      "x-forwarded-host": "plum-pastel-objectmodel.replit.app",
      "x-forwarded-proto": "https",
    },
    socket: { remoteAddress: "127.0.0.1" },
  });
  assert.equal(sent.get("Clerk-Proxy-Url"),
    "https://plum-pastel-objectmodel.replit.app/api/__clerk");
});
