import { expect, test } from "vitest";
import { latency, measureUsage, reportedTokens, scoreCitations, scoreRetrieval, summarizeRetrieval } from "../../scripts/evaluation/metrics.mjs";

const sha = "a".repeat(40);
const path = "Assets/Prefabs/PickUp.prefab";
const evidence = [{ path, startLine: 19, endLine: 19 }, { path, startLine: 107, endLine: 107 }];
const hit = (start_line: number, end_line: number, commitSha = sha) => ({ path, start_line, end_line, commitSha });

test("ranks exact-span hits and counts unique evidence within the first five", () => {
  const result = scoreRetrieval([hit(19, 19, "wrong"), hit(1, 80), hit(11, 90), hit(100, 106), hit(108, 110), hit(71, 150)], evidence, sha);
  expect(result).toMatchObject({ recallAt5: 0.5, reciprocalRankAt5: 0.5, precisionAt5: 0.4, top1Relevant: false });
  expect(result.top.map((r) => r.matched)).toEqual([[], [1], [1], [], []]);
});

test("preserves answerable misses and excludes unanswerable queries from ranking averages", () => {
  const missing = scoreRetrieval([hit(21, 80)], evidence, sha);
  const unanswerable = scoreRetrieval([hit(1, 80)], [], sha);
  expect(unanswerable.top[0].relevant).toBeNull();
  expect(summarizeRetrieval([missing, unanswerable])).toEqual({ judged: 1, recallAt5: 0, mrrAt5: 0, precisionAt5: 0, top1Accuracy: 0 });
  expect(summarizeRetrieval([unanswerable]).recallAt5).toBeNull();
});

test("distinguishes wrong paths, commits, line ranges and excerpts from correct citations", () => {
  const cite = { ...evidence[0], commitSha: sha, excerpt: "stored" };
  const result = scoreCitations([cite, { ...cite, path: "other" }, { ...cite, commitSha: "wrong" },
    { ...cite, startLine: 21, endLine: 21 }, { ...cite, excerpt: "fabricated" }], evidence, sha, () => "stored");
  expect(result).toMatchObject({ precision: 0.2, evidenceCoverage: 0.5 });
  expect(result.details.map((r) => [r.pathMatch, r.commitMatch, r.exactExcerpt, r.matched])).toEqual([
    [true, true, true, [1]], [false, true, true, []], [true, false, true, []], [true, true, true, []], [true, true, false, []],
  ]);
  expect(scoreCitations([], evidence, sha, () => null)).toEqual({ details: [], precision: null, evidenceCoverage: 0 });
});

test("accounts for cached tokens and flags unknown usage, rates and tiers", () => {
  const e = reportedTokens("embeddings", { prompt_tokens: 1000 });
  const r = reportedTokens("responses", { input_tokens: 2000, output_tokens: 100, input_tokens_details: { cached_tokens: 1000 } });
  expect(reportedTokens("responses", { input_tokens: 5, output_tokens: 1, input_tokens_details: { cached_tokens: 6 } })).toBeNull();
  expect(measureUsage([
    { model: "gpt-4.1-mini-2025-04-14", tokens: r }, { model: "text-embedding-3-small", tokens: e },
    { model: "other", tokens: e }, { model: null, tokens: null }, { model: "gpt-4.1-mini", tokens: r, tier: "priority" },
  ])).toEqual({ calls: 5, callsWithoutCost: 3, input: 6000, cached: 2000, output: 200, total: 6200, knownCostUsd: 0.00068 });
});

test("reports nearest-rank latency percentiles and empty samples", () => {
  expect(latency([4, 2, 1, 3, 100])).toEqual({ n: 5, p50Ms: 3, p95Ms: 100 });
  expect(latency([])).toEqual({ n: 0, p50Ms: null, p95Ms: null });
});