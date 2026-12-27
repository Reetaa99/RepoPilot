// Fixed, non-transferable allocations in nano-dollars. One slot is always held for final output.
export const expressRegressionLimits = Object.freeze({
  "trust-proxy-hops": Object.freeze({ responses: 10, embeddings: 1, nanoUsd: 50_000_000 }),
  "json-gzip-internals": Object.freeze({ responses: 5, embeddings: 1, nanoUsd: 30_000_000 }),
});

export function createCaseBudget(id) {
  const limits = Object.hasOwn(expressRegressionLimits, id) && expressRegressionLimits[id];
  if (!limits) throw new Error("Unknown regression case");
  const used = { responses: 0, embeddings: 0, nanoUsd: 0 };
  let pending = null;
  let stopped = false;
  const valid = (value) => Number.isSafeInteger(value) && value >= 0;
  const responseCost = (input, output) => input * 400 + output * 1600;
  const remaining = () => limits.nanoUsd - used.nanoUsd;

  return {
    // The caller must bound the next tool result when calculating finalTurnInputUpper.
    allowToolTurn(inputUpper, finalTurnInputUpper, maxOutputTokens) {
      return !stopped && !pending && [inputUpper, finalTurnInputUpper, maxOutputTokens].every(valid) &&
        used.responses + 2 <= limits.responses && responseCost(inputUpper, maxOutputTokens) +
        responseCost(finalTurnInputUpper, maxOutputTokens) + (limits.embeddings - used.embeddings) * 8192 * 20 <= remaining();
    },
    admit(endpoint, inputUpper, outputUpper = 0, reserveFinalNanoUsd = 0) {
      if (stopped || pending || !["responses", "embeddings"].includes(endpoint) ||
        ![inputUpper, outputUpper, reserveFinalNanoUsd].every(valid) || used[endpoint] >= limits[endpoint] ||
        (endpoint === "responses" && reserveFinalNanoUsd > 0 && used.responses + 1 >= limits.responses)) return false;
      const upper = endpoint === "responses" ? responseCost(inputUpper, outputUpper) : inputUpper * 20;
      if (!valid(upper) || upper + reserveFinalNanoUsd > remaining()) return false;
      used[endpoint]++;
      pending = { endpoint, upper };
      return true;
    },
    settle(tokens) {
      if (!pending) throw new Error("No paid request in flight");
      const { endpoint, upper } = pending;
      pending = null;
      const { input, output, cached } = tokens ?? {};
      if (![input, output, cached].every(valid) || cached > input) {
        stopped = true;
        used.nanoUsd += upper;
        return false;
      }
      const cost = endpoint === "responses" ? responseCost(input, output) - cached * 300 : input * 20;
      used.nanoUsd += cost;
      if (cost > upper || used.nanoUsd > limits.nanoUsd) stopped = true;
      return !stopped;
    },
    snapshot: () => ({ ...used, stopped, pending: !!pending }),
  };
}