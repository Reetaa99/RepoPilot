import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST as chat } from "../../src/app/api/chat/route";
import { POST as search } from "../../src/app/api/demo/search/route";
import { GET as repositories, POST as importRepository } from "../../src/app/api/repositories/route";
import { POST as session } from "../../src/app/api/session/route";
import { DemoWorkspace } from "../../src/components/demo-workspace";
import { Answer } from "../../src/components/workspace";
import { answerRepository } from "../../src/lib/ai/answer-repository";
import { getPool } from "../../src/lib/db/pool";
import { importRepositoryWithFiles } from "../../src/lib/github/import-repository";
import { allowedRepositoryUrl } from "../../src/lib/supported-repository";
import { recordedExample } from "../../src/lib/demo-content";
import { adminCookie, configureSession } from "../session-fixture";

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/ai/answer-repository", () => ({ answerRepository: vi.fn() }));
vi.mock("../../src/lib/db/pool", () => ({ getPool: vi.fn() }));
vi.mock("../../src/lib/github/import-repository", async (original) => ({
  ...await original<typeof import("../../src/lib/github/import-repository")>(), importRepositoryWithFiles: vi.fn(),
}));

const sha = recordedExample.commitSha;
test("renders ordinary answer text as text, not HTML or Markdown", () => {
  const html = renderToStaticMarkup(<Answer snapshot={{ id: "1", fullName: "fixture/repo", commitSha: sha, chunks: 1 }}
    result={{ status: "answered", answer: "x < y, x => y, `code`, <em>text</em>", citations: [], vectorStatus: "ok" }} />);
  expect(html).toContain("x &lt; y, x =&gt; y, `code`, &lt;em&gt;text&lt;/em&gt;");
  expect(html).not.toMatch(/<(?:em|code)>/);
});
const fetch = vi.fn();
const release = vi.fn();
const query = vi.fn();
const connect = vi.fn();
const request = (body: unknown, suffix = "") => new Request(`http://localhost/api/demo/search${suffix}`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

beforeEach(() => {
  vi.resetAllMocks();
  configureSession();
  vi.stubEnv("REPOPILOT_DEPLOYMENT_MODE", "hosted-demo");
  vi.stubEnv("DEMO_REPOSITORY_ID", "41");
  vi.stubEnv("DEMO_COMMIT_SHA", sha);
  vi.stubEnv("OPENAI_API_KEY", "fixture-only");
  vi.stubEnv("GITHUB_TOKEN", "fixture-only");
  vi.stubGlobal("fetch", fetch.mockRejectedValue(new Error("Unexpected network call")));
  connect.mockResolvedValue({ query, release });
  vi.mocked(getPool).mockReturnValue({ connect } as never);
});

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(answerRepository).not.toHaveBeenCalled();
  expect(importRepositoryWithFiles).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("fails closed without valid hosted settings and leaves local routes protected", async () => {
  vi.stubEnv("DEMO_COMMIT_SHA", "short");
  expect((await search(request({ query: "PickUp" }))).status).toBe(503);
  vi.stubEnv("REPOPILOT_DEPLOYMENT_MODE", "hosted-typo");
  expect((await search(request({ query: "PickUp" }))).status).toBe(404);
  expect((await chat(request({}))).status).toBe(404);
  vi.stubEnv("REPOPILOT_DEPLOYMENT_MODE", undefined);
  vi.stubEnv("VERCEL", "1");
  expect((await chat(request({}))).status).toBe(404);
  vi.stubEnv("VERCEL", undefined);
  expect((await search(request({ query: "PickUp" }))).status).toBe(404);
  expect((await chat(request({}))).status).toBe(401);
  expect((await repositories(new Request("http://localhost/api/repositories"))).status).toBe(401);
  expect(getPool).not.toHaveBeenCalled();
});

test("disables administrative endpoints before parsing requests, even with an admin cookie", async () => {
  const req = new Request("http://localhost/api/repositories", { method: "POST", headers: { cookie: adminCookie() }, body: "malformed" });
  for (const route of [repositories, importRepository, chat, session]) {
    expect((await route(req)).status).toBe(404);
  }
  expect(req.bodyUsed).toBe(false);
  expect(getPool).not.toHaveBeenCalled();
});

test("rejects alternate scope, unknown fields and overlimit inputs before acquiring a connection", async () => {
  for (const input of [{ query: "PickUp", repositoryId: "2" }, { query: "PickUp", commitSha: sha },
    { query: " " }, { query: "a".repeat(161) }, { query: "a\0b" }]) {
    expect((await search(request(input))).status).toBe(400);
  }
  expect((await search(request({ query: "PickUp" }, "?repositoryId=2"))).status).toBe(400);
  expect((await search(request({ query: "a".repeat(2_048) }))).status).toBe(413);
  expect(getPool).not.toHaveBeenCalled();
});

test("uses only the fixed scope and returns exact, encoded citations within a bounded read-only transaction", async () => {
  const hit = { id: "1", path: "Assets/My Scripts/Player#1.cs", start_line: 50, end_line: 51, commitSha: sha, content: "first\r\nsecond\r\n" };
  query.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [
    hit, { ...hit, path: "../other.cs" }, { ...hit, commitSha: "a".repeat(40) },
    { ...hit, content: "oversized".repeat(1024) + "\nsecond\n" },
    { ...hit, path: "Assets/Second.cs" }, { ...hit, path: "Assets/BeyondLimit.cs" },
  ] }).mockResolvedValueOnce({});
  const response = await search(request({ query: " PickUp " }));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const { results } = await response.json();
  expect(results).toEqual([
    { path: hit.path, startLine: 50, endLine: 51, excerpt: "first\r\nsecond", href: `${allowedRepositoryUrl}/blob/${sha}/Assets/My%20Scripts/Player%231.cs#L50-L51` },
    { path: "Assets/Second.cs", startLine: 50, endLine: 51, excerpt: "first\r\nsecond", href: `${allowedRepositoryUrl}/blob/${sha}/Assets/Second.cs#L50-L51` },
  ]);
  expect(query.mock.calls).toEqual([
    ["BEGIN READ ONLY"], [expect.stringContaining("statement_timeout = '3s'")],
    [expect.stringMatching(/WHERE c\.repository_id = \$1 AND r\.commit_sha = \$2\s+AND r\.url = \$6[\s\S]+LIMIT \$7/),
      ["41", sha, "PickUp", "PickUp", false, allowedRepositoryUrl, 5]],
    ["ROLLBACK"],
  ]);
  expect(release).toHaveBeenCalledWith(false);
});

test("discards a failed transaction without returning database diagnostics", async () => {
  query.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("sensitive diagnostic"));
  const response = await search(request({ query: "PickUp" }));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Demo search is unavailable. Try again later." });
  expect(release).toHaveBeenCalledWith(true);
});

test("labels the fixed recording and does not expose live Chat, import, or login controls", () => {
  const html = renderToStaticMarkup(<DemoWorkspace commitSha={sha} />);
  expect(html).toContain("Recorded Chat example — not live AI");
  expect(html).toContain(`/blob/${sha}/Assets/Scripts/PlayerController.cs#L50-L58`);
  expect(html).toContain("Keyword search");
  expect(html).not.toMatch(/Import and index|<textarea|Sign in/);
  expect(renderToStaticMarkup(<DemoWorkspace commitSha={"a".repeat(40)} />)).not.toContain("Recorded Chat example");
  expect(renderToStaticMarkup(<DemoWorkspace commitSha={null} />)).not.toContain('id="demo-query"');
});