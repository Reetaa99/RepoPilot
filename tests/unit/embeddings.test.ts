import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { embedTexts, EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "../../src/lib/ai/embeddings";

vi.mock("server-only", () => ({}));

const fetchMock = vi.fn<typeof fetch>();
const vector = Array<number>(EMBEDDING_DIMENSIONS).fill(0.125);
const success = (data: { index: number; embedding: number[] }[]) => Response.json({ model: EMBEDDING_MODEL, data });
const failure = (status: number, code: string, retryAfter?: string) => Response.json(
  { error: { message: "Internal upstream detail", code } },
  { status, headers: retryAfter === undefined ? {} : { "retry-after": retryAfter } },
);

beforeEach(() => {
  fetchMock.mockReset().mockRejectedValue(new Error("Unexpected HTTP request"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("OPENAI_API_KEY", "fixture-only");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("bounds stalled embedding bodies and retries without leaking upstream details", async () => {
  const attempts: AbortController[] = [];
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const deadline = new AbortController();
    attempts.push(deadline);
    return deadline.signal;
  });
  fetchMock.mockImplementation(async (_url, init) => {
    const deadline = attempts.at(-1)!;
    return new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener("abort", () => controller.error(new Error("private upstream details")), { once: true });
      },
      pull() { deadline.abort(); },
    }, { highWaterMark: 0 }), { headers: { "Content-Type": "application/json" } });
  });
  await expect(embedTexts(["text"])).resolves.toEqual([{ ok: false, reason: "timeout" }]);
  expect(timeout.mock.calls).toEqual([[15_000], [15_000], [15_000]]);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("batches inputs, restores response order and isolates missing or invalid vectors", async () => {
  fetchMock.mockResolvedValueOnce(success([{ index: 2, embedding: vector }, { index: 0, embedding: [1] }]));
  expect(await embedTexts(["first", "second", "third", " ", "é".repeat(4097)])).toEqual([
    { ok: false, reason: "invalid_response" }, { ok: false, reason: "invalid_response" },
    { ok: true, embedding: vector }, { ok: false, reason: "invalid_input" }, { ok: false, reason: "invalid_input" },
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
    model: EMBEDDING_MODEL, dimensions: 1536, encoding_format: "float", input: ["first", "second", "third"],
  });
});

test("reports a failed batch without losing a later successful batch", async () => {
  fetchMock.mockResolvedValueOnce(failure(400, "invalid_request_error"))
    .mockResolvedValueOnce(success([{ index: 0, embedding: vector }]));
  const results = await embedTexts(Array.from({ length: 33 }, (_, i) => `text ${i}`));
  expect(results.slice(0, 32)).toEqual(Array.from({ length: 32 }, () => ({ ok: false, reason: "api_error", status: 400 })));
  expect(results[32]).toEqual({ ok: true, embedding: vector });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("retries a rate-limited request when Retry-After is within the wait budget", async () => {
  fetchMock.mockResolvedValueOnce(failure(429, "rate_limit_exceeded", "0"))
    .mockResolvedValueOnce(success([{ index: 0, embedding: vector }]));
  expect(await embedTexts(["plain text"])).toEqual([{ ok: true, embedding: vector }]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test.each([["rate_limit_exceeded", "30"], ["insufficient_quota", "0"]])(
  "does not hammer the API on %s", async (code, delay) => {
    fetchMock.mockResolvedValueOnce(failure(429, code, delay));
    const results = await embedTexts(Array<string>(33).fill("text"));
    expect(results).toHaveLength(33);
    expect(results.every((r) => !r.ok && r.reason === "rate_limited" && r.retryAfterMs === Number(delay) * 1000)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  },
);

test("bounds timeout retries and does not expose upstream errors", async () => {
  fetchMock.mockImplementation(async () => failure(408, "request_timeout", "0"));
  expect(await embedTexts(["text"])).toEqual([{ ok: false, reason: "timeout", status: 408, retryAfterMs: 0 }]);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("rejects duplicate response indices rather than attaching the wrong vector", async () => {
  fetchMock.mockResolvedValueOnce(success([{ index: 0, embedding: vector }, { index: 0, embedding: vector }]));
  expect(await embedTexts(["first", "second"])).toEqual([
    { ok: false, reason: "invalid_response" }, { ok: false, reason: "invalid_response" },
  ]);
});

test("does not make a request without a configured key", async () => {
  vi.stubEnv("OPENAI_API_KEY", " ");
  expect(await embedTexts(["text"])).toEqual([{ ok: false, reason: "configuration" }]);
  expect(fetchMock).not.toHaveBeenCalled();
});