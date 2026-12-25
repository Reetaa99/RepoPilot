import "server-only";

import type { Pool } from "pg";
import { keywordSearch } from "./keyword-search";
import { reciprocalRankFusion } from "./rrf";
import type { SearchChunk, SearchScope } from "./search-types";
import { unityComponentTarget, unityPrefabTarget } from "./unity-query";
import { vectorSearch } from "./vector-search";

export async function hybridSearch(
  scope: SearchScope,
  query: string,
  options: { limit?: 5 | 6 | 7 | 8; pool?: Pool } = {},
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
  const chunks = fused
    .filter(({ chunk }) => {
      const { path } = chunk;
      if (!path.toLowerCase().endsWith(".unity")) return true;
      const kept = seenScenes.get(path) ?? [];
      if (kept.length >= sceneCap || kept.some((other) => other.start_line <= chunk.end_line && chunk.start_line <= other.end_line)) return false;
      seenScenes.set(path, [...kept, chunk]);
      return true;
    })
    .slice(0, limit).map(({ chunk, rrfScore }) => ({ ...chunk, rrfScore }));
  return { chunks, vectorStatus: vector.ok ? "ok" as const : vector.reason };
}