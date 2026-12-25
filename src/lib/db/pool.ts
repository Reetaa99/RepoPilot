import "server-only";

import { Pool } from "pg";
import { deploymentMode } from "../deployment";
import { positiveIntegerEnv } from "../http/rate-limit";

const globalDatabase = globalThis as typeof globalThis & { repopilotPool?: Pool };
let pool: Pool | undefined;

export function getPool(): Pool {
  const existing = pool ?? globalDatabase.repopilotPool;
  if (existing) return existing;

  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new Error("DATABASE_URL is not configured.");

  const mode = deploymentMode();
  if (mode === "invalid") throw new Error("Deployment mode is not configured.");
  if (mode === "hosted-demo" && !hostedConnection(connectionString)) {
    throw new Error("Hosted database requires the restricted app role and verified TLS.");
  }
  pool = new Pool({ connectionString, connectionTimeoutMillis: 5_000,
    ...(mode === "hosted-demo"
      ? { max: positiveIntegerEnv("DATABASE_POOL_MAX", 2, 10), idleTimeoutMillis: 5_000, query_timeout: 5_000, enableChannelBinding: true }
      : { max: 10, statement_timeout: 15_000 }),
  });
  // An idle socket may fail independently of a query. Never log raw pg errors.
  pool.on("error", () => console.warn("An idle RepoPilot database connection closed unexpectedly."));
  if (mode === "local" && process.env.NODE_ENV === "development") globalDatabase.repopilotPool = pool;
  return pool;
}

function hostedConnection(connectionString: string) {
  try {
    const url = new URL(connectionString);
    return (url.protocol === "postgresql:" || url.protocol === "postgres:") && !!url.hostname &&
      url.username === "repopilot_app" && url.searchParams.getAll("sslmode").join(",") === "verify-full" &&
      [...url.searchParams.keys()].every((name) => ["sslmode", "channel_binding"].includes(name));
  } catch {
    return false;
  }
}