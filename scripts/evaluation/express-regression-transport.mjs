import { createCaseBudget } from "./express-regression-budget.mjs";
import { reportedTokens } from "./metrics.mjs";

export const maxOutputTokens = 768;
export const maxContinuationBytes = 22_000;
const model = "gpt-4.1-mini";
const embeddingModel = "text-embedding-3-small";
// Count every serialized UTF-8 byte as a token, plus conservative server framing.
const inputUpper = (body) => Buffer.byteLength(JSON.stringify(body)) + 2048 + 64 * body.input.length;
const finalUpper = (body) => inputUpper(body) + maxContinuationBytes + 1024;
const finalReserve = (body) => finalUpper(body) * 400 + maxOutputTokens * 1600;

export function guardedTransport(id, transport, validVector) {
  const budget = createCaseBudget(id);
  const calls = [];
  const stops = new Set();
  const vectors = new Map();
  let fatal = false;
  let reserved = 0;
  const deny = (reason) => { stops.add(reason); throw new Error("Regression request denied"); };

  return {
    calls, stops, snapshot: budget.snapshot,
    get fatal() { return fatal; },
    allowToolTurn: (body) => budget.allowToolTurn(inputUpper(body), finalUpper(body), maxOutputTokens),
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const endpoint = url.pathname.slice(4);
      if (url.origin !== "https://api.openai.com" || url.search || url.hash || !["responses", "embeddings"].includes(endpoint) ||
          url.pathname !== `/v1/${endpoint}` || init?.method !== "POST") return deny("unexpected_endpoint");
      if (fatal) return deny("no_retry");
      const body = JSON.parse(String(init.body));
      let upper;
      let output = 0;
      let reserve = reserved;
      if (endpoint === "embeddings") {
        if (body.model !== embeddingModel || body.dimensions !== 1536 || !Array.isArray(body.input) || body.input.length !== 1 ||
            typeof body.input[0] !== "string" || Buffer.byteLength(body.input[0]) > 8192) return deny("invalid_embedding_request");
        const vector = vectors.get(body.input[0]);
        if (vector) return Response.json({ model: embeddingModel, data: [{ index: 0, embedding: vector }] });
        if (budget.snapshot().embeddings === 1) {
          stops.add("embedding_limit_keyword_fallback");
          // No upstream call and no SDK retries, but preserve the final-response reservation.
          return new Response(null, { status: 403 });
        }
        upper = Buffer.byteLength(body.input[0]);
      } else {
        if (body.model !== model || body.store !== false || body.max_output_tokens !== maxOutputTokens ||
            !["none", "auto"].includes(body.tool_choice) || !Array.isArray(body.input) || body.input.length === 0 ||
            body.tools?.some((tool) => tool.type !== "function") ||
            ["conversation", "previous_response_id", "prompt", "background", "stream"].some((key) => Object.hasOwn(body, key))) return deny("invalid_response_request");
        upper = inputUpper(body);
        output = maxOutputTokens;
        reserve = body.tool_choice === "auto" ? finalReserve(body) : 0;
        if (body.tool_choice === "auto" && !budget.allowToolTurn(upper, finalUpper(body), output)) return deny("final_reserve_guard");
        body.service_tier = "default";
      }
      if (!budget.admit(endpoint, upper, output, reserve)) return deny("budget_truncation");
      if (endpoint === "responses") reserved = reserve;
      const entry = { endpoint, status: null, tokens: null, ...(endpoint === "responses" ? { toolChoice: body.tool_choice } : {}) };
      calls.push(entry);
      try {
        const headers = new Headers(init.headers);
        headers.delete("content-length");
        const response = await transport(input, { ...init, headers, body: JSON.stringify(body), redirect: "error" });
        entry.status = response.status;
        if (!response.ok) throw new Error("Provider failure");
        const result = await response.clone().json();
        const tokens = reportedTokens(endpoint, result.usage);
        if (!tokens || tokens.input > upper || tokens.output > output || (endpoint === "responses"
          ? ![model, `${model}-2025-04-14`].includes(result.model) || result.service_tier !== "default"
          : result.model !== embeddingModel || !validVector(result.data?.[0]?.embedding) || result.data.length !== 1 || result.data[0].index !== 0)) {
          entry.tokens = tokens;
          throw new Error("Unverifiable usage or model");
        }
        entry.tokens = tokens;
        entry.model = result.model;
        if (!budget.settle(tokens)) throw new Error("Budget overrun");
        if (endpoint === "embeddings") vectors.set(body.input[0], result.data[0].embedding);
        else entry.tools = (result.output ?? []).filter((item) => item.type === "function_call").map((item) => {
          let args;
          try { args = JSON.parse(item.arguments); } catch { /* Only report parsed, bounded arguments. */ }
          const safe = (text) => typeof text === "string" && /^[\w /.'()=-]{1,120}$/.test(text) &&
            !/(?:sk-|gh[pousr]_|github_pat_|bearer\b|cookie\b)/i.test(text) ? text : "[omitted]";
          return item.name === "search_code" ? { name: item.name, query: safe(args?.query) }
            : { name: item.name === "read_file" ? item.name : "unknown", path: safe(args?.path),
              startLine: Number.isSafeInteger(args?.startLine) ? args.startLine : null,
              endLine: Number.isSafeInteger(args?.endLine) ? args.endLine : null };
        });
        return response;
      } catch {
        if (budget.snapshot().pending) budget.settle(null);
        fatal = true;
        stops.add("provider_or_accounting_failure");
        // Terminal status prevents the embedding client's application-level retry.
        return new Response(null, { status: 403 });
      }
    },
  };
}