const RRF_K = 60;

/** One contribution per chunk per list. Earlier positions contribute more. */
export function reciprocalRankFusion<T extends { id: string }>(rankings: readonly (readonly T[])[]) {
  const fused = new Map<string, { chunk: T; rrfScore: number }>();
  for (const ranking of rankings) {
    const seen = new Set<string>();
    for (const [index, chunk] of ranking.entries()) {
      if (seen.has(chunk.id)) continue;
      seen.add(chunk.id);
      const entry = fused.get(chunk.id) ?? { chunk, rrfScore: 0 };
      entry.rrfScore += 1 / (RRF_K + index + 1);
      fused.set(chunk.id, entry);
    }
  }
  return [...fused.values()].sort((a, b) => b.rrfScore - a.rrfScore ||
    (a.chunk.id < b.chunk.id ? -1 : a.chunk.id > b.chunk.id ? 1 : 0));
}