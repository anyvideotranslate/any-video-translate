import test, { mock } from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { responseDiagnostics } from "../src/middlewares/responseDiagnostics";
import { logger } from "../src/lib/logger";
import { startupInstanceId, startupStartedAt } from "../src/lib/startup-state";

test("identity headers precede all handlers and every 404 logs correlation without query secrets", () => {
  const logs: Record<string, unknown>[] = [];
  const warn = mock.method(logger, "warn", (data: Record<string, unknown>) => logs.push(data));
  try {
    const headers: Record<string, string> = {};
    let finish = () => {};
    let next = 0;
    const res = {
      locals: { objectHistory: "known" }, statusCode: 404,
      setHeader: (name: string, value: string) => { headers[name] = value; },
      on: (_name: string, callback: () => void) => { finish = callback; },
    };
    responseDiagnostics({
      header: () => "a".repeat(32), method: "GET",
      originalUrl: `/api/translation/jobs/${"b".repeat(32)}?token=DO_NOT_LOG`,
    } as unknown as Request, res as unknown as Response, () => { next++; });
    assert.equal(next, 1);
    assert.equal(headers["X-AVT-Server-Instance-ID"], startupInstanceId);
    assert.equal(headers["X-AVT-Server-Started-At"], startupStartedAt);
    assert.equal(headers["X-AVT-Request-ID"], "a".repeat(32));
    finish();
    assert.equal(logs[0].everExisted, true);
    assert.equal(logs[0].fileJobId, "b".repeat(32));
    assert.ok(!JSON.stringify(logs).includes("DO_NOT_LOG"));
    res.locals.objectHistory = "";
    finish();
    assert.equal(logs[1].everExisted, null, "unseen history must not be falsely called never-existent");
  } finally { warn.mock.restore(); }
});
