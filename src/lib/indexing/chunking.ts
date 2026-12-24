import { createHash } from "node:crypto";
import { getIndexableText } from "./filters";

const CHUNK_LINES = 80;
const OVERLAP_LINES = 10;

export type SourceChunk = {
  path: string;
  startLine: number;
  endLine: number;
  content: string;
  contentHash: string;
};

/** Return exact source slices with inclusive, one-based line ranges. */
export function chunkSourceFile(path: string, content: string | Uint8Array): SourceChunk[] {
  const text = getIndexableText(path, content);
  if (text === null) return [];

  const lineStarts = [0];
  for (const lineBreak of text.matchAll(/\r\n|\n|\r/g)) {
    const nextStart = lineBreak.index + lineBreak[0].length;
    // A final line ending is part of the preceding line, not a new empty line.
    if (nextStart < text.length) lineStarts.push(nextStart);
  }

  const chunks: SourceChunk[] = [];
  for (let start = 0; start < lineStarts.length; start += CHUNK_LINES - OVERLAP_LINES) {
    const end = Math.min(start + CHUNK_LINES, lineStarts.length);
    const chunk = text.slice(lineStarts[start], lineStarts[end] ?? text.length);
    chunks.push({
      path,
      startLine: start + 1,
      endLine: end,
      content: chunk,
      contentHash: createHash("sha256").update(chunk, "utf8").digest("hex"),
    });
    if (end === lineStarts.length) break;
  }

  return chunks;
}