import assert from "node:assert/strict";
import { mock, test, beforeEach } from "node:test";
import express from "express";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";

// The filtered pnpm runner starts in scripts/, unlike the API service.
// Resolve the real, read-only language configuration from the project root.
process.chdir(fileURLToPath(new URL("../../../", import.meta.url)));

const ownerEmail = "owner@example.test";
const users = new Map();
const reservations = new Map();
const purchasers = new Set();
const deleted = new Set();
let remoteBalance = 0;
let remoteReads = 0;
let adjustments = [];
let clerkUnavailable = false;
let cancelDuringExemptUpdate = false;
let quotaCalls = [];
let quotaReleases = [];
let quotaDay = null;

function user(email = ownerEmail, verified = true, extras = {}) {
  return {
    primaryEmailAddress: { emailAddress: email, verification: { status: verified ? "verified" : "unverified" } },
    ...extras,
  };
}

async function query(sql, values = []) {
  if (sql.includes("FROM translation_credit_settings")) return { rows: [{
    welcome_minutes: 300, version: "2", state: "active", cutover_at: null,
  }] };
  if (sql.includes("FROM account_deletion_state")) {
    return { rows: deleted.has(values[0]) ? [{ status: "deleting" }] : [] };
  }
  if (sql.includes("FROM translation_billing_worker")) {
    return { rows: [{ generation: "worker-test" }] };
  }
  if (sql.includes("SUM(minutes-promo_minutes)")) {
    const reserved = [...reservations.values()].filter((row) =>
      row.user_id === values[0] && !row.billing_exempt && values[1].includes(row.status),
    ).reduce((sum, row) => sum + row.minutes, 0);
    return { rows: [{ reserved: String(reserved) }] };
  }
  if (sql.includes("SELECT") && sql.includes("FROM translation_credit_reservations")) {
    const row = reservations.get(values[0]);
    return { rows: row ? [{ ...row }] : [] };
  }
  if (sql.includes("INSERT INTO translation_credit_reservations")) {
    reservations.set(values[0], {
      job_id: values[0], user_id: values[1], minutes: values[2],
      status: sql.includes("'reserved'") ? "reserved" : values[3],
      worker_generation: sql.includes("'reserved'") ? values[3] : values[4],
      billing_exempt: values[4] === true,
      promo_minutes: 0, promo_debited: false,
    });
  }
  if (sql.includes("UPDATE translation_credit_reservations")) {
    const row = reservations.get(values[0]);
    if (sql.includes("SET promo_debited=true")) {
      if (!row || row.user_id !== values[1] || row.promo_debited) return { rows: [] };
      row.promo_debited = true;
      return { rows: [{ job_id: values[0] }] };
    }
    const literal = /SET status = '([^']+)'/.exec(sql)?.[1];
    if (!row || row.user_id !== values[1]) throw new Error("Invalid synthetic update");
    if (sql.includes("THEN 'refund_pending' ELSE 'settlement_applied'")) {
      row.status = row.status === "cancel_requested" ? "refund_pending" : "settlement_applied";
    } else if (sql.includes("THEN 'cancel_requested' ELSE 'settlement_uncertain'")) {
      row.status = row.status === "cancel_requested" ? "cancel_requested" : "settlement_uncertain";
    } else if (cancelDuringExemptUpdate && row.billing_exempt && values[2] === "settlement_applied") {
      cancelDuringExemptUpdate = false;
      row.status = "cancel_requested"; // conditional SQL update affects zero rows
    } else {
      row.status = literal ?? values[2];
    }
  }
  return { rows: [] };
}

mock.module("@clerk/express", {
  namedExports: { getAuth: (req) => ({ userId: req.header("x-test-user-id") || null }),
    clerkClient: { users: { async getUser(id) {
    if (clerkUnavailable) throw new Error("Synthetic identity service failure");
    const found = users.get(id);
    if (!found) throw new Error("Unknown synthetic user");
    return found;
  } } } },
});
mock.module("@workspace/db", {
  namedExports: { pool: { query, async connect() { return { query, release() {} }; } } },
});
mock.module(new URL("../src/lib/account-state.ts", import.meta.url).href, {
  namedExports: {
    accountAdvisoryKey: (id) => `synthetic-account:${id}`,
    isAccountActive: async (id) => !deleted.has(id),
  },
});
// These routes are outside owner admission; keep their lock/history imports out
// of this deliberately partial account/database fixture.
const unrelatedRoute = async () => { throw Error("Unexpected sibling-route dependency"); };
mock.module(new URL("../src/lib/tester-codes.ts", import.meta.url).href, {
  namedExports: { redeemTesterCode: unrelatedRoute },
});
mock.module(new URL("../src/lib/minute-history.ts", import.meta.url).href, {
  namedExports: { getMinuteHistory: unrelatedRoute },
});
mock.module(new URL("../src/lib/revenuecat-credits.ts", import.meta.url).href, {
  namedExports: {
    revenueCatMinutesCurrencyCode: "minutes",
    async getRevenueCatMinutes() { remoteReads++; return remoteBalance; },
    async getRevenueCatPurchaseHistory() { return []; },
    async hasRevenueCatPurchase(id) { return purchasers.has(id); },
    async adjustRevenueCatMinutes(id, amount, key) { adjustments.push({ id, amount, key }); },
  },
});
mock.module(new URL("../src/lib/translation-test-quota.ts", import.meta.url).href, {
  namedExports: {
    async reserveTranslationTestAdmission(kind) {
      quotaCalls.push(kind);
      if (!quotaDay) throw Object.assign(Error("You’ve used today’s free translations. Buy minutes to keep going, or come back tomorrow."),{statusCode:429,code:"trial_account_limit"});
      return quotaDay;
    },
    async releaseTranslationTestAdmission(kind, day) { quotaReleases.push({ kind, day }); },
    secondsUntilNextUtcDay: () => 60,
    hasTrialTesterAccess: async()=>false,
    trialDevice: async()=>"fixture-device",
  },
});
mock.module("../src/lib/trial-cost-safety.ts",{namedExports:{
  reserveTrialCost:async()=>{},
}});
mock.module("../src/lib/preparation-admission.ts",{namedExports:{
  preparationAdmission:unrelatedRoute,
}});
const { matchesOwnerTestingAccount, hasOwnerTestingAccess } = await import("../src/lib/owner-testing.ts");
const { getCreditBalance, reserveMinutes, settleMinutes, releaseMinutes } =
  await import("../src/lib/translation-billing.ts");
const { default: creditsRouter } = await import("../src/routes/credits.ts");
const { translationProxy } = await import("../src/routes/translation-proxy.ts");
const { default: internalBillingRouter } = await import("../src/routes/internal-billing.ts");

beforeEach(() => {
  process.env.AVT_OWNER_TEST_EMAIL = ownerEmail;
  users.clear(); reservations.clear(); deleted.clear(); purchasers.clear();
  users.set("owner", user()); users.set("other", user("other@example.test"));
  remoteBalance = 0; remoteReads = 0; adjustments = []; clerkUnavailable = false;
  cancelDuringExemptUpdate = false;
  quotaCalls = []; quotaReleases = []; quotaDay = null;
});
test("only the verified owner bypasses the exhausted public upload cap; headers cannot spoof access", async () => {
  const saved = {
    session: process.env.SESSION_SECRET,
    backend: process.env.TRANSLATION_BACKEND_URL,
  };
  let upstreamStatus = 200;
  const forwarded = [];
  const workerApp = express();
  workerApp.use((req, res) => {
    forwarded.push({ path: req.path, user: req.header("x-translation-user-id") });
    req.resume();
    req.on("end", () => res.status(upstreamStatus).json({ ok: upstreamStatus === 200 }));
  });
  const worker = workerApp.listen(0, "127.0.0.1");
  await new Promise((resolve) => worker.once("listening", resolve));
  process.env.SESSION_SECRET = "synthetic-test-gateway-secret";
  process.env.TRANSLATION_BACKEND_URL = `http://127.0.0.1:${worker.address().port}`;
  const app = express();
  app.use("/translation", translationProxy);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/translation`;
  const send = (id, path, extraHeaders = {}, body) => fetch(base + path, {
    method: "POST",
    headers: { "x-billing-unit-version": "2", ...(id ? { "x-test-user-id": id } : {}), ...extraHeaders },
    body,
  });
  try {
    for (const path of ["/upload-intents", "/jobs"]) {
      assert.equal((await send("owner", path)).status, 200);
    }
    assert.deepEqual(quotaCalls, []);
    assert.deepEqual(forwarded.map((req) => req.user), ["owner", "owner"]);
    // A rejected owner upload never releases a slot reserved by another user.
    upstreamStatus = 400;
    assert.equal((await send("owner", "/jobs")).status, 400);
    assert.deepEqual(quotaReleases, []);
    assert.equal((await send("owner", "/unchecked")).status, 404);
    assert.equal((await send("owner", "/upload-intents", {}, "x")).status, 413);
    assert.equal((await send(null, "/jobs")).status, 401);
    users.set("unverified", user(ownerEmail, false));
    users.set("locked", user(ownerEmail, true, { locked: true }));
    users.set("banned", user(ownerEmail, true, { banned: true }));
    for (const id of ["other", "unverified", "locked", "banned"]) {
      for (const path of ["/jobs"]) {
        const response = await send(id, path, {
          "x-translation-user-id": "owner", "x-owner-testing": "true",
        });
        assert.equal(response.status, 429);
        assert.equal(response.headers.get("retry-after"), "60");
      }
    }
    assert.equal(forwarded.length, 3);
    clerkUnavailable = true;
    assert.equal((await send("owner", "/jobs")).status, 503);
    assert.equal(forwarded.length, 3);
    clerkUnavailable = false;
    process.env.AVT_OWNER_TEST_EMAIL = "";
    assert.equal((await send("owner", "/jobs")).status, 429);
    // Normal admissions retain their normal release behavior on worker rejection.
    quotaDay = "2030-01-01";
    assert.equal((await send("other", "/jobs")).status, 400);
    assert.deepEqual(quotaReleases, [{ kind: "job", day: quotaDay }]);
    assert.equal(forwarded.at(-1).user, "other");
    // Starter accounts still hit the trial cap; a server-verified purchaser
    // does not, even when every shared free admission has been consumed.
    quotaDay = null;
    upstreamStatus = 200;
    users.set("buyer", user("buyer@example.test"));
    purchasers.add("buyer");
    const beforePaid = quotaCalls.length;
    assert.equal((await send("buyer", "/upload-intents")).status, 200);
    assert.equal((await send("buyer", "/jobs")).status, 200);
    assert.equal(quotaCalls.length, beforePaid);
    assert.equal(forwarded.at(-1).user, "buyer");
  } finally {
    if (saved.session === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = saved.session;
    if (saved.backend === undefined) delete process.env.TRANSLATION_BACKEND_URL;
    else process.env.TRANSLATION_BACKEND_URL = saved.backend;
    await Promise.all([server, worker].map((listener) =>
      new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve())),
    ));
  }
});

test("only the configured verified primary email matches; locked/banned/secondary-only accounts do not", () => {
  assert.equal(matchesOwnerTestingAccount(user("OWNER@example.test"), ownerEmail), true);
  for (const candidate of [
    user("other@example.test"), user(ownerEmail, false),
    user(ownerEmail, true, { banned: true }), user(ownerEmail, true, { locked: true }),
    { primaryEmailAddress: null, emailAddresses: [{ emailAddress: ownerEmail }] },
  ]) assert.equal(matchesOwnerTestingAccount(candidate, ownerEmail), false);
  assert.equal(matchesOwnerTestingAccount(user(), ""), false);
});

test("internal reservations verify priority, authentication and credits before admitting paid work", async () => {
  process.env.SESSION_SECRET = "priority-test-gateway";
  users.set("buyer", user("buyer@example.test"));
  purchasers.add("buyer");
  remoteBalance = 5;
  const app = express();
  app.use(express.json());
  app.use("/billing", internalBillingRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const auth = createHmac("sha256", "priority-test-gateway")
    .update("any-video-translate-internal-gateway-v1").digest("hex");
  async function reserve(userId, jobId, authorized = true) {
    return fetch(`http://127.0.0.1:${server.address().port}/billing/reserve`, {
      method: "POST", headers: { "content-type": "application/json",
        "x-translation-proxy-auth": authorized ? auth : "forged",
        "x-translation-priority": "paid" },
      body: JSON.stringify({ userId, jobId, minutes: 1, unitVersion: 2, workerGeneration: "worker-test" }),
    });
  }
  try {
    assert.equal((await reserve("buyer", "unsigned", false)).status, 403);
    assert.equal(reservations.has("unsigned"), false);
    const paid = await reserve("buyer", "buyer-job");
    assert.equal(paid.status, 200);
    assert.equal((await paid.json()).priority, "paid");
    const free = await reserve("other", "starter-job");
    assert.equal(free.status, 200, await free.clone().text());
    assert.equal((await free.json()).priority, "free");
    remoteBalance = 0;
    assert.equal((await reserve("buyer", "insufficient")).status, 402);
    assert.equal(reservations.has("insufficient"), false);
    deleted.add("buyer");
    assert.notEqual((await reserve("buyer", "deleted-buyer")).status, 200);
    assert.equal(reservations.has("deleted-buyer"), false);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
test("identity failures fail closed, and removing configuration disables access", async () => {
  clerkUnavailable = true;
  await assert.rejects(hasOwnerTestingAccess("owner"), /identity service failure/);
  process.env.AVT_OWNER_TEST_EMAIL = "";
  assert.equal(await hasOwnerTestingAccess("owner"), false);
});
test("owner gets explicit unlimited access, not a fabricated purchased balance or a RevenueCat operation", async () => {
  assert.deepEqual(await getCreditBalance("owner"), {
    balance: 0, reserved: 0, available: 600000, unlimited: true,
    unit_version: 2, financialReady: true,
  });
  assert.equal(remoteReads, 0);
});
test("owner with zero credits reserves and completes without debit; retry remains idempotent", async () => {
  await reserveMinutes("owner", "job", 3, "worker-test");
  await reserveMinutes("owner", "job", 3, "worker-test");
  assert.equal(reservations.get("job").billing_exempt, true);
  assert.equal(await settleMinutes("owner", "job", false), "settlement_applied");
  assert.equal(await settleMinutes("owner", "job"), "settled");
  assert.equal(await settleMinutes("owner", "job"), "settled");
  assert.equal(remoteReads, 0);
  assert.deepEqual(adjustments, []);
});
test("cancellation before completion releases an exempt reservation without debit or refund", async () => {
  await reserveMinutes("owner", "job", 3, "worker-test");
  assert.equal(await releaseMinutes("owner", "job"), "cancelled");
  await assert.rejects(reserveMinutes("owner", "job", 3, "worker-test"), /cancelled|retry/i);
  assert.deepEqual(adjustments, []);
});
test("cancellation after applied settlement does not mint a refund for an exempt job", async () => {
  await reserveMinutes("owner", "job", 3, "worker-test");
  await settleMinutes("owner", "job", false);
  assert.equal(await releaseMinutes("owner", "job"), "cancelled");
  assert.deepEqual(adjustments, []);
});
test("cancellation racing an exempt settlement cannot authorize publication", async () => {
  await reserveMinutes("owner", "job", 3, "worker-test");
  cancelDuringExemptUpdate = true;
  assert.equal(await settleMinutes("owner", "job", false), "cancelled");
  assert.deepEqual(adjustments, []);
});
test("admitted exemption survives removal of owner configuration", async () => {
  await reserveMinutes("owner", "job", 3, "worker-test");
  process.env.AVT_OWNER_TEST_EMAIL = "";
  assert.equal(await settleMinutes("owner", "job"), "settled");
  assert.deepEqual(adjustments, []);
});
test("existing paid owner reservations remain paid, not retroactively exempt", async () => {
  reservations.set("paid", { user_id: "owner", minutes: 3, promo_minutes: 0, promo_debited: false, status: "reserved", billing_exempt: false });
  assert.equal(await settleMinutes("owner", "paid", false), "settlement_applied");
  assert.deepEqual(adjustments.map((entry) => entry.amount), [-3]);
});
test("ordinary users with zero credits remain blocked", async () => {
  await assert.rejects(reserveMinutes("other", "job", 3, "worker-test"),
    (error) => error.statusCode === 402);
  assert.equal(reservations.size, 0);
  assert.equal((await getCreditBalance("other")).unlimited, undefined);
});
test("ordinary paid reservations still debit exactly the requested minutes", async () => {
  remoteBalance = 10;
  await reserveMinutes("other", "job", 3, "worker-test");
  assert.equal(reservations.get("job").billing_exempt, false);
  assert.equal(await settleMinutes("other", "job", false), "settlement_applied");
  assert.deepEqual(adjustments.map((entry) => entry.amount), [-3]);
});
test("owner bypass does not waive deletion, duration, worker-generation or job-ownership guards", async () => {
  deleted.add("owner");
  await assert.rejects(reserveMinutes("owner", "job", 3, "worker-test"),
    (error) => error.statusCode === 403);
  deleted.clear();
  await assert.rejects(reserveMinutes("owner", "job", 0, "worker-test"), /duration/);
  await assert.rejects(reserveMinutes("owner", "job", 3, "old-worker"),
    (error) => error.statusCode === 409);
  reservations.set("job", { user_id: "other", minutes: 3, status: "reserved", worker_generation: "worker-test" });
  await assert.rejects(reserveMinutes("owner", "job", 3, "worker-test"), /conflicting/);
});
test("the existing APK starter route unlocks the owner without consuming a device grant; deleted and guest access stay blocked", async () => {
  const app = express();
  app.use(express.json());
  app.use("/credits", creditsRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/credits`;
  try {
    const grant = await fetch(`${base}/starter`, {
      method: "POST", headers: { "Content-Type": "application/json",
        "x-billing-unit-version": "2", "x-test-user-id": "owner" },
      body: JSON.stringify({ deviceId: "synthetic-device-already-used" }),
    });
    assert.equal(grant.status, 200);
    assert.equal((await grant.json()).unlimited, true);
    assert.equal(remoteReads, 0);
    assert.deepEqual(adjustments, []);
    assert.equal((await fetch(base, { headers: { "x-billing-unit-version": "2" } })).status, 401);
    deleted.add("owner");
    assert.equal((await fetch(base, { headers: {
      "x-billing-unit-version": "2", "x-test-user-id": "owner",
    } })).status, 403);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});