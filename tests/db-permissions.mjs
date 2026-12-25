import { randomInt } from "node:crypto";
import pg from "pg";

function connect(variable, role) {
  let url;
  try { url = new URL(process.env[variable]); } catch { /* report only the variable name */ }
  if (!url || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username !== role) {
    throw new Error(`Set ${variable} to the ${role} URL of a disposable local database.`);
  }
  return new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
}

async function check(operation, query, denied = false) {
  let result;
  try { result = await query(); } catch (error) {
    if (denied && error?.code === "42501") return;
    throw new Error(`${operation}: unexpected PostgreSQL failure.`);
  }
  if (denied || result.rowCount !== 1) throw new Error(`${operation}: unexpected success or row count.`);
  return result.rows[0];
}

const insert = `INSERT INTO public.repositories (github_repository_id, full_name, url, description, default_branch, commit_sha)
  VALUES ($1, $2, 'https://example.invalid/fixture', NULL, 'main', repeat('a', 40))`;
const upsert = `${insert} ON CONFLICT (github_repository_id, commit_sha) DO UPDATE SET
  full_name = EXCLUDED.full_name, url = EXCLUDED.url, description = EXCLUDED.description,
  default_branch = EXCLUDED.default_branch RETURNING id, full_name`;
const repo = randomInt(1, 2 ** 31);
let app, mcp;
try {
  app = connect("TEST_APP_DATABASE_URL", "repopilot_app");
  mcp = connect("TEST_MCP_DATABASE_URL", "repopilot_mcp");
  await app.connect().catch(() => { throw new Error("App test connection failed."); });
  await mcp.connect().catch(() => { throw new Error("MCP test connection failed."); });
  const { id } = await check("app repository insert", () => app.query(upsert, [repo, "fixture/original"]));
  const updated = await check("app repository upsert", () => app.query(upsert, [repo, "fixture/updated"]));
  if (updated.id !== id || updated.full_name !== "fixture/updated") throw new Error("Repository upsert did not update the fixture.");
  const insertChunk = `INSERT INTO public.code_chunks
    (repository_id, path, start_line, end_line, content, content_hash, embedding)
    VALUES ($1, $2, 1, 1, 'fixture', repeat('b', 64), $3::public.vector)`;
  const vector = JSON.stringify([1, ...Array(1535).fill(0)]);
  await check("app chunk insert", () => app.query(`${insertChunk}
    ON CONFLICT (repository_id, path, start_line, end_line) DO NOTHING RETURNING id`, [id, "fixture.cs", vector]));
  for (const [role, client] of [["app", app], ["MCP", mcp]]) {
    await check(`${role} repository read`, () => client.query("SELECT id FROM public.repositories WHERE id = $1", [id]));
    await check(`${role} chunk read`, () => client.query("SELECT id FROM public.code_chunks WHERE repository_id = $1", [id]));
    const denied = [
      "UPDATE public.repositories SET commit_sha = repeat('c', 40)",
      "UPDATE public.code_chunks SET content = 'changed'",
      "DELETE FROM public.repositories", "DELETE FROM public.code_chunks", "TRUNCATE public.code_chunks",
      "CREATE TABLE public.permission_probe (id int)", "CREATE TEMP TABLE permission_probe (id int)",
      "ALTER TABLE public.repositories ADD COLUMN permission_probe int", "SELECT * FROM public.schema_migrations",
    ];
    if (client === mcp) {
      denied.push("UPDATE public.repositories SET full_name = 'changed'");
      await check("MCP repository insert", () => mcp.query(insert, [repo + 2 ** 31, "fixture/denied"]), true);
      await check("MCP chunk insert", () => mcp.query(insertChunk, [id, "denied.cs", vector]), true);
    }
    for (const sql of denied) await check(`${role} ${sql}`, () => client.query(sql), true);
  }
  console.log("App and MCP permissions verified on the disposable database.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([app?.end(), mcp?.end()]);
}