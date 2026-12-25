import pg from "pg";
import { readFile } from "node:fs/promises";
import { applyMigrations } from "./migrations.mjs";

const connectionString = process.env.MIGRATION_DATABASE_URL?.trim();
if (!connectionString) {
  console.error("MIGRATION_DATABASE_URL is not configured.");
  process.exitCode = 1;
} else {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000, options: "-c search_path=public" });
  pool.on("error", () => {});
  try {
    const { rows } = await pool.query("SELECT current_user = 'repopilot_migration' AS migration_role");
    if (!rows[0]?.migration_role) throw new Error("Incorrect migration role");
    const grants = await readFile(new URL("../docker/postgres/runtime-grants.sql", import.meta.url), "utf8");
    const applied = await applyMigrations(pool, grants);
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "No pending migrations.");
  } catch {
    console.error("Database migration failed. Check the database connection and migration permissions.");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}