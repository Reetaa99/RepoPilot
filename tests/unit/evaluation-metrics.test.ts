import { expect, test } from "vitest";
import { judgeAnswerStatus, latency, measureUsage, reportedTokens, scoreCitations, scoreRetrieval, summarizeAnswerTrace, summarizeRetrieval, verifyIndexedExcerpt } from "../../scripts/evaluation/metrics.mjs";
import { sliceSource } from "../../src/lib/retrieval/source-lines";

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
  expect(summarizeRetrieval([missing, unanswerable])).toEqual({ judged: 1, recallAt5: 0, mrrAt5: 0, precisionAt5: 0, top1Accuracy: 0,
    multiEvidenceCases: 1, multiEvidenceFullCoverageAt5: 0 });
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
  expect(scoreCitations([], evidence, sha, () => null)).toMatchObject({ details: [], precision: null, evidenceCoverage: 0, fullCoverage: false });
});

test("tool aliases verify the exact delivered range and pinned indexed excerpt", () => {
  const indexed = [{ ...hit(18, 20), id: "42", content: "header\nm_TagString: PickUp\nfooter" }];
  const cite = { ...evidence[0], chunkId: "42", sourceId: "tool-1-1", commitSha: sha, excerpt: "m_TagString: PickUp" };
  const trace = { ...evidence[0], chunkId: cite.sourceId, indexedChunkId: cite.chunkId, commitSha: sha, content: cite.excerpt };
  const sources = new Map([[cite.sourceId, trace]]);
  expect(verifyIndexedExcerpt(cite, sources, indexed, sliceSource)).toBe(cite.excerpt);
  expect(verifyIndexedExcerpt({ ...cite, endLine: 20, excerpt: `${cite.excerpt}\nfooter` }, sources, indexed, sliceSource)).toBeNull();
  expect(verifyIndexedExcerpt({ ...cite, commitSha: "wrong" }, sources, indexed, sliceSource)).toBeNull();
  expect(verifyIndexedExcerpt({ ...cite, excerpt: "fabricated" }, sources, indexed, sliceSource)).toBeNull();
  expect(verifyIndexedExcerpt({ ...cite, sourceId: "tool-2-1" }, sources, indexed, sliceSource)).toBeNull();
  expect(verifyIndexedExcerpt(cite, sources, [{ ...indexed[0], id: "43" }], sliceSource)).toBeNull();
  expect(verifyIndexedExcerpt(cite, new Map([[cite.sourceId, { ...trace, content: "fabricated" }]]), indexed, sliceSource)).toBeNull();
});

test.each([
  ["insufficient_context", "model_abstention", "correct_abstention", true],
  ["insufficient_context", "citation_failure", "citation_failure", false],
  ["insufficient_context", "evidence_coverage_failure", "incomplete_answer", false],
  ["unavailable", "budget_truncation", "budget_truncation", false],
  ["insufficient_context", "model_refusal", "unverified", false],
  ["insufficient_context", "retrieval_failure", "unverified", false],
  ["unavailable", "not_run", "unverified", false],
  ["answered", "none", "incorrect_answer", false],
])("grades a negative result of %s (%s) as %s", (status, stage, outcome, statusMatches) => {
  expect(judgeAnswerStatus("insufficient_context", status, [], [{ stage }])).toEqual({ outcome, statusMatches });
});

test("shorter cross-file citations retain every required line and reduce redundancy", () => {
  const target = [evidence[0], { path: "Owner.cs", startLine: 30, endLine: 31 }];
  const narrow = target.map((span) => ({ ...span, commitSha: sha, excerpt: "fixture" }));
  const broad = narrow.map((span) => ({ ...span, startLine: span.startLine - 2, endLine: span.endLine + 2 }));
  expect(scoreCitations(broad, target, sha, () => "fixture")).toMatchObject({ fullCoverage: true, meanExtraLines: 4 });
  expect(scoreCitations(narrow, target, sha, () => "fixture")).toMatchObject({ fullCoverage: true, meanExtraLines: 0 });
  expect(scoreCitations(narrow.slice(0, 1), target, sha, () => "fixture").fullCoverage).toBe(false);
});

test("distinguishes a recovered evidence gap from unsuccessful tools and model abstention", () => {
  const initial = { stage: "initial", sources: [{ ...evidence[0], commitSha: sha }] };
  const tool = { stage: "tool", sources: [{ ...evidence[1], commitSha: sha }] };
  expect(summarizeAnswerTrace([initial, tool], evidence, sha)).toEqual({ initialFullCoverage: false, afterToolsFullCoverage: true,
    failures: [{ stage: "retrieval_failure", reason: "initial_evidence_gap" }] });
  expect(summarizeAnswerTrace([initial, { stage: "tool", sources: [] }, { stage: "model_abstention", reason: "insufficient_context" }], evidence, sha))
    .toMatchObject({ afterToolsFullCoverage: false, failures: expect.arrayContaining([
      { stage: "tool_failure", reason: "evidence_gap_after_tools" }, { stage: "model_abstention", reason: "insufficient_context" },
    ]) });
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