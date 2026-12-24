import pg from "pg";
import { applyMigrations } from "./migrations.mjs";

if (!process.env.DATABASE_URL?.trim()) {
  console.error("DATABASE_URL is not configured.");
  process.exitCode = 1;
} else {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5_000 });
  pool.on("error", () => {});
  try {
    const applied = await applyMigrations(pool);
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "No pending migrations.");
  } catch {
    console.error("Database migration failed. Check the database connection and migration permissions.");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}