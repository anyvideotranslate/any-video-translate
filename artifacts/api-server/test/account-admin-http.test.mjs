import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createServer } from "node:http";

const deletionStates = new Map();
const starterClaims = new Set(["starter-proof-user"]);
const starterGrantStatuses = new Map();
const unfinishedReservations = new Set();
const clerkUsers = new Map();
const updateFailures = new Set();
const policyUsers = [];
let listResponse = { data: [], totalCount: 0 };
let lastListParams;
let clerkGetUserCalls = 0;
let clerkUpdateUserCalls = 0;
const clerkUpdateHistory = [];
let revenueCatDeleteCalls = 0;
let clerkDeleteCalls = 0;
const deletedUserFlags = [];
let purgeCalls = 0;
let failNextMediaPurge = false;
let failNextRevenueCatDelete = false;
let poolConnectCalls = 0;
let nextClientId = 0;
const starterLockClientIds = [];
const accountLockKeys = [];
const starterAdjustments = [];
let billingVersion = 2;

const userFixture = (id, email, verified = true, options = {}) => ({
  id,
  primaryEmailAddressId: "primary-email",
  primaryEmailAddress: {
    emailAddress: email,
    verification: { status: verified ? "verified" : "unverified" },
  },
  emailAddresses: [{
    id: "primary-email",
    emailAddress: email,
    verification: { status: verified ? "verified" : "unverified" },
  }],
  firstName: options.firstName ?? "Synthetic",
  lastName: options.lastName ?? "User",
  createdAt: 1_700_000_000_000,
  lastSignInAt: options.lastSignInAt ?? null,
  banned: options.banned ?? false,
  locked: options.locked ?? false,
  deleteSelfEnabled: options.deleteSelfEnabled ?? true,
});

function accountStatus(userId) {
  return deletionStates.get(userId) ?? null;
}

async function fakeQuery(sql, values = []) {
  // Model the active seconds ledger, including billingConfiguration's SQL aliases.
  if (sql.includes("FROM translation_credit_settings")) return { rows: [{
    welcome_minutes: billingVersion === 2 ? 300 : 5,
    version: String(billingVersion), state: "active", cutover_at: null,
  }] };
  if (sql.includes("INSERT INTO admin_audit_log")) return { rows: [{ id: "synthetic-audit" }] };
  if (sql.includes("SELECT granted_minutes FROM translation_starter_grants")) {
    return { rows: starterGrantStatuses.has(values[0]) ? [{ granted_minutes: 300 }] : [] };
  }
  if (sql.includes("FROM account_deletion_state") && sql.includes("WHERE user_id = $1")) {
    const status = accountStatus(values[0]);
    return { rows: status ? [{ status }] : [] };
  }
  if (sql.includes("FROM translation_starter_grants") && sql.includes("status = 'granted'")) {
    return {
      rows: starterClaims.has(values[0]) || starterGrantStatuses.get(values[0]) === "granted"
        ? [{ "?column?": 1 }]
        : [],
    };
  }
  if (sql.includes("FROM translation_starter_grants") &&
      sql.includes("status IN ('pending', 'uncertain')")) {
    return {
      rows: [...starterGrantStatuses.entries()]
        .filter(([, status]) => status === "pending" || status === "uncertain")
        .map(([user_id]) => ({ user_id })),
    };
  }
  if (sql.includes("COALESCE(SUM(minutes-promo_minutes), 0)::text AS reserved")) {
    return { rows: [{ reserved: billingVersion === 2 ? "120" : "2" }] };
  }
  return { rows: [] };
}

const pool = {
  query: fakeQuery,
  async connect() {
    poolConnectCalls += 1;
    const clientId = ++nextClientId;
    return {
      async query(sql, values = []) {
        if (sql.includes("pg_advisory_lock") && !sql.includes("pg_advisory_xact_lock") &&
            String(values[0]).startsWith("translation-starter-operation:")) {
          starterLockClientIds.push(clientId);
        }
        if (sql.includes("pg_advisory_lock") && !sql.includes("pg_advisory_xact_lock") &&
            String(values[0]).startsWith("translation-minutes:")) {
          accountLockKeys.push(values[0]);
        }
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" ||
            sql.includes("pg_advisory_lock") || sql.includes("pg_advisory_unlock") ||
            sql.includes("pg_advisory_xact_lock")) {
          return { rows: [] };
        }
        if (sql.includes("SELECT status FROM account_deletion_state")) {
          const status = accountStatus(values[0]);
          return { rows: status ? [{ status }] : [] };
        }
        if (sql.includes("FROM translation_credit_reservations") && sql.includes("LIMIT 1")) {
          return { rows: unfinishedReservations.has(values[0]) ? [{ "?column?": 1 }] : [] };
        }
        if (sql.includes("SELECT user_id, device_id, status FROM translation_starter_grants")) {
          const status = starterGrantStatuses.get(values[0]);
          return {
            rows: status ? [{ user_id: values[0], device_id: values[1], status }] : [],
          };
        }
        if (/SELECT status,\s*granted_minutes FROM translation_starter_grants/.test(sql) ||
            sql.includes("SELECT status FROM translation_starter_grants")) {
          const status = starterGrantStatuses.get(values[0]);
          return { rows: status ? [{ status, granted_minutes: 300 }] : [] };
        }
        if (sql.includes("INSERT INTO translation_starter_grants")) {
          starterGrantStatuses.set(values[0], "pending");
          return { rows: [] };
        }
        if (sql.includes("UPDATE translation_starter_grants")) {
          const status = sql.includes("status = 'granted'") ? "granted" : "uncertain";
          starterGrantStatuses.set(values[0], status);
          return { rows: [] };
        }
        if (sql.includes("INSERT INTO account_deletion_state")) {
          deletionStates.set(values[0], "deleting");
          return { rows: [] };
        }
        if (sql.includes("UPDATE account_deletion_state")) {
          deletionStates.set(values[0], values[1]);
          return { rows: [] };
        }
        return fakeQuery(sql, values);
      },
      release() {},
    };
  },
};

const clerkClient = {
  users: {
    async getUser(userId) {
      clerkGetUserCalls += 1;
      const user = clerkUsers.get(userId);
      if (!user) {
        const error = new Error("Synthetic Clerk user was not found.");
        error.status = 404;
        throw error;
      }
      return user;
    },
    async getUserList(params) {
      lastListParams = params;
      if (policyUsers.length) {
        return {
          data: policyUsers.slice(params.offset, params.offset + params.limit),
          totalCount: policyUsers.length,
        };
      }
      return listResponse;
    },
    async updateUser(userId, params) {
      clerkUpdateUserCalls += 1;
      clerkUpdateHistory.push({ userId, params: { ...params } });
      if (updateFailures.has(userId)) throw new Error("Synthetic Clerk update failure.");
      const user = clerkUsers.get(userId);
      if (!user) {
        const error = new Error("Synthetic Clerk user was not found.");
        error.status = 404;
        throw error;
      }
      Object.assign(user, params);
      return user;
    },
    async deleteUser(userId) {
      clerkDeleteCalls += 1;
      deletedUserFlags.push(clerkUsers.get(userId)?.deleteSelfEnabled);
      clerkUsers.delete(userId);
      return { id: userId, deleted: true };
    },
  },
};

mock.module("@clerk/express", {
  namedExports: {
    clerkClient,
    getAuth(request) {
      const userId = request.header("x-test-user-id") || null;
      return { userId, sessionId: userId ? `synthetic-session-${userId}` : null };
    },
    clerkMiddleware() {
      return (_request, _response, next) => next();
    },
  },
});
mock.module("@workspace/db", { namedExports: { pool } });
mock.module(new URL("../src/lib/revenuecat-credits.ts", import.meta.url).href, {
  namedExports: {
    async hasRevenueCatPurchase() { return false; },
    revenueCatMinutesCurrencyCode: "minutes",
    async getRevenueCatMinutes() { return billingVersion === 2 ? 720 : 12; },
    async getRevenueCatPurchaseHistory() { return []; },
    async adjustRevenueCatMinutes(userId, amount, key) { starterAdjustments.push({ userId, amount, key }); },
    async deleteRevenueCatCustomer() {
      revenueCatDeleteCalls += 1;
      if (failNextRevenueCatDelete) {
        failNextRevenueCatDelete = false;
        throw new Error("Synthetic remote customer deletion failure.");
      }
    },
  },
});

process.env.AVT_ADMIN_EMAILS = "Admin@Example.Test";
process.env.SESSION_SECRET = "synthetic-test-secret";
process.env.TRANSLATION_BACKEND_URL = "http://mock-translation-backend.invalid";
process.env.LOG_LEVEL = "silent";

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (String(input).includes("mock-translation-backend.invalid")) {
    purgeCalls += 1;
    if (failNextMediaPurge) {
      failNextMediaPurge = false;
      return new Response(JSON.stringify({ detail: "Active work has not stopped." }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ purged: 0 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return realFetch(input, init);
};

clerkUsers.set("synthetic-admin", userFixture("synthetic-admin", "admin@anyvideotranslate.com"));
clerkUsers.set("synthetic-ordinary", userFixture("synthetic-ordinary", "ordinary@example.test"));
clerkUsers.set(
  "synthetic-clerk-update-fails",
  userFixture("synthetic-clerk-update-fails", "update-fails@example.test"),
);
clerkUsers.set(
  "synthetic-unverified-admin",
  userFixture("synthetic-unverified-admin", "admin@anyvideotranslate.com", false),
);
clerkUsers.set("synthetic-secondary-admin", {
  ...userFixture("synthetic-secondary-admin", "other@example.test", true),
  primaryEmailAddressId: "primary-email",
  emailAddresses: [
    {
      id: "primary-email",
      emailAddress: "other@example.test",
      verification: { status: "verified" },
    },
    {
      id: "secondary-email",
      emailAddress: "admin@anyvideotranslate.com",
      verification: { status: "verified" },
    },
  ],
});
clerkUsers.set(
  "synthetic-detail-user",
  userFixture("synthetic-detail-user", "detail@example.test", true, {
    firstName: "Detail",
    lastName: "Account",
    lastSignInAt: 1_710_000_000_000,
  }),
);
clerkUsers.set("starter-proof-user", userFixture("starter-proof-user", "starter@example.test"));
clerkUsers.set("synthetic-hold-user", userFixture("synthetic-hold-user", "hold@example.test"));
clerkUsers.set("synthetic-name-user", userFixture("synthetic-name-user", "name@example.test", true, {
  firstName: "Before",
  lastName: "Name",
}));
clerkUsers.set("synthetic-deleting-name-user", userFixture(
  "synthetic-deleting-name-user",
  "deleting-name@example.test",
));
clerkUsers.set("synthetic-deleted-name-user", userFixture(
  "synthetic-deleted-name-user",
  "deleted-name@example.test",
));
clerkUsers.set("synthetic-retry-user", userFixture("synthetic-retry-user", "retry@example.test"));
clerkUsers.set(
  "synthetic-cleanup-blocked-user",
  userFixture("synthetic-cleanup-blocked-user", "cleanup-blocked@example.test"),
);

const { default: app } = await import("../src/app.ts");
// This fixture tests account/billing behavior after initialization. Keep the
// real startup gate intact; its cold/retry states have dedicated HTTP tests.
const { startupState } = await import("../src/lib/startup-state.ts");
startupState.databaseReady = true;
startupState.complete(startupState.revision);
const {
  grantStarterMinutes,
  reconcilePendingCreditOperations,
  reserveMinutes,
} = await import("../src/lib/translation-billing.ts");
const {
  enforceExistingClerkUsersCannotDeleteSelf,
} = await import("../src/lib/clerk-user-policy.ts");
const server = createServer(app);
let baseUrl;

before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

function headers(userId) {
  return { "x-billing-unit-version": "2", ...(userId ? { "x-test-user-id": userId } : {}) };
}

async function request(path, userId, options = {}) {
  return realFetch(`${baseUrl}${path}`, {
    ...options,
    headers: { ...headers(userId), ...options.headers },
  });
}

test("admin routes require authentication, the exact primary owner, and a verified primary email", async () => {
  assert.equal((await request("/api/admin/users")).status, 401);
  assert.equal((await request("/api/admin/users", "synthetic-ordinary")).status, 403);
  assert.equal((await request("/api/admin/users", "synthetic-unverified-admin")).status, 403);
  assert.equal((await request("/api/admin/users", "synthetic-secondary-admin")).status, 403);
  const allowed = await request("/api/admin/users", "synthetic-admin");
  assert.equal(allowed.status, 200);
  assert.equal(lastListParams.limit, 20);
});

test("existing Clerk users are swept in pages and self-deletion is disabled before app access", async () => {
  const ids = Array.from({ length: 51 }, (_, index) => `synthetic-policy-user-${index}`);
  policyUsers.push(...ids.map((id) => userFixture(id, `${id}@example.test`)));
  ids.forEach((id, index) => clerkUsers.set(id, policyUsers[index]));
  const startingUpdates = clerkUpdateUserCalls;
  await enforceExistingClerkUsersCannotDeleteSelf();
  assert.equal(clerkUpdateUserCalls - startingUpdates, 51);
  assert.equal(lastListParams.offset, 50);
  assert.equal(lastListParams.limit, 50);
  assert.ok(ids.every((id) => clerkUsers.get(id).deleteSelfEnabled === false));
  policyUsers.splice(0);
  ids.forEach((id) => clerkUsers.delete(id));
});

test("a failed Clerk self-deletion update fails closed before account data is served", async () => {
  updateFailures.add("synthetic-clerk-update-fails");
  const startingGetCalls = clerkGetUserCalls;
  const startingUpdateCalls = clerkUpdateUserCalls;
  const response = await request("/api/account", "synthetic-clerk-update-fails");
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "Account access could not be verified.",
  });
  assert.equal(clerkGetUserCalls - startingGetCalls, 1);
  assert.equal(clerkUpdateUserCalls - startingUpdateCalls, 1);
  updateFailures.delete("synthetic-clerk-update-fails");
});

test("admin user list caps Clerk pagination and serializes ISO/null timestamps", async () => {
  listResponse = {
    data: [
      clerkUsers.get("synthetic-detail-user"),
      userFixture("synthetic-null-dates", "null-dates@example.test"),
    ],
    totalCount: 72,
  };
  const response = await request(
    "/api/admin/users?query=synthetic&offset=20&limit=200",
    "synthetic-admin",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(lastListParams, {
    offset: 20,
    limit: 50,
    query: "synthetic",
    orderBy: "-created_at",
  });
  const payload = await response.json();
  assert.equal(payload.totalCount, 72);
  assert.equal(payload.hasMore, true);
  assert.equal(payload.users[0].createdAt, new Date(1_700_000_000_000).toISOString());
  assert.equal(payload.users[0].lastSignInAt, new Date(1_710_000_000_000).toISOString());
  assert.equal(payload.users[0].emailVerified, true);
  assert.equal(payload.users[1].lastSignInAt, null);
});

test("admin detail serializes credits and retained starter eligibility", async () => {
  const response = await request("/api/admin/users/synthetic-detail-user", "synthetic-admin");
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.credits, { balance: 720, paidBalance: 720, bonusMinutes: 0,
    bonusGrants: [], reserved: 120, available: 600, unit_version: 2, financialReady: true });
  assert.equal(payload.starterGranted, false);
  assert.equal(payload.createdAt, new Date(1_700_000_000_000).toISOString());
  assert.equal(payload.lastSignInAt, new Date(1_710_000_000_000).toISOString());
});

test("trial safety administration stays private and rejects invalid caps",async()=>{
  for(const path of ["/api/admin/trial-limits","/api/admin/trial-limits/data","/api/admin/trial-limits/settings"]) {
    const options=path.endsWith("/settings")?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({dailyMinutes:300})}:{};
    assert.equal((await request(path,undefined,options)).status,401);
    for(const id of ["synthetic-ordinary","synthetic-unverified-admin","synthetic-secondary-admin"])
      assert.equal((await request(path,id,options)).status,403);
  }
  const page=await request("/api/admin/trial-limits","synthetic-admin");
  assert.equal(page.status,200);
  assert.match(await page.text(),/Daily free-trial cap/);
  assert.match(page.headers.get("cache-control"),/no-store/);
  const invalid=await request("/api/admin/trial-limits/settings","synthetic-admin",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({dailyMinutes:0}),
  });
  assert.equal(invalid.status,400);
});

test("legacy admin balances normalize to seconds without enabling financial writes", async () => {
  billingVersion = 1;
  try {
    const response = await request("/api/admin/users/synthetic-detail-user", "synthetic-admin");
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).credits, {
      balance: 720, paidBalance: 720, bonusMinutes: 0, bonusGrants: [],
      reserved: 120, available: 600, unit_version: 2, financialReady: false,
    });
    await assert.rejects(reserveMinutes("synthetic-detail-user", "legacy-job", 1),
      error => error.statusCode === 503 && /awaiting/.test(error.message));
  } finally { billingVersion = 2; }
});

test("account deletion requires DELETE confirmation and returns 409 for unfinished holds", async () => {
  const invalid = await request("/api/account", "synthetic-hold-user", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "delete" }),
  });
  assert.equal(invalid.status, 400);
  unfinishedReservations.add("synthetic-hold-user");
  const held = await request("/api/account", "synthetic-hold-user", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "DELETE" }),
  });
  assert.equal(held.status, 409);
  assert.match((await held.json()).error, /finish or cancel/i);
  assert.equal(accountStatus("synthetic-hold-user"), null);
  unfinishedReservations.delete("synthetic-hold-user");
});

test("account display name PATCH authenticates, validates only names, and returns the matching profile", async () => {
  const unauthenticated = await request("/api/account", undefined, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ firstName: "Ada", lastName: "Lovelace" }),
  });
  assert.equal(unauthenticated.status, 401);

  const invalidBodies = [
    { firstName: "Ada", lastName: "Lovelace", userId: "another-user" },
    { firstName: "A".repeat(101), lastName: "Lovelace" },
    { firstName: "Ada", lastName: 7 },
    { firstName: "Ada" },
  ];
  for (const body of invalidBodies) {
    const invalid = await request("/api/account", "synthetic-name-user", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(invalid.status, 400);
  }

  const startingAccountLocks = accountLockKeys.length;
  const response = await request("/api/account", "synthetic-name-user", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ firstName: " Ada ", lastName: "   " }),
  });
  assert.equal(response.status, 200);
  const profile = await response.json();
  assert.deepEqual(profile, {
    userId: "synthetic-name-user",
    email: "name@example.test",
    name: "Ada",
    status: "active",
  });
  assert.deepEqual(clerkUpdateHistory.at(-1), {
    userId: "synthetic-name-user",
    params: { firstName: "Ada", lastName: null },
  });
  assert.deepEqual(accountLockKeys.slice(startingAccountLocks), [
    "translation-minutes:synthetic-name-user",
  ]);
  const getProfile = await request("/api/account", "synthetic-name-user");
  assert.deepEqual(await getProfile.json(), profile);
});

test("account display name PATCH rejects deleting and deleted accounts without calling Clerk updateUser", async () => {
  const startingUpdates = clerkUpdateHistory.length;
  for (const [userId, status] of [
    ["synthetic-deleting-name-user", "deleting"],
    ["synthetic-deleted-name-user", "deleted"],
  ]) {
    deletionStates.set(userId, status);
    const response = await request(`/api/account`, userId, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ firstName: "Changed", lastName: "Name" }),
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /being deleted|deleted/i);
  }
  assert.equal(clerkUpdateHistory.length, startingUpdates);
});

test("duplicate deletion retries a failed durable stage and keeps starter anti-abuse proof", async () => {
  const startingRevenueCatCalls = revenueCatDeleteCalls;
  const startingPurgeCalls = purgeCalls;
  const startingClerkDeleteCalls = clerkDeleteCalls;
  failNextRevenueCatDelete = true;
  const first = await request("/api/account", "starter-proof-user", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "DELETE" }),
  });
  assert.equal(first.status, 503);
  assert.equal(accountStatus("starter-proof-user"), "media_purged");
  assert.equal(starterClaims.has("starter-proof-user"), true);

  const retry = await request("/api/account", "starter-proof-user", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "DELETE" }),
  });
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { deleted: true });
  assert.equal(accountStatus("starter-proof-user"), "deleted");
  assert.equal(starterClaims.has("starter-proof-user"), true);
  assert.equal(purgeCalls - startingPurgeCalls, 1);
  assert.equal(revenueCatDeleteCalls - startingRevenueCatCalls, 2);
  assert.equal(clerkDeleteCalls - startingClerkDeleteCalls, 1);
  assert.equal(deletedUserFlags.at(-1), false);
});

test("account deletion does not advance past media cleanup while the worker handshake is active", async () => {
  failNextMediaPurge = true;
  const first = await request("/api/account", "synthetic-cleanup-blocked-user", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "DELETE" }),
  });
  assert.equal(first.status, 503);
  assert.equal(accountStatus("synthetic-cleanup-blocked-user"), "deleting");

  const retry = await request("/api/account", "synthetic-cleanup-blocked-user", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation: "DELETE" }),
  });
  assert.equal(retry.status, 200);
  assert.equal(accountStatus("synthetic-cleanup-blocked-user"), "deleted");
});

test("a deletion tombstone blocks old JWT endpoints and credit reservation admission", async () => {
  deletionStates.set("synthetic-tombstone-user", "deleted");
  const credits = await request("/api/credits", "synthetic-tombstone-user");
  const translation = await request("/api/translation/jobs", "synthetic-tombstone-user");
  assert.equal(credits.status, 403);
  assert.equal(translation.status, 403);

  await assert.rejects(
    reserveMinutes("synthetic-tombstone-user", "synthetic-job", 1),
    (error) => error.statusCode === 403 && /deleted/.test(error.message),
  );
});

test("starter grant nests its operation lock and transactions on one held pool client", async () => {
  const startingConnections = poolConnectCalls;
  const startingLockAcquisitions = starterLockClientIds.length;
  const result = await grantStarterMinutes("synthetic-grant-user", "synthetic-device");
  assert.deepEqual(result, { granted: true, balance: 720 });
  assert.deepEqual(starterAdjustments.at(-1), {
    userId: "synthetic-grant-user", amount: 300, key: "starter-minutes:synthetic-grant-user",
  });
  assert.equal(poolConnectCalls - startingConnections, 1);
  assert.equal(starterLockClientIds.length - startingLockAcquisitions, 1);
  assert.equal(
    starterLockClientIds.at(-1),
    nextClientId,
    "the nested starter operation lock must use the user-lock connection",
  );

  starterGrantStatuses.set("synthetic-reconcile-user", "uncertain");
  const reconciliationConnections = poolConnectCalls;
  const reconciliationLocks = starterLockClientIds.length;
  await reconcilePendingCreditOperations();
  assert.equal(poolConnectCalls - reconciliationConnections, 1);
  assert.equal(starterLockClientIds.length - reconciliationLocks, 1);
  assert.equal(
    starterLockClientIds.at(-1),
    nextClientId,
    "starter reconciliation must also nest on its user-lock connection",
  );
  assert.equal(starterGrantStatuses.get("synthetic-reconcile-user"), "granted");
});