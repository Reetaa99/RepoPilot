import "server-only";

import type { Pool } from "pg";
import { getPool } from "../db/pool";
import { getRepository } from "../db/repositories";
import { hybridSearch, type DeliveredSources } from "../retrieval/hybrid-search";
import type { SearchChunk, SearchScope } from "../retrieval/search-types";
import { sliceSource } from "../retrieval/source-lines";
import { scopedReadInput, scopedSearchInput } from "./schemas";

const MAX_SOURCE_BYTES = 48 * 1024;
type ToolFailure = { ok: false; error: "invalid_input" | "unknown_tool" | "snapshot_not_found" | "range_not_indexed" | "result_too_large" | "tool_unavailable" };
export type ToolResult = ToolFailure | { ok: true; commitSha: string; chunks: SearchChunk[]; vectorStatus?: string };

async function readIndexedRange(pool: Pool, scope: SearchScope, path: string, start: number, end: number) {
  const { rows } = await pool.query<SearchChunk>(`
    SELECT c.id, c.path, c.start_line, c.end_line, r.commit_sha AS "commitSha", c.content
    FROM code_chunks c JOIN repositories r ON r.id = c.repository_id
    WHERE r.id = $1 AND r.commit_sha = $2 AND c.path = $3
      AND c.end_line >= $4 AND c.start_line <= $5
    ORDER BY c.start_line, c.end_line DESC, c.id
    LIMIT 81
  `, [scope.repositoryId, scope.commitSha, path, start, end]);
  const slices: SearchChunk[] = [];
  let next = start;
  for (const chunk of rows) {
    if (chunk.start_line > next) break;
    if (chunk.end_line < next) continue;
    const last = Math.min(end, chunk.end_line);
    const content = sliceSource(chunk, next, last);
    if (content === null) break;
    slices.push({ ...chunk, start_line: next, end_line: last, content });
    next = last + 1;
    if (next > end) return slices;
  }
  return null; // Never fill gaps or present a partial range as complete.
}

export async function executeRepositoryTool(name: string, input: unknown, pool?: Pool, delivered?: DeliveredSources): Promise<ToolResult> {
  const search = name === "search_code";
  if (!search && name !== "read_file") return { ok: false, error: "unknown_tool" };
  const parsed = (search ? scopedSearchInput : scopedReadInput).safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_input" };
  const { repositoryId, commitSha } = parsed.data;
  const scope = { repositoryId, commitSha };
  if ("path" in parsed.data && (parsed.data.endLine < parsed.data.startLine || parsed.data.endLine - parsed.data.startLine >= 80)) {
    return { ok: false, error: "invalid_input" };
  }
  try {
    const db = pool ?? getPool();
    if ((await getRepository(repositoryId, db))?.commitSha !== commitSha) return { ok: false, error: "snapshot_not_found" };
    const result = "query" in parsed.data
      ? await hybridSearch(scope, parsed.data.query, { pool: db, limit: 5, delivered })
      : { chunks: await readIndexedRange(db, scope, parsed.data.path, parsed.data.startLine, parsed.data.endLine) };
    if (!result.chunks) return { ok: false, error: "range_not_indexed" };
    if (Buffer.byteLength(JSON.stringify(result.chunks)) > MAX_SOURCE_BYTES) return { ok: false, error: "result_too_large" };
    const chunks = result.chunks.map(({ id, path, start_line, end_line, commitSha, content }) => ({ id, path, start_line, end_line, commitSha, content }));
    return { ok: true, chunks, commitSha, ...("vectorStatus" in result ? { vectorStatus: result.vectorStatus } : {}) };
  } catch {
    return { ok: false, error: "tool_unavailable" };
  }
}