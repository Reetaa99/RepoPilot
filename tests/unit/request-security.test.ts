import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { adminCookie, configureSession } from "../session-fixture";
import { POST as chat } from "../../src/app/api/chat/route";
import { GET as list, POST as repositories } from "../../src/app/api/repositories/route";
import { answerRepository } from "../../src/lib/ai/answer-repository";
import { getPool } from "../../src/lib/db/pool";
import { allowedRepositoryUrl, GitHubImportError, importRepositoryWithFiles } from "../../src/lib/github/import-repository";

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/ai/answer-repository", () => ({ answerRepository: vi.fn() }));
vi.mock("../../src/lib/db/pool", () => ({ getPool: vi.fn() }));
vi.mock("../../src/lib/github/import-repository", async (original) => ({
  ...await original<typeof import("../../src/lib/github/import-repository")>(), importRepositoryWithFiles: vi.fn(),
}));

const secret = "postgres://user:private-fixture@internal.host/data";
const validChat = { repositoryId: "1", commitSha: "a".repeat(40), question: "何をする？" };
const type = { "Content-Type": "application/json" };
const request = (body: BodyInit, headers: Record<string, string> = type) =>
  new Request("http://localhost/api", { method: "POST", body, headers: { ...headers, cookie: adminCookie() }, duplex: "half" } as RequestInit);

beforeEach(() => {
  configureSession();
  vi.resetAllMocks();
  vi.mocked(answerRepository).mockRejectedValue(new Error(secret));
  vi.mocked(getPool).mockImplementation(() => { throw new Error(secret); });
});

afterEach(() => vi.unstubAllEnvs());

test("rejects unauthenticated API requests before reading the body or calling dependencies", async () => {
  const req = new Request("http://localhost/api", { method: "POST", body: "invalid" });
  for (const response of [await chat(req), await repositories(req), await list(new Request(req.url))]) {
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Sign in required." });
  }
  expect(req.bodyUsed).toBe(false);
  expect(answerRepository).not.toHaveBeenCalled();
  expect(getPool).not.toHaveBeenCalled();
});

test.each([[chat, 16 * 1024], [repositories, 1024]] as const)("rejects oversized declared and streamed bodies (%#)", async (post, limit) => {
  const oversized = request("{invalid", { ...type, "Content-Length": String(limit + 1) });
  expect((await post(oversized)).status).toBe(413);
  expect(oversized.bodyUsed).toBe(false);
  for (const headers of [type, { ...type, "Content-Length": "1" }]) {
    const cancel = vi.fn();
    const payload = new TextEncoder().encode("é".repeat(limit / 2 + 1));
    const stream = new ReadableStream({ start(controller) {
      controller.enqueue(payload.slice(0, limit));
      controller.enqueue(payload.slice(limit));
    }, cancel });
    expect((await post(request(stream, headers))).status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
  }
  expect(answerRepository).not.toHaveBeenCalled();
  expect(getPool).not.toHaveBeenCalled();
});

test.each([chat, repositories])("rejects unsupported or missing Content-Type before reading (%#)", async (post) => {
  for (const contentType of [undefined, "text/plain", "application/json-malicious", "application/json; charset=utf-16", "application/json, text/plain"]) {
    const req = request(new Uint8Array([123]), contentType ? { "Content-Type": contentType } : {});
    expect((await post(req)).status).toBe(415);
    expect(req.bodyUsed).toBe(false);
  }
  expect(answerRepository).not.toHaveBeenCalled();
  expect(getPool).not.toHaveBeenCalled();
});

test("accepts UTF-8 JSON split across chunks without Content-Length", async () => {
  const payload = new TextEncoder().encode(JSON.stringify(validChat));
  const stream = new ReadableStream({ start(controller) {
    for (const byte of payload) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
  const req = request(stream, { "Content-Type": 'Application/JSON; charset="UTF-8"' });
  expect(req.headers.has("Content-Length")).toBe(false);
  vi.mocked(answerRepository).mockResolvedValueOnce({ status: "answered", answer: "Fixture answer.", citations: [], vectorStatus: "ok" });
  expect((await chat(req)).status).toBe(200);
  const { question, ...scope } = validChat;
  expect(answerRepository).toHaveBeenCalledWith(scope, question);
});

test("sanitizes malformed JSON, failed body streams, and route errors", async () => {
  const badStream = new ReadableStream({ start(controller) { controller.error(new Error(secret)); } });
  for (const body of [`{${secret}`, badStream]) {
    const response = await chat(request(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Expected a JSON request body." });
  }
  const failedChat = await chat(request(JSON.stringify(validChat)));
  expect(failedChat.status).toBe(503);
  expect(await failedChat.json()).toEqual({ error: "Could not retrieve repository context." });
  const failedList = await list(new Request("http://localhost/api", { headers: { cookie: adminCookie() } }));
  expect(failedList.status).toBe(503);
  const error = { error: "Snapshot storage is unavailable. Check that PostgreSQL is running and migrations have been applied." };
  expect(await failedList.json()).toEqual(error);
  for (let i = 0; i < 2; i++) {
    const failedImport = await repositories(request(JSON.stringify({ url: allowedRepositoryUrl })));
    expect(failedImport.status).toBe(503);
    expect(await failedImport.json()).toEqual(error);
  }
  expect(importRepositoryWithFiles).not.toHaveBeenCalled();
});

test("never streams a GitHub error's raw message or details", async () => {
  vi.mocked(getPool).mockReturnValue({ query: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as ReturnType<typeof getPool>);
  vi.mocked(importRepositoryWithFiles).mockRejectedValueOnce(new GitHubImportError("api_error", secret, { status: 418 }));
  const response = await repositories(request(JSON.stringify({ url: allowedRepositoryUrl })));
  expect(response.status).toBe(200);
  expect((await response.text()).trim().split("\n").map((line) => JSON.parse(line))).toEqual([
    { type: "stage", stage: "discovering" }, { type: "error", message: "GitHub could not complete the request." },
  ]);
});