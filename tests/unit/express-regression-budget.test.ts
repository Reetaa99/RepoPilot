import { expect, test } from "vitest";
import { createCaseBudget, expressRegressionLimits } from "../../scripts/evaluation/express-regression-budget.mjs";
import { guardedTransport, maxOutputTokens } from "../../scripts/evaluation/express-regression-transport.mjs";

const B = "trust-proxy-hops";
const C = "json-gzip-internals";
const tokens = { input: 100, output: 16, cached: 0 };

test("B and C cannot borrow response, embedding or dollar allocations", () => {
  const b = createCaseBudget(B);
  const c = createCaseBudget(C);
  expect(expressRegressionLimits[B].nanoUsd + expressRegressionLimits[C].nanoUsd).toBe(80_000_000);
  for (const [budget, limit] of [[b, 10], [c, 5]] as const) {
    expect(budget.admit("embeddings", 100)).toBe(true);
    expect(budget.settle({ ...tokens, output: 0 })).toBe(true);
    expect(budget.admit("embeddings", 100)).toBe(false);
    for (let used = 0; used < limit; used++) {
      expect(budget.allowToolTurn(100, 200, 16)).toBe(used < limit - 1);
      expect(budget.admit("responses", 100, 16)).toBe(true);
      expect(budget.settle(tokens)).toBe(true);
    }
    expect(budget.admit("responses", 100, 16)).toBe(false);
  }
  expect(createCaseBudget(C).admit("responses", 75_000, 16)).toBe(false);
  expect(() => createCaseBudget("production-ip")).toThrow("Unknown regression case");
});

test("monetary admission leaves enough for a final turn without assuming a cache hit", () => {
  const c = createCaseBudget(C);
  const finalReserve = 30_000_000 - 1_000_000;
  expect(c.allowToolTurn(2_000, 71_000, 512)).toBe(false);
  expect(c.admit("responses", 2_000, 512, finalReserve)).toBe(false);
  expect(c.admit("responses", 2_000, 512)).toBe(true);
  expect(c.settle({ input: 2_000, output: 40, cached: 1_000 })).toBe(true);
  expect(c.snapshot()).toMatchObject({ responses: 1, nanoUsd: 564_000 });
});

test("missing usage stops the case and charges the reserved upper bound instead of retrying", () => {
  const b = createCaseBudget(B);
  expect(b.admit("responses", 1_000, 100)).toBe(true);
  expect(b.admit("responses", 1_000, 100)).toBe(false);
  expect(b.settle(null)).toBe(false);
  expect(b.snapshot()).toMatchObject({ responses: 1, nanoUsd: 560_000, stopped: true });
  expect(b.admit("responses", 1_000, 100)).toBe(false);
});

test("the HTTP guard blocks an unfunded tool turn, unknown endpoints, and retries after unverified usage", async () => {
  let requests = 0;
  const guard = guardedTransport(C, async () => {
    requests++;
    return Response.json({ model: "gpt-4.1-mini", service_tier: "default" });
  }, () => true);
  const body = { model: "gpt-4.1-mini", store: false, max_output_tokens: maxOutputTokens, tool_choice: "auto",
    input: [{ role: "user", content: "x".repeat(27_000) }] };
  const request = (path: string) => guard.fetch(`https://api.openai.com/v1/${path}`, { method: "POST", body: JSON.stringify(body) });
  expect(guard.allowToolTurn(body)).toBe(false);
  await expect(request("responses")).rejects.toThrow();
  await expect(request("responses/input_tokens")).rejects.toThrow();
  expect(requests).toBe(0);
  body.tool_choice = "none";
  expect((await request("responses")).status).toBe(403);
  expect(guard.fatal).toBe(true);
  await expect(request("responses")).rejects.toThrow();
  expect(requests).toBe(1);
});