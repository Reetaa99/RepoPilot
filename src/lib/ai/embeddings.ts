import "server-only";

import OpenAI, { type APIError } from "openai";

const EMBEDDING_TIMEOUT_MS = 15_000;

export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1536;
const BATCH_SIZE = 32;
// Conservative local limit: UTF-8 bytes bound the token count for this tokenizer.
const MAX_INPUT_BYTES = 8192;
const MAX_RETRY_DELAY_MS = 5_000;

export type EmbeddingResult =
  | { ok: true; embedding: number[] }
  | { ok: false; reason: "invalid_input" | "configuration" | "timeout" | "rate_limited" | "api_error" | "invalid_response"; status?: number; retryAfterMs?: number };

export function isEmbedding(vector: unknown): vector is number[] {
  return Array.isArray(vector) && vector.length === EMBEDDING_DIMENSIONS &&
    vector.every((value) => typeof value === "number" && Number.isFinite(Math.fround(value)));
}

export function createEmbeddingClient(apiKey: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: "https://api.openai.com/v1",
    timeout: EMBEDDING_TIMEOUT_MS,
    maxRetries: 0,
    logLevel: "off",
    fetchOptions: { redirect: "error" },
  });
}

function retryAfter(error: APIError) {
  const value = error.headers?.get("retry-after");
  const delay = value && (/^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now());
  return typeof delay === "number" && Number.isFinite(delay) ? Math.max(0, delay) : undefined;
}

type Failure = Extract<EmbeddingResult, { ok: false }>;

async function requestBatch(client: OpenAI, input: string[]): Promise<EmbeddingResult[]> {
  for (let attempt = 0; ; attempt++) {
    // The SDK's fetch timer ends at response headers; keep the body bounded too.
    const signal = AbortSignal.timeout(EMBEDDING_TIMEOUT_MS);
    try {
      const response = await client.embeddings.create({
        model: EMBEDDING_MODEL, dimensions: EMBEDDING_DIMENSIONS, input, encoding_format: "float",
      }, { signal });
      const results: EmbeddingResult[] = input.map(() => ({ ok: false, reason: "invalid_response" }));
      if (response.model !== EMBEDDING_MODEL || !Array.isArray(response.data)) return results;
      const seen = new Set<number>();
      for (const item of response.data) {
        if (!item || typeof item !== "object") return results;
        const { index, embedding } = item;
        if (!Number.isInteger(index) || index < 0 || index >= input.length) {
          return input.map(() => ({ ok: false, reason: "invalid_response" }));
        }
        results[index] = seen.has(index) || !isEmbedding(embedding)
          ? { ok: false, reason: "invalid_response" } : { ok: true, embedding };
        seen.add(index);
      }
      return results;
    } catch (error) {
      const api = error instanceof OpenAI.APIError ? error : undefined;
      const status = api?.status;
      const timeout = signal.aborted || error instanceof OpenAI.APIConnectionTimeoutError || status === 408;
      const transient = timeout || error instanceof OpenAI.APIConnectionError ||
        (status === 429 && api?.code !== "insufficient_quota") || (status !== undefined && status >= 500);
      const retryAfterMs = api ? retryAfter(api) : undefined;
      const delay = retryAfterMs ?? 250 * 2 ** attempt;
      if (attempt < 2 && transient && delay <= MAX_RETRY_DELAY_MS) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      const failure: Failure = { ok: false, reason: timeout ? "timeout" : status === 429 ? "rate_limited" : "api_error", status, retryAfterMs };
      return input.map(() => failure);
    }
  }
}

/** Results retain input order. A failed item never gets a placeholder vector. */
export async function embedTexts(texts: readonly string[]): Promise<EmbeddingResult[]> {
  const results: EmbeddingResult[] = texts.map(() => ({ ok: false, reason: "invalid_input" }));
  const entries = texts.map((text, index) => ({ text, index }))
    .filter(({ text }) => text.trim() && Buffer.byteLength(text, "utf8") <= MAX_INPUT_BYTES);
  if (!entries.length) return results;

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    for (const { index } of entries) results[index] = { ok: false, reason: "configuration" };
    return results;
  }
  const client = createEmbeddingClient(apiKey);
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const batch = entries.slice(i, i + BATCH_SIZE);
    const batchResults = await requestBatch(client, batch.map(({ text }) => text));
    batch.forEach(({ index }, j) => { results[index] = batchResults[j]; });
    const blocked = batchResults.find((r) => !r.ok && (r.status === 401 || r.status === 403 || r.status === 429));
    if (blocked) {
      for (const { index } of entries.slice(i + BATCH_SIZE)) results[index] = blocked;
      break;
    }
  }
  return results;
}