import { pool } from "@workspace/db";

/** One account-wide admission lock, shared across users, jobs and server replicas. */
export async function acquireSpitch(id: string, kind: string, seconds: number) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('spitch-tier-1',0))");
    const prior = await client.query("SELECT finished,active_until>now() AS active FROM spitch_requests WHERE id=$1", [id]);
    if (prior.rows.length) {
      await client.query("COMMIT");
      return { granted: !prior.rows[0].finished && prior.rows[0].active, waitSeconds: 1 };
    }
    const stats = await client.query(`SELECT
      (SELECT count(*) FROM spitch_requests WHERE NOT finished AND active_until>now()) AS active,
      (SELECT coalesce(sum(seconds),0) FROM spitch_requests WHERE kind=$1 AND started_at>now()-interval '60 seconds') AS used,
      (SELECT greatest(0,extract(epoch FROM until_at-now())) FROM spitch_cooldown WHERE id=1) AS cooldown`, [kind]);
    const row = stats.rows[0];
    if (Number(row.active) >= 3 || Number(row.used) + seconds > 180 || Number(row.cooldown) > 0) {
      await client.query("COMMIT");
      return { granted: false, waitSeconds: Math.max(0.5, Math.min(2, Number(row.cooldown) || 0.5)) };
    }
    await client.query("INSERT INTO spitch_requests(id,kind,seconds,active_until) VALUES($1,$2,$3,now()+interval '240 seconds')",
      [id, kind, seconds]);
    await client.query("DELETE FROM spitch_requests WHERE started_at<now()-interval '1 hour' AND (finished OR active_until<now())");
    await client.query("COMMIT");
    return { granted: true };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
export async function releaseSpitch(id: string) {
  await pool.query("UPDATE spitch_requests SET finished=true WHERE id=$1", [id]);
}
export async function deferSpitch(seconds: number) {
  await pool.query(`INSERT INTO spitch_cooldown(id,until_at) VALUES(1,now()+$1*interval '1 second')
    ON CONFLICT(id) DO UPDATE SET until_at=greatest(spitch_cooldown.until_at,EXCLUDED.until_at)`, [seconds]);
}
