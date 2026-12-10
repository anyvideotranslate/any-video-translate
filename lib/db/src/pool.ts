import pg from "pg";
import type { PoolConfig } from "pg";

export function createDatabasePool(config: PoolConfig): pg.Pool {
  const pool = new pg.Pool(config);
  // pg removes a failed idle client before emitting this event. Without a
  // listener, EventEmitter throws and terminates the entire API process.
  // Do not retry queries here: active-query errors must still reject normally.
  pool.on("error", (error: Error & { code?: string }) => {
    const code = typeof error.code === "string" && /^[A-Z0-9_]{1,24}$/.test(error.code)
      ? error.code : "UNKNOWN";
    try {
      // pg attaches error.client, which contains connection credentials.
      // Never serialize that client, the complete error, or arbitrary messages.
      console.error(JSON.stringify({
        event: "database_pool_idle_error",
        timestamp: new Date().toISOString(),
        code,
        message: code === "57P01"
          ? "PostgreSQL terminated an idle connection due to an administrator command."
          : "An idle PostgreSQL connection failed.",
        recovery: "Failed client removed; later requests may open replacement connections. No query replayed.",
      }));
    } catch {
      // A logging failure must not recreate the unhandled pool-error crash.
      try { process.stderr.write("database_pool_idle_error: diagnostic logging failed; failed idle client removed.\n"); }
      catch { /* stderr itself may be closed; database/query behavior is unchanged. */ }
    }
  });
  return pool;
}
