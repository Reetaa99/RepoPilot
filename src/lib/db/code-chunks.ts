import "server-only";

import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { embedTexts, isEmbedding, type EmbeddingResult } from "../ai/embeddings";
import type { SourceChunk } from "../indexing/chunking";
import { getPool } from "./pool";

type Location = Pick<SourceChunk, "path" | "startLine" | "endLine">;
type Failure = Extract<EmbeddingResult, { ok: false }>;
type ChunkFailure = Failure & Location & Pick<SourceChunk, "contentHash">;
type StoredChunk = SourceChunk & { id: string; repositoryId: string; embedding: number[] };

function isValidChunk(chunk: SourceChunk) {
  return chunk.path.trim() && !chunk.path.includes("\0") && chunk.content.trim() && !chunk.content.includes("\0") &&
    Number.isInteger(chunk.startLine) && Number.isInteger(chunk.endLine) &&
    chunk.startLine >= 1 && chunk.endLine >= chunk.startLine && chunk.endLine <= 2_147_483_647 &&
    createHash("sha256").update(chunk.content, "utf8").digest("hex") === chunk.contentHash;
}

/** Store successful chunks. Retry by passing the same input; stored hashes need no new API call. */
export async function storeCodeChunks(repositoryId: string, chunks: readonly SourceChunk[], pool: Pool = getPool()) {
  const failures: ChunkFailure[] = [];
  const reject = ({ path, startLine, endLine, contentHash }: SourceChunk, error: Failure) => {
    failures.push({ path, startLine, endLine, contentHash, ...error });
  };
  const unique = new Map<string, SourceChunk>();
  let duplicates = 0;
  for (const chunk of chunks) {
    if (!isValidChunk(chunk)) {
      reject(chunk, { ok: false, reason: "invalid_input" });
      continue;
    }
    const location = JSON.stringify([chunk.path, chunk.startLine, chunk.endLine]);
    const seen = unique.get(location);
    if (seen) {
      if (seen.contentHash !== chunk.contentHash) throw new Error("Conflicting chunks at the same source location.");
      duplicates++;
    } else {
      unique.set(location, chunk);
    }
  }
  if (!unique.size) return { inserted: 0, duplicates, failures };

  try {
    // Check the parent before sending contents to an external service.
    if (!(await pool.query("SELECT 1 FROM repositories WHERE id = $1", [repositoryId])).rowCount) {
      throw new Error("Missing repository snapshot.");
    }
    const contentByHash = new Map([...unique.values()].map((chunk) => [chunk.contentHash, chunk.content]));
    const stored = await pool.query<{ hash: string; vector: string }>(`
      SELECT DISTINCT ON (content_hash) content_hash AS hash, embedding::text AS vector
      FROM code_chunks WHERE repository_id = $1 AND content_hash = ANY($2::text[])
      ORDER BY content_hash, id
    `, [repositoryId, [...contentByHash.keys()]]);
    const vectors = new Map(stored.rows.map(({ hash, vector }) => [hash, vector]));
    const missing = [...contentByHash].filter(([hash]) => !vectors.has(hash));
    const embeddings = await embedTexts(missing.map(([, content]) => content));
    const errors = new Map<string, Failure>();
    missing.forEach(([hash], i) => {
      const result = embeddings[i];
      if (result.ok) vectors.set(hash, JSON.stringify(result.embedding));
      else errors.set(hash, result);
    });

    let inserted = 0;
    const client = await pool.connect();
    let rollbackFailed = false;
    try {
      await client.query("BEGIN");
      for (const chunk of unique.values()) {
        const { path, startLine, endLine, content, contentHash } = chunk;
        const failure = errors.get(contentHash);
        if (failure) {
          reject(chunk, failure);
          continue;
        }
        const params = [repositoryId, path, startLine, endLine];
        const result = await client.query(`
          INSERT INTO code_chunks (repository_id, path, start_line, end_line, content, content_hash, embedding)
          VALUES ($1, $2, $3, $4, $5, $6, $7::public.vector)
          ON CONFLICT (repository_id, path, start_line, end_line) DO NOTHING
        `, [...params, content, contentHash, vectors.get(contentHash)]);
        if (result.rowCount) {
          inserted++;
        } else {
          const existing = await client.query<{ content_hash: string }>(`
            SELECT content_hash FROM code_chunks WHERE repository_id = $1 AND path = $2 AND start_line = $3 AND end_line = $4
          `, params);
          if (existing.rows[0]?.content_hash !== contentHash) throw new Error("Conflicting stored source location.");
          duplicates++;
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => { rollbackFailed = true; });
      throw error;
    } finally {
      client.release(rollbackFailed);
    }
    return { inserted, duplicates, failures };
  } catch {
    // PostgreSQL errors can include query values or connection details.
    throw new Error("Could not store chunks for the repository snapshot.");
  }
}

export async function getCodeChunk(repositoryId: string, location: Location, pool: Pool = getPool()): Promise<StoredChunk | null> {
  try {
    const result = await pool.query<Omit<StoredChunk, "embedding"> & { vector: string }>(`
      SELECT id, repository_id AS "repositoryId", path, start_line AS "startLine", end_line AS "endLine",
        content, content_hash AS "contentHash", embedding::text AS vector
      FROM code_chunks WHERE repository_id = $1 AND path = $2 AND start_line = $3 AND end_line = $4
    `, [repositoryId, location.path, location.startLine, location.endLine]);
    if (!result.rows[0]) return null;
    const { vector, ...chunk } = result.rows[0];
    const embedding: unknown = JSON.parse(vector);
    if (!isEmbedding(embedding)) throw new Error("Invalid stored vector.");
    return { ...chunk, embedding };
  } catch {
    throw new Error("Could not read the code chunk.");
  }
}