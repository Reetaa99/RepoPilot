import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST as chat } from "../../src/app/api/chat/route";
import { POST as repositories } from "../../src/app/api/repositories/route";
import { POST as session } from "../../src/app/api/session/route";
import { answerRepository } from "../../src/lib/ai/answer-repository";
import { getPool } from "../../src/lib/db/pool";
import { allowedRepositoryUrl, importRepositoryWithFiles } from "../../src/lib/github/import-repository";
import { adminCookie, adminPassword, configureSession } from "../session-fixture";

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/ai/answer-repository", () => ({ answerRepository: vi.fn() }));
vi.mock("../../src/lib/db/pool", () => ({ getPool: vi.fn() }));
vi.mock("../../src/lib/github/import-repository", async (original) => ({
  ...await original<typeof import("../../src/lib/github/import-repository")>(), importRepositoryWithFiles: vi.fn(),
}));

const origin = "http://localhost";
const api = (payload: unknown, cookie = adminCookie()) => new Request(`${origin}/api`, {
  method: "POST", headers: { "Content-Type": "application/json", cookie }, body: JSON.stringify(payload),
});
const form = (action: string, password: string) => new Request(`${origin}/api/session`, {
  method: "POST", headers: { Origin: origin, Host: "localhost" }, body: new URLSearchParams({ action, password }),
});
const question = { repositoryId: "1", commitSha: "a".repeat(40), question: "What is indexed?" };
const repo = { url: allowedRepositoryUrl };

beforeEach(() => {
  vi.resetAllMocks();
  configureSession();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("limits login attempts and replaces the expired window without blocking logout", async () => {
  vi.stubEnv("LOGIN_RATE_LIMIT", "0"); // Invalid configuration uses the default.
  vi.stubEnv("LOGIN_RATE_WINDOW_SECONDS", "");
  for (let i = 0; i < 5; i++) expect((await session(form("login", "incorrect"))).status).toBe(303);
  const blocked = await session(form("login", adminPassword));
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("Retry-After")).toBe("900");
  expect(blocked.headers.has("Set-Cookie")).toBe(false);
  expect((await session(form("logout", ""))).status).toBe(303);
  vi.setSystemTime(Date.now() + 899_999);
  expect((await session(form("login", adminPassword))).headers.get("Retry-After")).toBe("1");
  vi.setSystemTime(Date.now() + 1);
  expect((await session(form("login", adminPassword))).headers.has("Set-Cookie")).toBe(true);
});

test("reserves chat quota synchronously across concurrent requests before calling the answer pipeline", async () => {
  vi.stubEnv("CHAT_RATE_LIMIT", "2");
  vi.stubEnv("CHAT_RATE_WINDOW_SECONDS", "4");
  const reachedLimit = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof answerRepository>>>();
  vi.mocked(answerRepository).mockImplementation(() => {
    if (vi.mocked(answerRepository).mock.calls.length === 2) reachedLimit.resolve();
    return pending.promise;
  });
  expect((await chat(api(question, ""))).status).toBe(401);
  expect((await chat(api({}))).status).toBe(400);
  const calls = Array.from({ length: 2 }, () => chat(api(question)));
  await reachedLimit.promise;
  const blocked = await chat(api(question));
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("Retry-After")).toBe("4");
  expect((await chat(api(question, ""))).status).toBe(401);
  expect(answerRepository).toHaveBeenCalledTimes(2);
  pending.resolve({ status: "answered", answer: "Fixture", citations: [], vectorStatus: "ok" });
  expect((await Promise.all(calls)).map((response) => response.status)).toEqual([200, 200]);
  vi.setSystemTime(Date.now() + 4000);
  expect((await chat(api(question))).status).toBe(200);
  expect(answerRepository).toHaveBeenCalledTimes(3);
});

test("limits imports before touching PostgreSQL or GitHub and ignores unauthorized attempts", async () => {
  vi.stubEnv("IMPORT_RATE_LIMIT", "3");
  vi.stubEnv("IMPORT_RATE_WINDOW_SECONDS", "3600");
  vi.mocked(getPool).mockReturnValue({ query: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as ReturnType<typeof getPool>);
  vi.mocked(importRepositoryWithFiles).mockRejectedValue(new Error("fixture"));
  expect((await repositories(api(repo, ""))).status).toBe(401);
  for (let i = 0; i < 3; i++) expect(await (await repositories(api(repo))).text()).toContain('"type":"error"');
  const blocked = await repositories(api(repo));
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("Retry-After")).toBe("3600");
  expect(getPool).toHaveBeenCalledTimes(3);
  expect(importRepositoryWithFiles).toHaveBeenCalledTimes(3);
});