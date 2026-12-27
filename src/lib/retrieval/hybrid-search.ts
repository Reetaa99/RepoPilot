import "server-only";

import type { Pool } from "pg";
import { keywordSearch } from "./keyword-search";
import { reciprocalRankFusion } from "./rrf";
import type { SearchChunk, SearchScope } from "./search-types";
import { sourceLines } from "./source-lines";
import { unityComponentTarget, unityPrefabTarget } from "./unity-query";
import { vectorSearch } from "./vector-search";

export type DeliveredSources = { scope: SearchScope; chunks: Iterable<SearchChunk> };

function coveredByRequest(scope: SearchScope, delivered?: DeliveredSources) {
  if (!delivered || delivered.scope.repositoryId !== scope.repositoryId || delivered.scope.commitSha !== scope.commitSha) return;
  const paths = new Map<string, SearchChunk[]>();
  const byId = new Map<string, SearchChunk>();
  for (const chunk of delivered.chunks) {
    if (chunk.commitSha !== scope.commitSha || !sourceLines(chunk)) continue;
    byId.set(chunk.id, chunk);
    const ranges = paths.get(chunk.path) ?? [];
    ranges.push(chunk);
    paths.set(chunk.path, ranges);
  }
  for (const ranges of paths.values()) ranges.sort((a, b) => a.start_line - b.start_line);
  return (candidate: SearchChunk) => {
    const ranges = paths.get(candidate.path);
    if (!ranges || candidate.commitSha !== scope.commitSha) return false;
    // read_file can deliver only a slice of the indexed ID. Never exclude by ID alone.
    const same = byId.get(candidate.id);
    if (same?.path === candidate.path && same.start_line <= candidate.start_line && same.end_line >= candidate.end_line) return true;
    let next = candidate.start_line;
    for (const range of ranges) {
      if (range.start_line > next) break;
      next = Math.max(next, range.end_line + 1);
      if (next > candidate.end_line) return true;
    }
    return false;
  };
}

export async function hybridSearch(
  scope: SearchScope,
  query: string,
  options: { limit?: 5 | 6 | 7 | 8; pool?: Pool; delivered?: DeliveredSources } = {},
) {
  const limit = options.limit ?? 5;
  if (!Number.isInteger(limit) || limit < 5 || limit > 8) throw new RangeError("Hybrid limit must be 5–8.");
  const [vector, keyword] = await Promise.all([
    vectorSearch(scope, query, options.pool),
    keywordSearch(scope, query, options.pool),
  ]);
  // A service failure must not be confused with a valid vector search returning no hits.
  const target = unityPrefabTarget(query) ? null : unityComponentTarget(query);
  const sceneCap = target ? 2 : 1;
  const fused = reciprocalRankFusion([vector.ok ? vector.chunks : [], keyword]);
  if (target && /\b(?:m_IsTrigger|trigger|m_UseGravity|gravity)\b/i.test(query)) {
    // Reserve space for a matching object/field excerpt; this is a retrieval hint,
    // not proof that the field belongs to the object.
    const field = /\b(?:m_UseGravity|gravity)\b/i.test(query) ? "m_UseGravity" : "m_IsTrigger";
    const matches = ({ chunk }: typeof fused[number]) => chunk.path.toLowerCase().endsWith(".unity") &&
      chunk.content.split(/\r\n|\n|\r/).some((line) => line.trim().toLowerCase() === `m_name: ${target.name.toLowerCase()}`) &&
      chunk.content.includes(`${field}:`);
    const preferred = new Set(fused.filter(matches));
    fused.sort((a, b) => Number(preferred.has(b)) - Number(preferred.has(a)));
  }
  const seenScenes = new Map<string, SearchChunk[]>();
  const covered = coveredByRequest(scope, options.delivered);
  const chunks = fused
    .filter(({ chunk }) => {
      const { path } = chunk;
      if (!path.toLowerCase().endsWith(".unity")) return true;
      const kept = seenScenes.get(path) ?? [];
      if (kept.length >= sceneCap || kept.some((other) => other.start_line <= chunk.end_line && chunk.start_line <= other.end_line)) return false;
      seenScenes.set(path, [...kept, chunk]);
      return true;
    })
    .filter(({ chunk }) => !covered?.(chunk))
    .slice(0, limit).map(({ chunk, rrfScore }) => ({ ...chunk, rrfScore }));
  return { chunks, vectorStatus: vector.ok ? "ok" as const : vector.reason };
}