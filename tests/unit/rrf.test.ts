import { expect, test } from "vitest";
import { reciprocalRankFusion } from "../../src/lib/retrieval/rrf";

const hit = (id: string, score = 0) => ({ id, score });

test("deduplicates within and across lists without rewarding repeated positions", () => {
  const shared = hit("shared");
  const results = reciprocalRankFusion([[shared, shared, hit("vector")], [hit("keyword"), shared]]);
  expect(results.map(({ chunk }) => chunk.id)).toEqual(["shared", "keyword", "vector"]);
  expect(results[0].rrfScore).toBeCloseTo(1 / 61 + 1 / 62, 12);
  expect(results[1].rrfScore).toBeCloseTo(1 / 61, 12);
  expect(results[2].rrfScore).toBeCloseTo(1 / 63, 12);
});

test("retains single-search hits and handles empty searches", () => {
  const list = [hit("b"), hit("a")];
  expect(reciprocalRankFusion([[], list]).map(({ chunk }) => chunk)).toEqual(list);
  expect(reciprocalRankFusion([[], []])).toEqual([]);
});

test("uses ranks rather than raw scores and breaks ties deterministically", () => {
  const a = hit("a", 1_000_000), b = hit("b", -1_000_000), c = hit("c", -2_000_000);
  expect(reciprocalRankFusion([[b, c, a], [c, b]]).map(({ chunk }) => chunk.id)).toEqual(["b", "c", "a"]);
});