import type { SearchChunk } from "./search-types";

export function sourceLines(chunk: SearchChunk) {
  const parts = chunk.content.split(/(\r\n|\n|\r)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  if (lines.length === chunk.end_line - chunk.start_line + 2 && lines.at(-1) === "") lines.pop();
  return lines.length === chunk.end_line - chunk.start_line + 1 ? { lines, parts } : null;
}

export function sliceSource(chunk: SearchChunk, startLine: number, endLine: number) {
  if (startLine < chunk.start_line || endLine > chunk.end_line || startLine > endLine) return null;
  return sourceLines(chunk)?.parts.slice(2 * (startLine - chunk.start_line), 2 * (endLine - chunk.start_line) + 1).join("") ?? null;
}

export function numberedSource(chunk: SearchChunk) {
  return {
    chunkId: chunk.id, path: chunk.path, startLine: chunk.start_line, endLine: chunk.end_line,
    code: sourceLines(chunk)?.lines.map((line, i) => `${chunk.start_line + i}: ${line}`).join("\n") ?? "",
  };
}