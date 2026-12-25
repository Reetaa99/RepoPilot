const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/** @typedef {{path: string, startLine: number, endLine: number}} Span */
/** @typedef {Span & {commitSha: string, excerpt: string}} Citation */

function covers(span, target, sha) {
  return span.commitSha === sha && span.path === target.path &&
    span.startLine <= target.startLine && span.endLine >= target.endLine;
}

/**
 * @param {{path: string, start_line: number, end_line: number, commitSha: string}[]} chunks
 * @param {Span[]} evidence
 * @param {string} sha
 */
export function scoreRetrieval(chunks, evidence, sha) {
  const top = chunks.slice(0, 5).map(({ path, start_line: startLine, end_line: endLine, commitSha }) => {
    const hit = { path, startLine, endLine, commitSha };
    const matched = evidence.map((span, i) => covers(hit, span, sha) ? i + 1 : null).filter((i) => i !== null);
    return { ...hit, matched, relevant: evidence.length ? matched.length > 0 : null };
  });
  const first = top.findIndex((hit) => hit.relevant) + 1;
  const covered = new Set(top.flatMap((hit) => hit.matched));
  return {
    top,
    recallAt5: evidence.length ? covered.size / evidence.length : null,
    reciprocalRankAt5: evidence.length ? (first ? 1 / first : 0) : null,
    precisionAt5: evidence.length ? top.filter((hit) => hit.relevant).length / 5 : null,
    top1Relevant: evidence.length ? first === 1 : null,
  };
}

export function summarizeRetrieval(results) {
  const judged = results.filter((r) => r.recallAt5 !== null);
  return {
    judged: judged.length,
    recallAt5: mean(judged.map((r) => r.recallAt5)),
    mrrAt5: mean(judged.map((r) => r.reciprocalRankAt5)),
    precisionAt5: mean(judged.map((r) => r.precisionAt5)),
    top1Accuracy: mean(judged.map((r) => Number(r.top1Relevant))),
  };
}

/**
 * @param {Citation[]} citations
 * @param {Span[]} evidence
 * @param {string} sha
 * @param {(citation: Citation) => string | null} indexedExcerpt
 */
export function scoreCitations(citations, evidence, sha, indexedExcerpt) {
  const details = citations.map((citation) => {
    const pathMatch = evidence.some((span) => span.path === citation.path);
    const commitMatch = citation.commitSha === sha;
    const stored = indexedExcerpt(citation);
    const exactExcerpt = typeof stored === "string" && stored === citation.excerpt;
    const matched = evidence.map((span, i) => covers(citation, span, sha) && exactExcerpt ? i + 1 : null)
      .filter((i) => i !== null);
    return { path: citation.path, startLine: citation.startLine, endLine: citation.endLine,
      commitSha: citation.commitSha, pathMatch, commitMatch, exactExcerpt, matched };
  });
  return {
    details,
    precision: mean(details.map((c) => Number(c.matched.length > 0))),
    evidenceCoverage: evidence.length ? new Set(details.flatMap((c) => c.matched)).size / evidence.length : null,
  };
}

export function latency(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p) => sorted.length ? Math.round(sorted[Math.ceil(p * sorted.length) - 1]) : null;
  return { n: sorted.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

// USD per million tokens, Standard service; not a billing reconciliation.
export const prices = {
  "text-embedding-3-small": { input: 0.02, cached: 0.02, output: 0 },
  "gpt-4.1-mini": { input: 0.40, cached: 0.10, output: 1.60 },
  "gpt-4.1-mini-2025-04-14": { input: 0.40, cached: 0.10, output: 1.60 },
};

export function measureUsage(calls) {
  let input = 0, cached = 0, output = 0, usd = 0, priced = 0;
  for (const call of calls) {
    if (!call.tokens) continue;
    const { input: i, cached: c, output: o } = call.tokens;
    input += i;
    cached += c;
    output += o;
    const price = Object.hasOwn(prices, call.model) ? prices[call.model] : undefined;
    if (!price || (call.tier && !["default", "auto"].includes(call.tier))) continue;
    priced++;
    usd += ((i - c) * price.input + c * price.cached + o * price.output) / 1e6;
  }
  return { calls: calls.length, callsWithoutCost: calls.length - priced, input, cached, output, total: input + output,
    knownCostUsd: Number(usd.toFixed(9)) };
}

export function reportedTokens(endpoint, usage) {
  const embeddings = endpoint === "embeddings";
  const input = embeddings ? usage?.prompt_tokens : usage?.input_tokens;
  const cached = embeddings ? 0 : usage?.input_tokens_details?.cached_tokens ?? 0;
  const output = embeddings ? 0 : usage?.output_tokens;
  if (![input, cached, output].every((token) => Number.isSafeInteger(token) && token >= 0) || cached > input) return null;
  return { input, cached, output };
}