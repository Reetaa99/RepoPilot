import type { Pool } from "pg";
import { expect, test, vi } from "vitest";
import { answerRepository } from "../../src/lib/ai/answer-repository";
import { hybridSearch } from "../../src/lib/retrieval/hybrid-search";
import { keywordSearch } from "../../src/lib/retrieval/keyword-search";
import type { SearchChunk } from "../../src/lib/retrieval/search-types";
import { vectorSearch } from "../../src/lib/retrieval/vector-search";

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/retrieval/keyword-search", () => ({ keywordSearch: vi.fn() }));
vi.mock("../../src/lib/retrieval/vector-search", () => ({ vectorSearch: vi.fn() }));

const scope = { repositoryId: "1", commitSha: "a".repeat(40) };
const hit = (id: string, path: string, start_line = 1, end_line = 80, content = ""): SearchChunk => ({
  id, path, start_line, end_line, content, commitSha: scope.commitSha,
});

const lines = (id: string, start = 1, end = 4, path = "src/main.ts") =>
  hit(id, path, start, end, Array.from({ length: end - start + 1 }, (_, i) => `run(${start + i});`).join("\n"));

test("backfills before Top5 without changing RRF scores or requerying either channel", async () => {
  const ranked = Array.from({ length: 12 }, (_, i) => lines(String(i), 1, 4, `src/${i}.ts`));
  vi.mocked(vectorSearch).mockClear().mockResolvedValue({ ok: true, chunks: ranked });
  vi.mocked(keywordSearch).mockClear().mockResolvedValue(ranked);
  const delivered = { scope, chunks: ranked.slice(0, 7) };
  const result = await hybridSearch(scope, "run", { delivered });
  expect(result.chunks.map((c) => c.id)).toEqual(["7", "8", "9", "10", "11"]);
  expect(result.chunks[0].rrfScore).toBe(2 / 68);
  expect(vectorSearch).toHaveBeenCalledTimes(1);
  expect(keywordSearch).toHaveBeenCalledTimes(1);
  expect((await hybridSearch(scope, "run")).chunks.map((c) => c.id)).toEqual(["0", "1", "2", "3", "4"]);
});

test("unions actual delivered slices, keeping a whole candidate even for one unseen line", async () => {
  const candidate = lines("1");
  vi.mocked(vectorSearch).mockResolvedValue({ ok: false, reason: "embedding_unavailable" });
  vi.mocked(keywordSearch).mockResolvedValue([candidate]);
  const search = (chunks: SearchChunk[]) => hybridSearch(scope, "run", { delivered: { scope, chunks } });
  expect((await search([lines("1", 1, 2), lines("2", 4, 4)])).chunks).toMatchObject([candidate]);
  expect((await search([lines("2", 3, 4), lines("1", 1, 2)])).chunks).toEqual([]);
  expect((await search([lines("3", 1, 3), lines("4", 2, 4)])).chunks).toEqual([]);
  expect((await search([lines("1", 1, 2), lines("1", 3, 4)])).chunks).toEqual([]);
});

test("does not share coverage across requests, repositories, commits or paths", async () => {
  const candidate = lines("1");
  vi.mocked(vectorSearch).mockResolvedValue({ ok: true, chunks: [] });
  vi.mocked(keywordSearch).mockResolvedValue([candidate]);
  const search = async (prior: typeof scope, chunks: SearchChunk[]) =>
    (await hybridSearch(scope, "run", { delivered: { scope: prior, chunks } })).chunks;
  expect(await search(scope, [candidate])).toEqual([]);
  expect(await search(scope, [])).toMatchObject([candidate]);
  expect(await search({ ...scope, repositoryId: "2" }, [candidate])).toMatchObject([candidate]);
  expect(await search({ ...scope, commitSha: "b".repeat(40) }, [candidate])).toMatchObject([candidate]);
  expect(await search(scope, [{ ...candidate, commitSha: "b".repeat(40) }])).toMatchObject([candidate]);
  expect(await search(scope, [{ ...candidate, path: "other.ts" }])).toMatchObject([candidate]);
  expect(await search(scope, [{ ...candidate, content: "truncated" }])).toMatchObject([candidate]);
});

test("agent citations map a backfilled source to the original ID and exact lines", async () => {
  const initial = Array.from({ length: 5 }, (_, i) => lines(String(i + 1), 1, 4, `src/${i}.ts`));
  const fresh = lines("6", 3, 6, initial[0].path);
  vi.mocked(vectorSearch).mockResolvedValue({ ok: false, reason: "embedding_unavailable" });
  vi.mocked(keywordSearch).mockResolvedValue([...initial, fresh]);
  const pool = { query: vi.fn().mockResolvedValue({ rows: [scope] }) } as unknown as Pool;
  const claim = { factIndex: 0, explanation: "The function runs with five.", serialized: null,
    evidence: [{ chunkId: "tool-1-1", startLine: 5, endLine: 5 }] };
  const http = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ object: "response", status: "completed", output: [
    { type: "function_call", call_id: "search", name: "search_code", arguments: JSON.stringify({ query: "run" }) },
  ] })).mockResolvedValueOnce(Response.json({ object: "response", status: "completed", output: [
    { type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify({
      status: "answered", requiredFacts: ["argument"], claims: [claim],
    }) }] },
  ] }));
  vi.stubGlobal("fetch", http);
  vi.stubEnv("OPENAI_API_KEY", "fixture-only");
  try {
    const result = await answerRepository(scope, "What is the argument?", pool);
    expect(result).toMatchObject({ status: "answered", citations: [{ sourceId: "tool-1-1", chunkId: fresh.id,
      path: fresh.path, commitSha: scope.commitSha, startLine: 5, endLine: 5, excerpt: "run(5);" }] });
    const followup = JSON.parse(String(http.mock.calls[1][1]?.body));
    expect(JSON.parse(followup.input.at(-1).output).sources).toMatchObject([
      { chunkId: "tool-1-1", path: fresh.path, startLine: 3, endLine: 6 },
    ]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test("caps scene chunks after fusion and backfills the pickup handler at rank 4", async () => {
  const scene = "Assets/Scenes/MiniGame.unity";
  const sceneChunks = Array.from({ length: 5 }, (_, i) => hit(String(10 + i), scene, 1 + i * 70, 80 + i * 70));
  const bestScene = sceneChunks[1];
  const rotator = hit("1", "Assets/Scripts/Rotator.cs");
  const readme = hit("2", "Assets/TutorialInfo/Scripts/Editor/ReadmeEditor.cs");
  const handler = hit("3", "Assets/Scripts/PlayerController.cs", 1, 71, 'if (other.gameObject.CompareTag("PickUp"))\n{\n    other.gameObject.SetActive(false);');
  const prefab = hit("4", "Assets/Prefabs/PickUp.prefab");
  vi.mocked(vectorSearch).mockResolvedValue({ ok: true, chunks: [rotator, ...sceneChunks] });
  vi.mocked(keywordSearch).mockResolvedValue([bestScene, readme, handler, prefab, ...sceneChunks.filter((c) => c !== bestScene)]);

  const { chunks } = await hybridSearch(scope, "How are pickups collected?");
  expect(chunks.map(({ id }) => id)).toEqual([bestScene.id, rotator.id, readme.id, handler.id, prefab.id]);
  expect(chunks[3]).toMatchObject(handler);
  expect(chunks[3].rrfScore).toBe(1 / 63);
});

test("caps each scene separately and leaves multiple chunks of a source file eligible", async () => {
  const a = hit("1", "Assets/Scenes/First.unity");
  const b = hit("2", "Assets/Scenes/Second.Unity");
  const source = hit("3", "Assets/Scripts/PlayerController.cs");
  const later = (chunk: SearchChunk, id: string) => ({ ...chunk, id, start_line: 71, end_line: 150 });
  const laterSource = later(source, "6");
  vi.mocked(vectorSearch).mockResolvedValue({ ok: false, reason: "embedding_unavailable" });
  vi.mocked(keywordSearch).mockResolvedValue([a, later(a, "4"), b, later(b, "5"), source, laterSource]);

  const result = await hybridSearch(scope, "PlayerController");
  expect(result.vectorStatus).toBe("embedding_unavailable");
  expect(result.chunks.map(({ id }) => id)).toEqual([a.id, b.id, source.id, laterSource.id]);
});

test("an object-specific scene query keeps at most two non-overlapping chunks per scene", async () => {
  const path = "Assets/Scenes/MiniGame.unity";
  const first = hit("1", path, 211, 290);
  const overlap = hit("2", path, 290, 369);
  const player = hit("3", path, 1261, 1340);
  const third = hit("4", path, 1401, 1480);
  const other = hit("5", "Assets/Scenes/SampleScene.unity");
  vi.mocked(vectorSearch).mockResolvedValue({ ok: true, chunks: [first, overlap, player, third, other] });
  vi.mocked(keywordSearch).mockResolvedValue([first, player]);
  const query = "What m_IsTrigger value is stored on the Player object's collider in MiniGame?";
  expect((await hybridSearch(scope, query)).chunks.map(({ id }) => id)).toEqual([first.id, player.id, other.id]);
});

test("keeps the named object's field in the result when RRF favors two other scene chunks", async () => {
  const path = "Assets/Scenes/MiniGame.unity";
  const enemy = hit("1", path, 211, 290, "  m_Name: EnemyBody\n  m_IsTrigger: 0");
  const other = hit("2", path, 2731, 2810, "  m_Name: Other\n  m_IsTrigger: 1");
  const player = hit("3", path, 1261, 1340, "  m_Name: Player\n  m_IsTrigger: 0");
  vi.mocked(vectorSearch).mockResolvedValue({ ok: true, chunks: [enemy, other] });
  vi.mocked(keywordSearch).mockResolvedValue([enemy, player, other]);
  const query = "What m_IsTrigger value is stored on the Player object's collider in MiniGame?";
  expect((await hybridSearch(scope, query)).chunks.map(({ id }) => id)).toEqual([player.id, enemy.id]);
});