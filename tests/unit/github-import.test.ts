import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { importRepository, importRepositoryWithFiles } from "../../src/lib/github/import-repository";
import { localShowcase } from "../../src/lib/supported-repository";

// Next.js enforces this marker in the application build; these tests run in Node.
vi.mock("server-only", () => ({}));

const fullName = "axios/axios";
const url = `https://github.com/${fullName}`;
const apiUrl = `https://api.github.com/repos/${fullName}`;
const commitSha = localShowcase.commitSha;
const treeSha = "b".repeat(40);
const repository = {
  id: 123,
  full_name: fullName,
  description: "Repository description",
  private: false,
  default_branch: "release/current",
};
const commit = { sha: commitSha, tree: { sha: treeSha } };
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockRejectedValue(new Error("Unexpected fetch"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("GITHUB_TOKEN", "");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("bounds GitHub response reads and sanitizes deadline failures", async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const started = Promise.withResolvers<void>();
  fetchMock.mockImplementationOnce(async (_url, init) => new Response(new ReadableStream({
    start(controller) {
      init?.signal?.addEventListener("abort", () => controller.error(new Error("private GitHub response")), { once: true });
    },
    pull() { started.resolve(); },
  }, { highWaterMark: 0 }), { headers: { "Content-Type": "application/json" } }));
  const result = expect(importRepository(url)).rejects.toMatchObject({ code: "api_error", message: "GitHub returned an unexpected response." });
  await started.promise;
  expect(timeout).toHaveBeenCalledWith(10_000);
  deadline.abort();
  await result;
});

test("reads public metadata and resolves the configured commit, not the default branch", async () => {
  fetchMock.mockResolvedValueOnce(Response.json(repository)).mockResolvedValueOnce(Response.json(commit));

  await expect(importRepository(url)).resolves.toEqual({
    id: 123,
    fullName,
    url,
    description: repository.description,
    defaultBranch: repository.default_branch,
    commitSha,
    treeSha,
  });
  expect(fetchMock.mock.calls.map(([request]) => String(request))).toEqual([
    apiUrl,
    `${apiUrl}/git/commits/${commitSha}`,
  ]);
  expect(fetchMock).toHaveBeenNthCalledWith(1, apiUrl, expect.objectContaining({
    method: "GET",
    redirect: "error",
  }));
});

test.each([
  `http://github.com/${fullName}`,
  "https://github.com/other/repo",
  "https://github.com/Reetaa99/3D-Beginner-Game-Roll-a-Ball",
  `https://github.com.evil.example/${fullName}`,
  `https://github.com@evil.example/${fullName}`,
  `${url}/`,
  `${url}?ref=main`,
  `${url}#readme`,
  ` ${url}`,
  null,
])("rejects disallowed input before contacting GitHub: %s", async (input) => {
  await expect(importRepository(input)).rejects.toMatchObject({ code: "invalid_url" });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("rejects a private repository before reading the commit", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ ...repository, private: true }));
  await expect(importRepository(url)).rejects.toMatchObject({ code: "not_public" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("rejects an incomplete commit response rather than inventing a commit SHA", async () => {
  fetchMock.mockResolvedValueOnce(Response.json(repository)).mockResolvedValueOnce(Response.json({}));
  await expect(importRepository(url)).rejects.toMatchObject({ code: "api_error" });
});

test("rejects a different commit before reading any tree", async () => {
  fetchMock.mockResolvedValueOnce(Response.json(repository))
    .mockResolvedValueOnce(Response.json({ ...commit, sha: "a".repeat(40) }));
  await expect(importRepositoryWithFiles(url)).rejects.toMatchObject({ code: "api_error" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test.each([401, 403, 404, 500])("sanitizes a non-rate-limit GitHub error (%i)", async (status) => {
  fetchMock.mockResolvedValueOnce(Response.json({ message: "Upstream error details" }, { status }));
  await expect(importRepository(url)).rejects.toMatchObject({
    code: "api_error",
    message: "GitHub could not complete the request.",
    details: { status },
  });
});

test("sanitizes a network failure", async () => {
  fetchMock.mockRejectedValueOnce(new TypeError("network failure"));
  await expect(importRepository(url)).rejects.toMatchObject({
    code: "api_error",
    message: "GitHub could not complete the request.",
  });
});

test("recognizes a primary rate limit and exposes the reset time", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ message: "Limit exceeded" }, {
    status: 403,
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" },
  }));
  await expect(importRepository(url)).rejects.toMatchObject({
    code: "rate_limited",
    details: { status: 403, rateLimitResetAt: 1800000000 },
  });
});

test.each([403, 429])("recognizes GitHub throttling (%i) without retrying", async (status) => {
  fetchMock.mockResolvedValueOnce(Response.json({ message: "Please wait" }, {
    status,
    headers: { "retry-after": "60" },
  }));
  await expect(importRepository(url)).rejects.toMatchObject({
    code: "rate_limited",
    details: { status, retryAfterSeconds: 60 },
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

const blobSha = "c".repeat(40);
const regularFile = { type: "blob", mode: "100644", path: "Assets/Game.cs", sha: blobSha, size: 42 };

function mockTreeResponse(response: Response) {
  fetchMock.mockResolvedValueOnce(Response.json(repository))
    .mockResolvedValueOnce(Response.json(commit))
    .mockResolvedValueOnce(response);
}

test("lists regular files from the pinned tree without requesting any blobs", async () => {
  mockTreeResponse(Response.json({
    sha: treeSha,
    truncated: false,
    tree: [
      regularFile,
      { type: "blob", mode: "100755", path: "run.sh", sha: blobSha },
      { type: "tree", mode: "040000", path: "Assets", sha: treeSha },
      { type: "commit", mode: "160000", path: "vendor", sha: commitSha },
      { type: "blob", mode: "120000", path: "link", sha: blobSha },
    ],
  }));

  await expect(importRepositoryWithFiles(url)).resolves.toMatchObject({
    commitSha,
    treeSha,
    files: [
      { path: "Assets/Game.cs", blobSha, sizeBytes: 42 },
      { path: "run.sh", blobSha, sizeBytes: null },
    ],
  });
  expect(fetchMock.mock.calls.map(([request]) => String(request))).toEqual([
    apiUrl,
    `${apiUrl}/git/commits/${commitSha}`,
    `${apiUrl}/git/trees/${treeSha}?recursive=1`,
  ]);
});

test("rejects a truncated tree rather than returning a partial file list", async () => {
  mockTreeResponse(Response.json({ sha: treeSha, truncated: true, tree: [regularFile] }));
  await expect(importRepositoryWithFiles(url)).rejects.toMatchObject({ code: "tree_truncated" });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("rejects a tree that does not match the pinned tree SHA", async () => {
  mockTreeResponse(Response.json({ sha: blobSha, truncated: false, tree: [] }));
  await expect(importRepositoryWithFiles(url)).rejects.toMatchObject({ code: "api_error" });
});

test("reports rate limits during tree retrieval without retrying", async () => {
  mockTreeResponse(Response.json({ message: "Secondary rate limit" }, { status: 403 }));
  await expect(importRepositoryWithFiles(url)).rejects.toMatchObject({
    code: "rate_limited",
    details: { status: 403 },
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});