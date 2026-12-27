import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { adminCookie, configureSession } from "../session-fixture";
import { POST } from "../../src/app/api/repositories/route";
import { storeCodeChunks } from "../../src/lib/db/code-chunks";
import { getPool } from "../../src/lib/db/pool";
import { saveRepository } from "../../src/lib/db/repositories";
import { allowedRepositoryUrl, createRepositoryBlobReader, importRepositoryWithFiles } from "../../src/lib/github/import-repository";
import { localShowcase } from "../../src/lib/supported-repository";

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/db/code-chunks", () => ({ storeCodeChunks: vi.fn() }));
vi.mock("../../src/lib/db/pool", () => ({ getPool: vi.fn() }));
vi.mock("../../src/lib/db/repositories", () => ({ saveRepository: vi.fn() }));
vi.mock("../../src/lib/http/rate-limit", () => ({ limitRequest: () => null }));
vi.mock("../../src/lib/supported-repository", async (original) => {
  const config = await original<typeof import("../../src/lib/supported-repository")>();
  const localShowcase = { ...config.localShowcase, files: 2, chunks: 2, bytes: 24 };
  return { ...config, localShowcase, findLocalShowcase: (url: unknown) => url === localShowcase.url ? localShowcase : config.findLocalShowcase(url) };
});
vi.mock("../../src/lib/github/import-repository", async (original) => ({
  ...await original<typeof import("../../src/lib/github/import-repository")>(),
  createRepositoryBlobReader: vi.fn(), importRepositoryWithFiles: vi.fn(),
}));

const fullName = "axios/axios";
const commitSha = localShowcase.commitSha;
const snapshot = { id: "1", fullName, commitSha, chunks: localShowcase.chunks };
const repo = { id: 123, fullName, commitSha, url: allowedRepositoryUrl, description: null, defaultBranch: "main", treeSha: "b".repeat(40) };
const readBlob = vi.fn();
const query = vi.fn();
const source = "const a = 1;";
const request = (url: string) => new Request("http://localhost/api/repositories", {
  method: "POST", headers: { "Content-Type": "application/json", cookie: adminCookie() }, body: JSON.stringify({ url }),
});

beforeEach(() => {
  configureSession();
  vi.resetAllMocks();
  query.mockResolvedValueOnce({ rows: [] }).mockResolvedValue({ rows: [snapshot] });
  vi.mocked(getPool).mockReturnValue({ query } as unknown as ReturnType<typeof getPool>);
  vi.mocked(importRepositoryWithFiles).mockResolvedValue({ ...repo, files: [
    { path: "lib/Axios.js", blobSha: "c".repeat(40), sizeBytes: 12 },
    { path: "index.js", blobSha: "d".repeat(40), sizeBytes: 12 },
    { path: "lib/photo.png", blobSha: "e".repeat(40), sizeBytes: 20 },
    { path: "tests/axios.js", blobSha: "f".repeat(40), sizeBytes: 20 },
    { path: "library/example.js", blobSha: "a".repeat(40), sizeBytes: 20 },
  ] });
  vi.mocked(createRepositoryBlobReader).mockReturnValue(readBlob);
  readBlob.mockResolvedValue(Buffer.from(source));
  vi.mocked(saveRepository).mockResolvedValue({ ...repo, id: snapshot.id, githubRepositoryId: "123" });
  vi.mocked(storeCodeChunks).mockResolvedValue({ inserted: 2, duplicates: 0, failures: [] });
});

afterEach(() => vi.unstubAllEnvs());

test("streams concrete progress, filters files, and reports the stored snapshot", async () => {
  const response = await POST(request(allowedRepositoryUrl));
  const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  expect(response.headers.get("content-type")).toContain("application/x-ndjson");
  expect(query.mock.calls[0][1]).toEqual([allowedRepositoryUrl, commitSha, null]);
  expect(readBlob).toHaveBeenCalledTimes(2);
  expect(readBlob).toHaveBeenCalledWith("c".repeat(40), 256 * 1024);
  expect(readBlob).toHaveBeenCalledWith("d".repeat(40), 256 * 1024);
  expect(storeCodeChunks).toHaveBeenCalledWith("1", [
    expect.objectContaining({ path: "lib/Axios.js", startLine: 1, endLine: 1 }),
    expect.objectContaining({ path: "index.js", startLine: 1, endLine: 1 }),
  ]);
  expect(events).toEqual([
    { type: "stage", stage: "discovering" }, { type: "stage", stage: "reading", completed: 0, total: 2 },
    { type: "stage", stage: "reading", completed: 2, total: 2 }, { type: "stage", stage: "embedding", total: 2 },
    { type: "complete", snapshot, inserted: 2, reused: 0, failed: 0 },
  ]);
});

test("reuses the completed snapshot on repeat POST without discovering or re-embedding", async () => {
  await (await POST(request(allowedRepositoryUrl))).text();
  const text = await (await POST(request(allowedRepositoryUrl))).text();
  expect(JSON.parse(text)).toEqual({ type: "complete", snapshot, inserted: 0, reused: 2, failed: 0 });
  expect(importRepositoryWithFiles).toHaveBeenCalledTimes(1);
  expect(readBlob).toHaveBeenCalledTimes(2);
  expect(saveRepository).toHaveBeenCalledTimes(1);
  expect(storeCodeChunks).toHaveBeenCalledTimes(1);
});

test("looks up the pinned Express snapshot independently of Axios", async () => {
  const { expressShowcase } = await import("../../src/lib/supported-repository");
  const saved = { id: "2", fullName: "expressjs/express", commitSha: expressShowcase.commitSha, chunks: 42 };
  query.mockReset().mockResolvedValue({ rows: [saved] });
  const response = await POST(request(expressShowcase.url));
  expect(query.mock.calls[0][1]).toEqual([expressShowcase.url, expressShowcase.commitSha, null]);
  expect(JSON.parse(await response.text())).toEqual({ type: "complete", snapshot: saved, inserted: 0, reused: 42, failed: 0 });
  expect(importRepositoryWithFiles).not.toHaveBeenCalled();
  expect(storeCodeChunks).not.toHaveBeenCalled();
});

test.each([0, 1, 3])("does not replay an unexpected existing snapshot with %i chunks", async (chunks) => {
  query.mockReset().mockResolvedValue({ rows: [{ ...snapshot, chunks }] });
  expect(await (await POST(request(allowedRepositoryUrl))).text()).toContain(`${chunks} of 2 expected chunks`);
  expect(importRepositoryWithFiles).not.toHaveBeenCalled();
  expect(readBlob).not.toHaveBeenCalled();
  expect(saveRepository).not.toHaveBeenCalled();
  expect(storeCodeChunks).not.toHaveBeenCalled();
});

test("stops before blob reads when the file count differs", async () => {
  vi.mocked(importRepositoryWithFiles).mockResolvedValueOnce({ ...repo, files: [] });
  expect(await (await POST(request(allowedRepositoryUrl))).text()).toContain("No embeddings were requested");
  expect(readBlob).not.toHaveBeenCalled();
  expect(saveRepository).not.toHaveBeenCalled();
  expect(storeCodeChunks).not.toHaveBeenCalled();
});

test("stops before saving or embedding when chunk bytes differ", async () => {
  readBlob.mockResolvedValueOnce(Buffer.from("const longer = 1;"));
  expect(await (await POST(request(allowedRepositoryUrl))).text()).toContain("No embeddings were requested");
  expect(saveRepository).not.toHaveBeenCalled();
  expect(storeCodeChunks).not.toHaveBeenCalled();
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