import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { chunkSourceFile } from "../../src/lib/indexing/chunking";

const path = "Assets/Game.cs";

function source(lines: number) {
  return Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join("\n");
}

test("keeps short content intact and computes its SHA-256 hash", () => {
  const expected = [{
    path,
    startLine: 1,
    endLine: 1,
    content: "abc",
    contentHash: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  }];

  expect(chunkSourceFile(path, "abc")).toEqual(expected);
  expect(chunkSourceFile(path, new TextEncoder().encode("abc"))).toEqual(expected);
});

test.each(["", "\n", "\r\n"])("keeps exactly 80 lines in one chunk (final ending %j)", (ending) => {
  const content = source(80) + ending;
  expect(chunkSourceFile(path, content)).toEqual([
    expect.objectContaining({ startLine: 1, endLine: 80, content }),
  ]);
});

test("chunks 81 lines at 1–80 and 71–81, with exactly ten overlapping lines", () => {
  const content = source(81);
  const lines = content.split("\n");
  const chunks = chunkSourceFile(path, content);

  expect(chunks.map(({ startLine, endLine }) => [startLine, endLine])).toEqual([[1, 80], [71, 81]]);
  expect(chunks[0].content).toBe(lines.slice(0, 80).join("\n") + "\n");
  expect(chunks[1].content).toBe(lines.slice(70).join("\n"));
  expect(chunks[0].content.trimEnd().split("\n").slice(-10)).toEqual(chunks[1].content.split("\n").slice(0, 10));
  for (const chunk of chunks) {
    expect(chunk.contentHash).toBe(createHash("sha256").update(chunk.content).digest("hex"));
  }
});

test.each([
  [150, [[1, 80], [71, 150]]],
  [151, [[1, 80], [71, 150], [141, 151]]],
])("preserves overlap at each boundary without an overlap-only tail (%i lines)", (count, ranges) => {
  expect(chunkSourceFile(path, source(count)).map(({ startLine, endLine }) => [startLine, endLine])).toEqual(ranges);
});

test("counts leading and interior blank lines and preserves mixed line endings", () => {
  const content = "\r\nfirst\r\n\nsecond\r\r";
  expect(chunkSourceFile(path, content)).toEqual([
    expect.objectContaining({ startLine: 1, endLine: 5, content }),
  ]);
});

test("returns no chunks for skipped paths or skipped content", () => {
  expect(chunkSourceFile("config/.env.local", "setting=value")).toEqual([]);
  expect(chunkSourceFile(path, "\0binary")).toEqual([]);
  expect(chunkSourceFile(path, "\t\r\n ")).toEqual([]);
});