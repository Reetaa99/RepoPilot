import { readdir, readFile } from "node:fs/promises";

const directory = new URL("../docker/postgres/migrations/", import.meta.url);

/** @param {import("pg").Pool} pool @param {string} [grants] */
export async function applyMigrations(pool, grants) {
  const files = (await readdir(directory)).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(488730616)");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const applied = [];
    for (const filename of files) {
      const seen = await client.query("SELECT 1 FROM schema_migrations WHERE filename = $1", [filename]);
      if (seen.rowCount) continue;
      await client.query(await readFile(new URL(filename, directory), "utf8"));
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [filename]);
      applied.push(filename);
    }
    if (grants) await client.query(grants);
    await client.query("COMMIT");
    return applied;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}