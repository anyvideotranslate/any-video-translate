import { pool } from "@workspace/db";

type PoolClient = {
  query<Row = unknown>(sql: string, values?: any[]): Promise<{ rows: Row[] }>;
  release(): void;
};

export function accountAdvisoryKey(userId: string): string {
  return `translation-minutes:${userId}`;
}

export async function withAccountAdvisoryLock<T>(
  userId: string,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  const key = accountAdvisoryKey(userId);
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [key]);
    return await callback(client);
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [key]);
    } finally {
      client.release();
    }
  }
}

export async function getAccountLifecycleStatus(userId: string): Promise<string | null> {
  const result = await pool.query<{ status: string }>(
    "SELECT status FROM account_deletion_state WHERE user_id = $1",
    [userId],
  );
  return result.rows[0]?.status ?? null;
}

export async function isAccountActive(userId: string): Promise<boolean> {
  return (await getAccountLifecycleStatus(userId)) === null;
}