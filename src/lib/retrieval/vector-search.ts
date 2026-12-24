import "server-only";

import type { Pool } from "pg";
import { embedTexts, isEmbedding } from "../ai/embeddings";
import { getPool } from "../db/pool";
import type { SearchChunk, SearchScope } from "./search-types";

export type VectorSearchResult =
  | { ok: true; chunks: SearchChunk[] }
  | { ok: false; reason: "embedding_unavailable" };

export async function vectorSearch(scope: SearchScope, query: string, pool?: Pool): Promise<VectorSearchResult> {
  const text = query.trim();
  if (!text) return { ok: true, chunks: [] };

  const [result] = await embedTexts([text]);
  if (!result?.ok || !isEmbedding(result.embedding) || !result.embedding.some((value) => Math.fround(value) !== 0)) {
    return { ok: false, reason: "embedding_unavailable" };
  }

  try {
    const { rows } = await (pool ?? getPool()).query<SearchChunk>(`
      SELECT c.id, c.path, c.start_line, c.end_line, r.commit_sha AS "commitSha", c.content
      FROM code_chunks AS c
      JOIN repositories AS r ON r.id = c.repository_id
      WHERE c.repository_id = $1 AND r.commit_sha = $2 AND public.vector_norm(c.embedding) > 0
      ORDER BY c.embedding OPERATOR(public.<=>) $3::public.vector ASC, c.id ASC
      LIMIT 20
    `, [scope.repositoryId, scope.commitSha, JSON.stringify(result.embedding)]);
    return { ok: true, chunks: rows };
  } catch {
    throw new Error("Could not complete vector search.");
  }
}