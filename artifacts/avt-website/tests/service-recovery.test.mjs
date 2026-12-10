import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

const ts = createRequire(import.meta.url)("typescript");
const source = await readFile(new URL("../src/lib/service-recovery.ts", import.meta.url), "utf8");
const recovery = {};
runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports: recovery, Error, TypeError, SyntaxError });

test("failed reads recover after network/server interruptions, then stop polling", () => {
  for (const error of [new TypeError("Failed to fetch"), new SyntaxError("Invalid JSON"),
    { status: 502 }, { status: 503 }, { status: 408 }, { status: 429 }]) {
    assert.equal(recovery.failedReadRecoveryInterval({ state: { status: "error", error } }), 5000);
  }
  assert.equal(recovery.failedReadRecoveryInterval({ state: { status: "success", error: null } }), false);
});

test("permission and session failures are not endlessly retried or treated as zero minutes", () => {
  for (const status of [400, 401, 403, 404]) {
    assert.equal(recovery.isRecoverableServiceError({ status }), false);
  }
  assert.match(recovery.serviceErrorDetail({ status: 401 }), /sign-in session/);
  assert.match(recovery.serviceErrorDetail({ status: 403 }), /Access was denied/);
  assert.equal(recovery.serviceErrorDetail(null), "");
});

test("server detail stays visible instead of another unexplained retry button", () => {
  const error = Object.assign(new Error("Account access could not be verified."), { status: 503 });
  assert.equal(recovery.serviceErrorDetail(error), "Account access could not be verified. (HTTP 503)");
});

test("only outage recovery can repeat the idempotent starter check, never paid translation", async () => {
  const page = await readFile(new URL("../src/pages/translate.tsx", import.meta.url), "utf8");
  const recoveryBlock = page.slice(page.indexOf("const starterRecoveryAttempts"), page.indexOf("const failedLoads"));
  assert.match(recoveryBlock, /starterRecoveryAttempts\.current >= 3/);
  assert.match(recoveryBlock, /!credits\.isSuccess \|\| !langs\.isSuccess \|\| !welcome\.isSuccess/);
  assert.match(recoveryBlock, /starter\.refetch\(\)/);
  assert.doesNotMatch(recoveryBlock, /upload|quote|translate|startJob|api\(/);
});
