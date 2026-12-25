import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { applyMigrations } from "../../scripts/migrations.mjs";
import { getCodeChunk, storeCodeChunks } from "../../src/lib/db/code-chunks";
import { getRepository, saveRepository } from "../../src/lib/db/repositories";
import { chunkSourceFile } from "../../src/lib/indexing/chunking";
import { EMBEDDING_MODEL } from "../../src/lib/ai/embeddings";

vi.mock("server-only", () => ({}));

const schema = `stage_c_test_${randomUUID().replaceAll("-", "")}`;
const vector = Array<number>(1536).fill(0.125);
const mockFetch = vi.fn<typeof fetch>();
const success = (...indices: number[]) => Response.json({
  model: EMBEDDING_MODEL, data: indices.map((index) => ({ index, embedding: vector })),
});
const snapshot = {
  id: 123, fullName: "fixture/repo", url: "https://github.com/fixture/repo",
  description: null, defaultBranch: "main", commitSha: "a".repeat(40),
};
let admin: Pool | undefined;
let pool: Pool;
let schemaCreated = false;
let appliedMigrations: string[];

beforeAll(async () => {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(connectionString).hostname)) {
    throw new Error("Integration tests require a disposable local TEST_DATABASE_URL.");
  }
  admin = new Pool({ connectionString, connectionTimeoutMillis: 5_000 });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    schemaCreated = true;
    pool = new Pool({ connectionString, options: `-c search_path=${schema},public`, connectionTimeoutMillis: 5_000 });
    appliedMigrations = await applyMigrations(pool);
  } catch {
    throw new Error("Integration database setup failed. Start PostgreSQL and check migration permissions.");
  }
});

afterAll(async () => {
  try {
    await pool?.end();
    if (schemaCreated) await admin?.query(`DROP SCHEMA ${schema} CASCADE`);
  } finally {
    await admin?.end();
  }
});

beforeEach(async () => {
  mockFetch.mockReset().mockRejectedValue(new Error("Unexpected HTTP request"));
  vi.stubGlobal("fetch", mockFetch);
  vi.stubEnv("OPENAI_API_KEY", "fixture-only");
  await pool.query("TRUNCATE code_chunks, repositories RESTART IDENTITY");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("migrates once and enforces the pgvector dimension", async () => {
  expect(appliedMigrations).toContain("001_repositories_and_code_chunks.sql");
  expect(await applyMigrations(pool)).toEqual([]);
  const repository = await saveRepository(snapshot, pool);
  await expect(pool.query(`INSERT INTO code_chunks
    (repository_id, path, start_line, end_line, content, content_hash, embedding)
    VALUES ($1, 'file.ts', 1, 1, 'text', $2, '[1,2,3]')`, [repository.id, "a".repeat(64)]))
    .rejects.toMatchObject({ code: "22000" });
});

test("round-trips repository and chunks; deduplicates replays while keeping separate citations", async () => {
  const repository = await saveRepository(snapshot, pool);
  expect(await getRepository(repository.id, pool)).toEqual(repository);
  expect((await saveRepository(snapshot, pool)).id).toBe(repository.id);
  expect((await saveRepository({ ...snapshot, commitSha: "b".repeat(40) }, pool)).id).not.toBe(repository.id);
  const [chunk] = chunkSourceFile("src/a.ts", "export const example = 1;\n");
  const other = { ...chunk, path: "src/b.ts" };
  mockFetch.mockResolvedValueOnce(success(0));

  expect(await storeCodeChunks(repository.id, [chunk, chunk, other], pool)).toEqual({ inserted: 2, duplicates: 1, failures: [] });
  expect(await getCodeChunk(repository.id, chunk, pool)).toMatchObject({ ...chunk, repositoryId: repository.id, embedding: vector });
  expect(await getCodeChunk(repository.id, other, pool)).toMatchObject({ ...other, embedding: vector });
  expect(await storeCodeChunks(repository.id, [chunk, other], pool)).toEqual({ inserted: 0, duplicates: 2, failures: [] });
  expect((await pool.query("SELECT count(*)::int AS count FROM code_chunks")).rows[0].count).toBe(2);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(mockFetch.mock.calls[0][1]?.body)).input).toEqual([chunk.content]);
});

test("persists successful items from a partial response and retries only missing hashes", async () => {
  const repository = await saveRepository(snapshot, pool);
  const [a] = chunkSourceFile("src/a.ts", "const a = 1;\n");
  const [b] = chunkSourceFile("src/b.ts", "const b = 2;\n");
  mockFetch.mockResolvedValueOnce(success(0)).mockResolvedValueOnce(success(0));
  expect(await storeCodeChunks(repository.id, [a, b], pool)).toMatchObject({ inserted: 1, failures: [{ path: b.path, reason: "invalid_response" }] });
  expect(await getCodeChunk(repository.id, b, pool)).toBeNull();
  expect(await storeCodeChunks(repository.id, [a, b], pool)).toEqual({ inserted: 1, duplicates: 1, failures: [] });
  expect(JSON.parse(String(mockFetch.mock.calls[1][1]?.body)).input).toEqual([b.content]);
});

test("rejects an invalid content hash without making an API call", async () => {
  const repository = await saveRepository(snapshot, pool);
  const [chunk] = chunkSourceFile("src/a.ts", "const a = 1;\n");
  expect(await storeCodeChunks(repository.id, [{ ...chunk, contentHash: "a".repeat(64) }], pool))
    .toMatchObject({ inserted: 0, failures: [{ reason: "invalid_input" }] });
  expect(mockFetch).not.toHaveBeenCalled();
});