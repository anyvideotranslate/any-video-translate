// Opt-in live bucket + isolated development database check. Never uses speech
// providers or real customer credits. Run from the repository root via tsx.
import assert from "node:assert/strict";
import { randomBytes, createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const freePort = async () => {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
};
const apiPort = await freePort();
const workerPort = await freePort();
const namespace = `avt_prepublish_${apiPort}_${workerPort}`;
process.env.PREPUBLISH_DB_SCHEMA = namespace;
process.env.PGOPTIONS = `-c search_path=${namespace}`;
const { pool } = await import("@workspace/db");
const { default: app } = await import("../src/app.ts");
const root = fileURLToPath(new URL("../../../", import.meta.url));
const python = path.join(root, ".pythonlibs/bin/python3.12");
const workerDir = path.join(root, "services/translation-worker");
const directory = await mkdtemp(path.join(tmpdir(), "avt-storage-check-"));
const owner = `guest_${randomBytes(32).toString("hex")}`;
const doneId = randomBytes(16).toString("hex");
const queuedId = randomBytes(16).toString("hex");
const apiAckId = randomBytes(16).toString("hex");
const env = { ...process.env, NODE_ENV: "production", HOST: "127.0.0.1",
  PORT: String(workerPort), API_SERVER_PORT: String(apiPort), JOBS_DIR: directory,
  FIXTURE_OWNER: owner, FIXTURE_DONE: doneId, FIXTURE_QUEUED: queuedId, FIXTURE_ACK: apiAckId };
const pythonCommand = async (source) => {
  const child = spawn(python, ["-c", source], { cwd: workerDir, env, stdio: "inherit" });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, "Python fixture/check failed");
};
let worker;
let api;
let created = false;
let workerLogs = "";
const before = (await pool.query(
  "SELECT * FROM public.translation_billing_worker WHERE worker_name='translation'",
)).rows;
const headers = {
  "x-translation-user-id": owner,
  "x-translation-proxy-auth": createHmac("sha256", process.env.SESSION_SECRET)
    .update("any-video-translate-internal-gateway-v1").digest("hex"),
};
const workerBase = `http://127.0.0.1:${workerPort}`;
const get = (url, options = {}) => fetch(`${workerBase}${url}`, {
  ...options, headers: { ...headers, ...options.headers }, signal: AbortSignal.timeout(5000),
});
const stopWorker = async () => {
  if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
  const exited = once(worker, "exit");
  worker.kill("SIGKILL"); // Prove recovery after an abrupt process death.
  await exited;
};
const startWorker = async () => {
  worker = spawn(python, ["main.py"], { cwd: workerDir, env, stdio: ["ignore", "pipe", "pipe"] });
  worker.stdout.on("data", data => { workerLogs += data; });
  worker.stderr.on("data", data => { workerLogs += data; });
  for (let attempt = 0; attempt < 60; attempt++) {
    assert.equal(worker.exitCode, null, "Worker exited before recovery");
    try {
      if ((await get("/jobs")).ok) return;
    } catch { /* Listener may not have bound yet. */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Worker never completed startup recovery:\n${workerLogs}`);
};
try {
  await pool.query(`CREATE SCHEMA "${namespace}"`);
  created = true;
  for (const table of ["translation_credit_reservations", "translation_starter_grants",
    "translation_billing_worker", "account_deletion_state", "translation_web_history"]) {
    await pool.query(`CREATE TABLE "${namespace}"."${table}" (LIKE public."${table}" INCLUDING ALL)`);
  }
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, namespace);
  for (const [jobId, status] of [[doneId, "settled"], [queuedId, "reserved"], [apiAckId, "settled"]]) {
    await pool.query(
      `INSERT INTO translation_credit_reservations
       (job_id,user_id,minutes,status,worker_generation) VALUES ($1,$2,1,$3,'old-fixture-worker')`,
      [jobId, owner, status],
    );
  }
  await pythonCommand(`
import os, time
from pathlib import Path
from job_storage import JobStorage
from video_jobs import Job
store = JobStorage()
for name, stage in [('FIXTURE_DONE', 'done'), ('FIXTURE_QUEUED', 'queued'), ('FIXTURE_ACK', 'settling')]:
    job_id = os.environ[name]
    directory = Path(os.environ['JOBS_DIR']) / job_id
    directory.mkdir(parents=True)
    original = directory / 'input.mp4'
    original.write_bytes(b'original-video-fixture')
    output = directory / 'output.mp4'
    output.write_bytes(b'0123456789translated-video-fixture')
    job = Job(job_id, directory, original, 'en', 'auto', None, 12, 1,
              owner_id=os.environ['FIXTURE_OWNER'], stage=stage,
              finished=time.time() if stage != 'queued' else None)
    store.save(job)
    store.upload(job, original)
    store.upload(job, output)
print('Live job snapshots and media uploaded to isolated namespace')
`);
  await rm(directory, { recursive: true, force: true });
  api = app.listen(apiPort, "127.0.0.1");
  await once(api, "listening");
  await startWorker();
  for (let restart = 0; restart < 2; restart++) {
    const status = await (await get(`/jobs/${doneId}`)).json();
    assert.equal(status.stage, "done");
    assert.equal((await (await get(`/jobs/${queuedId}`)).json()).stage, "failed");
    assert.equal((await (await get(`/jobs/${apiAckId}`)).json()).stage, "done");
    assert.ok(["cancelled", "released"].includes((await pool.query(
      "SELECT status FROM translation_credit_reservations WHERE job_id=$1", [queuedId],
    )).rows[0].status), "Restart must release the interrupted hold");
    const result = await get(`/jobs/${doneId}/result`, { headers: { Range: "bytes=0-9" } });
    assert.equal(result.status, 206);
    assert.equal(await result.text(), "0123456789");
    assert.equal(await (await get(`/jobs/${doneId}/original`)).text(), "original-video-fixture");
    assert.equal((await get(`/jobs/${doneId}/result`,
      { headers: { "x-translation-user-id": "unrelated-owner" } })).status, 404);
    assert.equal((await fetch(`${workerBase}/jobs`)).status, 403);
    if (restart === 0) {
      await stopWorker();
      await rm(directory, { recursive: true, force: true });
      await startWorker();
      assert.equal((await (await get(`/jobs/${doneId}`)).json()).expires_at, status.expires_at);
    }
  }
  for (const jobId of [doneId, queuedId, apiAckId]) {
    assert.equal((await get(`/jobs/${jobId}`, { method: "DELETE" })).status, 200);
  }
  console.log("Live bucket cold restart, billing recovery, byte ranges, ownership, expiry timestamps and deletion passed");
} finally {
  await stopWorker();
  if (api) await new Promise(resolve => api.close(resolve));
  await pythonCommand(`
from job_storage import JobStorage
store = JobStorage()
for obj in store.client.list(prefix=store.prefix):
    store.client.delete(obj.name, ignore_not_found=True)
assert not store.client.list(prefix=store.prefix)
print('Isolated live storage fixtures removed')
`);
  if (created) await pool.query(`DROP SCHEMA "${namespace}" CASCADE`);
  const after = (await pool.query(
    "SELECT * FROM public.translation_billing_worker WHERE worker_name='translation'",
  )).rows;
  assert.deepEqual(after, before, "Test must not replace the real worker generation");
  await pool.end();
  await rm(directory, { recursive: true, force: true });
}
