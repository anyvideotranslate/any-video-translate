import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { bounded } from "../src/lib/translate-flow.ts";
import * as progress from "@workspace/api-client-react/translation-progress";

const ts = createRequire(import.meta.url)("typescript");
async function load(path, globals = {}, dependencies = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const exports = {};
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, {
    exports, ...globals,
    require: name => {
      if (name === "@workspace/api-client-react/translation-progress") return progress;
      if (!(name in dependencies)) throw Error(`Unexpected dependency ${name}`);
      return dependencies[name];
    },
  });
  return exports;
}

test("only an authoritatively finished matching job clears its owner's saved pointer", async () => {
  const values = new Map();
  const jobs = await load("../src/lib/jobs.ts", {
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: key => values.delete(key),
    },
  });
  for (const stage of ["done", "failed", "removed"]) {
    jobs.setActiveId("owner", "job");
    jobs.setActiveId("other", "job");
    jobs.clearFinishedActiveId("owner", { job_id: "job", stage });
    assert.equal(jobs.getActiveId("owner"), null);
    assert.equal(jobs.getActiveId("other"), "job");
  }
  jobs.setActiveId("owner", "new-running-job");
  jobs.clearFinishedActiveId("owner", { job_id: "old-result", stage: "done" });
  jobs.clearFinishedActiveId("owner", { job_id: "new-running-job", stage: "translating" });
  assert.equal(jobs.getActiveId("owner"), "new-running-job");
});

async function apiFixture(fetch, getToken) {
  return (await load("../src/lib/api.ts", { fetch, Headers, AbortController }, {
    "./translate-flow": { bounded },
    "@clerk/react": { useAuth: () => ({ getToken }) },
    react: { useRef: current => ({ current }), useCallback: fn => fn },
    "./trial-limit": await load("../src/lib/trial-limit.ts"),
  })).useApi().api;
}

test("expired authentication refreshes once while preserving same-origin preview credentials", async () => {
  const requests = [], tokenOptions = [];
  const api = await apiFixture(async (path, options) => {
    assert.equal(path, "/api/fixture");
    requests.push(options);
    return requests.length === 1 ? new Response("{}", { status: 401 }) : Response.json({ ok: true });
  }, async options => { tokenOptions.push(options); return options?.skipCache ? "fresh-fixture-token" : "old-fixture-token"; });
  assert.equal((await api("/api/fixture", { method: "POST", json: { value: 1 } })).ok, true);
  assert.equal(requests.length, 2);
  assert.equal(tokenOptions[1].skipCache, true);
  assert.equal(requests[1].headers.get("Authorization"), "Bearer fresh-fixture-token");
  for (const options of requests) {
    assert.equal(options.credentials, "include");
    assert.equal(options.body, '{"value":1}');
  }
});

test("network failures never replay a potentially accepted mutation", async () => {
  let count = 0;
  const api = await apiFixture(async () => { count++; throw Error("Failed to fetch"); }, async () => "fixture-token");
  await assert.rejects(api("/api/fixture", { method: "POST", json: {} }), /Failed to fetch/);
  assert.equal(count, 1);
});

test("a second unauthorized response stops rather than looping token refresh", async () => {
  let count = 0;
  const api = await apiFixture(async () => { count++; return Response.json({ error: "Sign in again" }, { status: 401 }); }, async () => "fixture-token");
  await assert.rejects(api("/api/fixture"), error => error.status === 401);
  assert.equal(count, 2);
});

test("absolute and protocol-relative API URLs are rejected before sending auth", async () => {
  const api = await apiFixture(() => { throw Error("Must not fetch"); }, () => { throw Error("Must not obtain token"); });
  for (const path of ["https://example.invalid/api/credits", "//example.invalid/api/credits"]) {
    await assert.rejects(api(path), /relative \/api\/ URL/);
  }
});

test("status retries retain the error panel instead of alternating with a skeleton", async () => {
  const jobs = await load("../src/lib/jobs.ts");
  let lastError = null;
  let query = { error: Error("Failed to fetch"), isError: true, isPending: false, isSuccess: false, isFetching: false };
  const jsx = (type, props) => ({ type, props });
  const component = await load("../src/components/translate/ActiveJob.tsx", { document: { title: "Translate" } }, {
    react: { useState: () => [lastError, value => { lastError = value; }], useEffect: fn => fn(), useRef: current => ({current}) },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    wouter: { Link: "Link", useLocation: () => ["/translate",()=>{}] },
    "@tanstack/react-query": { useQuery: () => query, useQueryClient: () => ({ setQueryData: () => {} }) },
    "@clerk/react": { useAuth: () => ({ userId: "fixture" }) },
    "@/lib/api": { useApi: () => ({ api: () => { throw Error("No network permitted"); } }) },
    "@/lib/jobs": jobs,
    "./JobCard": { useNow: () => 123 },
    "./TranslationFailure": { default:"TranslationFailure" },
    "@/lib/translation-failure": { billingPending:()=>false },
    "./useJobCompletion": { useJobCompletion: () => {} },
    "./StopTranslation": { default: "StopTranslation" },
    "@/lib/use-leave-warning": { useLeaveWarning: () => {} },
  });
  const props = { id: "fixture", onClear: () => {} };
  assert.equal(component.default(props).props.role, "alert");
  for (let retry = 0; retry < 4; retry++) {
    query = { error: null, isError: false, isPending: true, isSuccess: false, isFetching: true };
    assert.equal(component.default(props).props.role, "alert");
  }
  query = { error: null, isPending: false, isSuccess: true, data: { stage: "done", job_id: "fixture", created_at: 100 } };
  assert.equal(component.default(props).type, "section");
  assert.equal(lastError, null);
});
