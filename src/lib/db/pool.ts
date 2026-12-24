import "server-only";

import { Pool } from "pg";

const globalDatabase = globalThis as typeof globalThis & { repopilotPool?: Pool };
let pool: Pool | undefined;

export function getPool(): Pool {
  const existing = pool ?? globalDatabase.repopilotPool;
  if (existing) return existing;

  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new Error("DATABASE_URL is not configured.");

  pool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: 5_000, statement_timeout: 15_000 });
  // An idle socket may fail independently of a query. Never log raw pg errors.
  pool.on("error", () => console.warn("An idle RepoPilot database connection closed unexpectedly."));
  if (process.env.NODE_ENV === "development") globalDatabase.repopilotPool = pool;
  return pool;
}