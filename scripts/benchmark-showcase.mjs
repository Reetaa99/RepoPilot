import { registerHooks } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { scoreRetrieval, summarizeRetrieval } from "./evaluation/metrics.mjs";

registerHooks({ resolve(specifier, context, next) {
  if (specifier === "server-only") return next("next/dist/compiled/server-only/empty.js", context);
  return next(specifier.startsWith(".") && context.parentURL?.endsWith(".ts") && !specifier.endsWith(".ts")
    ? `${specifier}.ts` : specifier, context);
} });

async function main() {
  const [group, directory, action] = process.argv.slice(2);
  if (!directory || !["existing", "express"].includes(group) || !["generate-once", "replay"].includes(action)) {
    throw new Error("Usage: benchmark-showcase.mjs existing|express PRIVATE_DIRECTORY generate-once|replay");
  }
  const suites = group === "existing" ? await Promise.all([
    import("./evaluation/unity-cases.mjs").then(({ snapshot, showcaseCases }) => ({ snapshot, cases: showcaseCases })),
    import("./evaluation/axios-cases.mjs"),
  ]) : [await import("./evaluation/express-cases.mjs")];
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.search || url.hash) throw new Error("Expected local DB");
  const pool = new pg.Pool({ connectionString: url.toString(), options: "-c default_transaction_read_only=on", connectionTimeoutMillis: 5000 });
  const cache = resolve(directory, `${group}.vectors.json`);
  const endpoint = "https://api.openai.com/v1/embeddings";
  const originalFetch = globalThis.fetch;
  try {
    const { keywordSearch } = await import("../src/lib/retrieval/keyword-search.ts");
    const { vectorSearch } = await import("../src/lib/retrieval/vector-search.ts");
    const { hybridSearch } = await import("../src/lib/retrieval/hybrid-search.ts");
    const { sliceSource } = await import("../src/lib/retrieval/source-lines.ts");
    const { EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, isEmbedding, createEmbeddingClient } = await import("../src/lib/ai/embeddings.ts");
    const scopes = [];
    for (const { snapshot, cases } of suites) {
      const { rows } = await pool.query(`SELECT r.id, count(c.id)::int AS chunks, count(c.embedding)::int AS vectors
        FROM repositories r LEFT JOIN code_chunks c ON c.repository_id=r.id
        WHERE lower(r.full_name)=lower($1) AND r.commit_sha=$2 GROUP BY r.id`, [snapshot.fullName, snapshot.commitSha]);
      if (rows.length !== 1 || rows[0].chunks !== snapshot.embeddedChunks || rows[0].vectors !== snapshot.embeddedChunks) throw new Error("Snapshot preflight failed");
      const { rows: chunks } = await pool.query("SELECT path,start_line,end_line,content FROM code_chunks WHERE repository_id=$1", [rows[0].id]);
      for (const fixture of cases) for (const { path, startLine, endLine, anchors } of fixture.evidence) {
        if (!anchors.every((anchor) => chunks.some((c) => c.path === path &&
          sliceSource(c, Math.max(c.start_line, startLine), Math.min(c.end_line, endLine))?.includes(anchor)))) throw new Error("Evidence preflight failed");
      }
      scopes.push({ repositoryId: rows[0].id, commitSha: snapshot.commitSha });
    }
    const queries = [...new Set(suites.flatMap(({ cases }) => cases.map((c) => c.question)))];
    const cap = group === "existing" ? 30 : 8;
    if (queries.length !== cap) throw new Error("Unexpected query budget");
    let apiCalls = 0;
    let data;
    if (action === "generate-once") {
      const key = process.env.OPENAI_API_KEY?.trim();
      if (!key) throw new Error("Missing embedding credentials");
      // Exclusive marker is written before any request. An uncertain outcome must not be retried.
      await writeFile(resolve(directory, `${group}.started`), "One batch only\n", { flag: "wx", mode: 0o600 });
      globalThis.fetch = async (input, init) => {
        const target = String(input instanceof Request ? input.url : input);
        const payload = JSON.parse(String(init?.body));
        if (target !== endpoint || apiCalls !== 0 || payload.model !== EMBEDDING_MODEL ||
          JSON.stringify(payload.input) !== JSON.stringify(queries)) throw new Error("Request budget exceeded");
        apiCalls++;
        return originalFetch(input, init);
      };
      const client = createEmbeddingClient(key);
      const response = await client.embeddings.create({ model: EMBEDDING_MODEL, dimensions: EMBEDDING_DIMENSIONS,
        input: queries, encoding_format: "float" }, { signal: AbortSignal.timeout(20000) });
      data = { model: response.model, queries, vectors: response.data.sort((a, b) => a.index - b.index).map((row) => row.embedding),
        tokens: response.usage.prompt_tokens };
      await writeFile(cache, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    } else data = JSON.parse(await readFile(cache, "utf8"));
    if (data.model !== EMBEDDING_MODEL || JSON.stringify(data.queries) !== JSON.stringify(queries) ||
      data.vectors.length !== cap || !data.vectors.every(isEmbedding)) throw new Error("Query cache does not match frozen suite");

    // No real network calls below; exercise the real Vector SQL and Hybrid/RRF path.
    process.env.OPENAI_API_KEY = "local-replay-only";
    const vectors = new Map(queries.map((query, i) => [query, data.vectors[i]]));
    globalThis.fetch = async (input, init) => {
      const target = String(input instanceof Request ? input.url : input);
      const payload = JSON.parse(String(init?.body));
      const query = payload.input?.[0];
      if (target !== endpoint || payload.model !== EMBEDDING_MODEL || payload.input.length !== 1 || !vectors.has(query)) {
        throw new Error("Only frozen local replay is allowed");
      }
      return Response.json({ model: EMBEDDING_MODEL, data: [{ index: 0, embedding: vectors.get(query) }] });
    };
    const results = [];
    for (const [i, { snapshot, cases }] of suites.entries()) {
      const scope = scopes[i];
      const rows = [];
      for (const { id, question, evidence } of cases) {
        const keyword = await keywordSearch(scope, question, pool);
        const vector = await vectorSearch(scope, question, pool);
        const hybrid = await hybridSearch(scope, question, { pool });
        if (!vector.ok || hybrid.vectorStatus !== "ok") throw new Error("Vector replay failed");
        const score = (chunks) => ({ ...scoreRetrieval(chunks, evidence, scope.commitSha), evidenceRanks: evidence.map(({ path, startLine, endLine }) => ({
          path, startLine, endLine, rank: chunks.findIndex((c) => c.path === path && c.start_line <= startLine && c.end_line >= endLine) + 1 || null,
        })) });
        rows.push({ id, question, keyword: score(keyword), vector: score(vector.chunks), hybrid: score(hybrid.chunks) });
      }
      results.push({ snapshot, cases: rows, modes: Object.fromEntries(["keyword", "vector", "hybrid"].map((mode) =>
        [mode, summarizeRetrieval(rows.map((row) => row[mode]))])) });
    }
    const report = { apiCalls, queryVectors: cap, embeddingTokens: data.tokens, responses: 0, results };
    await writeFile(resolve(directory, `${group}.results.json`), JSON.stringify(report, null, 2), { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ ...report, results: results.map(({ snapshot, modes }) => ({ snapshot, modes })) }, null, 2));
  } finally {
    globalThis.fetch = originalFetch;
    await pool.end();
  }
}

main().catch((error) => {
  // Never print SDK / driver errors (they may include credentials or request bodies).
  const message = error instanceof Error ? error.message : "";
  console.error(/^(Usage:|Expected local DB$|Snapshot preflight failed$|Evidence preflight failed$|Unexpected query budget$|Missing embedding credentials$|Query cache does not match frozen suite$|Vector replay failed$)/.test(message)
    ? message : `Benchmark stopped; do not repeat a started batch (${error?.code === "EEXIST" ? "existing artifact" : "request or local execution failure"}).`);
  process.exitCode = 1;
});