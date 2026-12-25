import { expect, test, vi } from "vitest";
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