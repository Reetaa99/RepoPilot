import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { applyMigrations } from "../../scripts/migrations.mjs";
import { embedTexts } from "../../src/lib/ai/embeddings";
import { saveRepository } from "../../src/lib/db/repositories";
import { hybridSearch } from "../../src/lib/retrieval/hybrid-search";
import { keywordSearch } from "../../src/lib/retrieval/keyword-search";
import type { SearchScope } from "../../src/lib/retrieval/search-types";
import { vectorSearch } from "../../src/lib/retrieval/vector-search";

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/ai/embeddings", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/lib/ai/embeddings")>(), embedTexts: vi.fn(),
}));

const schema = `stage_d_test_${randomUUID().replaceAll("-", "")}`;
const vector = (cosine: number) => [cosine, Math.sqrt(1 - cosine * cosine), ...Array<number>(1534).fill(0)];
const snapshot = { id: 123, fullName: "fixture/repo", url: "https://github.com/fixture/repo", description: null, defaultBranch: "main", commitSha: "a".repeat(40) };
const query = "movement";
const paths = ["player.ts", "camera.ts", "physics.ts"];
let admin: Pool | undefined;
let pool: Pool;
let scope: SearchScope;
let keywordScope: SearchScope;
let created = false;

async function insert(repositoryId: string, path: string, count: number, cosine: number) {
  await insertContent(repositoryId, path, `${"movement ".repeat(count)}fixture`, cosine);
}

async function insertContent(repositoryId: string, path: string, content: string, cosine = 0.5) {
  await pool.query(`INSERT INTO code_chunks
    (repository_id, path, start_line, end_line, content, content_hash, embedding)
    VALUES ($1, $2, 11, 16, $3, $4, $5::public.vector)`,
  [repositoryId, path, content, "a".repeat(64), JSON.stringify(vector(cosine))]);
}

beforeAll(async () => {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(connectionString).hostname)) {
    throw new Error("Integration tests require a disposable local TEST_DATABASE_URL.");
  }
  admin = new Pool({ connectionString, connectionTimeoutMillis: 5_000 });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    created = true;
    pool = new Pool({ connectionString, options: `-c search_path=${schema},public`, connectionTimeoutMillis: 5_000 });
    await applyMigrations(pool);
    const repo = await saveRepository(snapshot, pool);
    scope = { repositoryId: repo.id, commitSha: repo.commitSha };
    const otherCommit = await saveRepository({ ...snapshot, commitSha: "b".repeat(40) }, pool);
    const otherRepo = await saveRepository({ ...snapshot, id: 124 }, pool);
    await insert(otherCommit.id, "wrong-commit.ts", 40, 1);
    await insert(otherRepo.id, "wrong-repo.ts", 40, 1);

    await insert(repo.id, paths[0], 1, 0.99);
    await insert(repo.id, paths[1], 12, 0.5);
    await insert(repo.id, paths[2], 2, 0.51);
    for (let i = 0; i < 4; i++) {
      await insert(repo.id, `lexical-${i}.ts`, 10 - i, 0);
      await insert(repo.id, `semantic-${i}.ts`, 0, 0.9 - i / 100);
    }
    for (let i = 0; i < 15; i++) await insert(repo.id, `extra-${i}.ts`, 0, 0.3);

    const unity = await saveRepository({ ...snapshot, id: 125 }, pool);
    keywordScope = { repositoryId: unity.id, commitSha: unity.commitSha };
    await insertContent(unity.id, "Assets/Scripts/PlayerController.cs", `class PlayerController {
      void OnMove() { rb.AddForce(movement * speed); }
      void OnTriggerEnter(Collider other) {
        if (other.gameObject.CompareTag("PickUp")) { other.gameObject.SetActive(false); count++; }
      }
    }`);
    await insertContent(unity.id, "Assets/Scenes/MiniGame.unity", "m_Name: PickUp Parent");
    await insertContent(unity.id, "Assets/Scripts/Rotator.cs", "class PickUpController {} ");
    await insertContent(unity.id, "Assets/Scripts/EnemyMovement.cs", "navMeshAgent.SetDestination(player.position);");
    await insertContent(unity.id, "Docs/filler.txt", "How are they; how does the? How how how.");
    await insertContent(otherRepo.id, "wrong-identifier.cs", "class PlayerController { void OnMove() {} }");
  } catch {
    throw new Error("Hybrid search integration setup failed. Check the local database and migration permissions.");
  }
});

afterAll(async () => {
  try {
    await pool?.end();
    if (created) await admin?.query(`DROP SCHEMA ${schema} CASCADE`);
  } finally {
    await admin?.end();
  }
});

test("runs both rankings and measures Recall@5 on a labeled query", async () => {
  vi.mocked(embedTexts).mockResolvedValue([{ ok: true, embedding: vector(1) }]);
  const [v, keyword, hybrid] = await Promise.all([
    vectorSearch(scope, query, pool), keywordSearch(scope, query, pool), hybridSearch(scope, query, { pool }),
  ]);
  if (!v.ok) throw new Error("Fixture vector search failed.");
  expect(v.chunks).toHaveLength(20);
  expect(v.chunks[0].path).toBe(paths[0]);
  expect(keyword[0].path).toBe(paths[1]);
  expect(hybrid.chunks).toHaveLength(5);
  expect(new Set(hybrid.chunks.map((c) => c.id)).size).toBe(5);
  expect(hybrid.chunks[0]).toMatchObject({ start_line: 11, end_line: 16, commitSha: scope.commitSha });
  expect([...v.chunks, ...keyword, ...hybrid.chunks].some((c) => c.path.startsWith("wrong-"))).toBe(false);

  const relevant = new Set(paths);
  const recall = (hits: { path: string }[]) => new Set(hits.slice(0, 5).filter(({ path }) => relevant.has(path)).map(({ path }) => path)).size / relevant.size;
  const comparison = { vector: recall(v.chunks), keyword: recall(keyword), hybrid: recall(hybrid.chunks) };
  console.info("Fixture Recall@5", comparison);
  expect(comparison).toEqual({ vector: 1 / 3, keyword: 1 / 3, hybrid: 1 });
});

test("requires both scope fields and supports 8 hits and keyword fallback", async () => {
  vi.mocked(embedTexts).mockResolvedValue([{ ok: true, embedding: vector(1) }]);
  const wrong = { ...scope, commitSha: "b".repeat(40) };
  expect(await vectorSearch(wrong, query, pool)).toEqual({ ok: true, chunks: [] });
  expect(await keywordSearch(wrong, query, pool)).toEqual([]);
  expect((await hybridSearch(scope, query, { pool, limit: 8 })).chunks).toHaveLength(8);
  vi.mocked(embedTexts).mockResolvedValue([{ ok: false, reason: "rate_limited" }]);
  const fallback = await hybridSearch(scope, query, { pool });
  expect(fallback.vectorStatus).toBe("embedding_unavailable");
  expect(fallback.chunks.map(({ id }) => id)).toEqual((await keywordSearch(scope, query, pool)).slice(0, 5).map(({ id }) => id));
});

test("bounds hosted keyword results by repository URL, ID, and commit without embeddings", async () => {
  vi.mocked(embedTexts).mockClear();
  const options = { limit: 5, repositoryUrl: snapshot.url };
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '3s'");
    const hits = await keywordSearch(scope, query, client, options);
    expect(hits).toHaveLength(5);
    expect(hits.every((hit) => hit.commitSha === scope.commitSha && !hit.path.startsWith("wrong-"))).toBe(true);
    expect(await keywordSearch(scope, query, client, { ...options, repositoryUrl: "https://github.com/other/repo" })).toEqual([]);
    expect(await keywordSearch({ ...scope, commitSha: "b".repeat(40) }, query, client, options)).toEqual([]);
    expect(embedTexts).not.toHaveBeenCalled();
  } finally {
    try { await client.query("ROLLBACK"); } finally { client.release(); }
  }
});

test.each(["How does the player move?", "PlayerController", "How are pickups collected?"])(
  "retrieves the Unity implementation for %s",
  async (text) => {
    const hits = await keywordSearch(keywordScope, text, pool);
    const target = hits.slice(0, 3).find(({ path }) => path === "Assets/Scripts/PlayerController.cs");
    expect(target).toMatchObject({ start_line: 11, end_line: 16, commitSha: keywordScope.commitSha });
    expect(target?.content).toContain(text.startsWith("How are") ? 'CompareTag("PickUp")' : "void OnMove()");
    expect(hits.every(({ path }) => !path.startsWith("wrong-") && !path.includes("filler"))).toBe(true);
    if (text === "PlayerController") expect(hits[0]).toBe(target);
  },
);

test("matches split camelCase and dotted identifiers as well as exact identifiers", async () => {
  for (const text of ["CompareTag", "compare tag", "game object compare tag", "other.gameObject.CompareTag", "OnMove"]) {
    expect((await keywordSearch(keywordScope, text, pool))[0]?.path).toBe("Assets/Scripts/PlayerController.cs");
  }
  expect(await keywordSearch(keywordScope, "How does the?", pool)).toEqual([]);
});

test.each([
  ["PlayerController", "class PlayerController"],
  ["How does the player move?", "rb.AddForce"],
])("keeps the player implementation in Hybrid Top 5 for %s", async (text, snippet) => {
  vi.mocked(embedTexts).mockResolvedValue([{ ok: true, embedding: vector(1) }]);
  const { chunks, vectorStatus } = await hybridSearch(keywordScope, text, { pool });
  expect(vectorStatus).toBe("ok");
  const target = chunks.find(({ path }) => path === "Assets/Scripts/PlayerController.cs");
  expect(target).toMatchObject({ start_line: 11, end_line: 16, commitSha: keywordScope.commitSha });
  expect(target?.content).toContain(snippet);
});