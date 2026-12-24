import "server-only";

import type { Pool } from "pg";
import { keywordSearch } from "./keyword-search";
import { reciprocalRankFusion } from "./rrf";
import type { SearchScope } from "./search-types";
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
  const seenScenes = new Set<string>();
  const chunks = reciprocalRankFusion([vector.ok ? vector.chunks : [], keyword])
    .filter(({ chunk: { path } }) => {
      if (!path.toLowerCase().endsWith(".unity")) return true;
      if (seenScenes.has(path)) return false;
      seenScenes.add(path);
      return true;
    })
    .slice(0, limit).map(({ chunk, rrfScore }) => ({ ...chunk, rrfScore }));
  return { chunks, vectorStatus: vector.ok ? "ok" as const : vector.reason };
}