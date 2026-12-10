import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema";
import { createDatabasePool } from "./pool";

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = createDatabasePool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle(pool, { schema });

export * from "./schema";
