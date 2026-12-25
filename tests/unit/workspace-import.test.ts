import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { adminCookie, configureSession } from "../session-fixture";
import { POST } from "../../src/app/api/repositories/route";
import { storeCodeChunks } from "../../src/lib/db/code-chunks";
import { getPool } from "../../src/lib/db/pool";
import { saveRepository } from "../../src/lib/db/repositories";
import { allowedRepositoryUrl, createRepositoryBlobReader, importRepositoryWithFiles } from "../../src/lib/github/import-repository";

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/db/code-chunks", () => ({ storeCodeChunks: vi.fn() }));
vi.mock("../../src/lib/db/pool", () => ({ getPool: vi.fn() }));
vi.mock("../../src/lib/db/repositories", () => ({ saveRepository: vi.fn() }));
vi.mock("../../src/lib/github/import-repository", async (original) => ({
  ...await original<typeof import("../../src/lib/github/import-repository")>(),
  createRepositoryBlobReader: vi.fn(), importRepositoryWithFiles: vi.fn(),
}));

const fullName = "Reetaa99/3D-Beginner-Game-Roll-a-Ball";
const commitSha = "a".repeat(40);
const snapshot = { id: "1", fullName, commitSha, chunks: 1 };
const repo = { id: 123, fullName, commitSha, url: allowedRepositoryUrl, description: null, defaultBranch: "main", treeSha: "b".repeat(40) };
const readBlob = vi.fn();
const request = (url: string) => new Request("http://localhost/api/repositories", {
  method: "POST", headers: { "Content-Type": "application/json", cookie: adminCookie() }, body: JSON.stringify({ url }),
});

beforeEach(() => {
  configureSession();
  vi.resetAllMocks();
  vi.mocked(getPool).mockReturnValue({ query: vi.fn().mockResolvedValue({ rows: [snapshot] }) } as unknown as ReturnType<typeof getPool>);
  vi.mocked(importRepositoryWithFiles).mockResolvedValue({ ...repo, files: [
    { path: "Assets/Player.cs", blobSha: "c".repeat(40), sizeBytes: 20 },
    { path: "Assets/photo.png", blobSha: "d".repeat(40), sizeBytes: 20 },
  ] });
  vi.mocked(createRepositoryBlobReader).mockReturnValue(readBlob);
  readBlob.mockResolvedValue(Buffer.from("class Player {}\n"));
  vi.mocked(saveRepository).mockResolvedValue({ ...repo, id: snapshot.id, githubRepositoryId: "123" });
  vi.mocked(storeCodeChunks).mockResolvedValue({ inserted: 1, duplicates: 0, failures: [] });
});

afterEach(() => vi.unstubAllEnvs());

test("streams concrete progress, filters files, and reports the stored snapshot", async () => {
  const response = await POST(request(allowedRepositoryUrl));
  const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  expect(response.headers.get("content-type")).toContain("application/x-ndjson");
  expect(readBlob).toHaveBeenCalledTimes(1);
  expect(readBlob).toHaveBeenCalledWith("c".repeat(40), 256 * 1024);
  expect(storeCodeChunks).toHaveBeenCalledWith("1", [expect.objectContaining({ path: "Assets/Player.cs", startLine: 1, endLine: 1 })]);
  expect(events).toEqual([
    { type: "stage", stage: "discovering" }, { type: "stage", stage: "reading", completed: 0, total: 1 },
    { type: "stage", stage: "reading", completed: 1, total: 1 }, { type: "stage", stage: "embedding", total: 1 },
    { type: "complete", snapshot, inserted: 1, reused: 0, failed: 0 },
  ]);
});

test("does not store a failed blob fetch or report false completion", async () => {
  readBlob.mockRejectedValueOnce(new Error("internal detail"));
  const text = await (await POST(request(allowedRepositoryUrl))).text();
  expect(text).toContain('"type":"error"');
  expect(text).not.toContain('"type":"complete"');
  expect(text).not.toContain("internal detail");
  expect(saveRepository).not.toHaveBeenCalled();
});

test("rejects non-allowlisted URLs before contacting the database or GitHub", async () => {
  expect((await POST(request("https://github.com/fixture/other"))).status).toBe(400);
  expect(getPool).not.toHaveBeenCalled();
  expect(importRepositoryWithFiles).not.toHaveBeenCalled();
});