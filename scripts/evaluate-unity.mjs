import { registerHooks } from "node:module";
import { parseArgs } from "node:util";
import pg from "pg";
import * as unity from "./evaluation/unity-cases.mjs";
import * as axios from "./evaluation/axios-cases.mjs";
import { judgeAnswerStatus, latency, measureUsage, reportedTokens, scoreCitations, scoreRetrieval, summarizeAnswerTrace, summarizeRetrieval, verifyIndexedExcerpt } from "./evaluation/metrics.mjs";

// Load the actual server modules outside Next.js without changing their resolver or code.
registerHooks({ resolve(specifier, context, next) {
  if (specifier === "server-only") return next("next/dist/compiled/server-only/empty.js", context);
  if (specifier.startsWith(".") && context.parentURL?.endsWith(".ts") && !specifier.endsWith(".ts")) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
} });

// Observe only usage metadata from the real requests. Do not log bodies, keys, or vectors.
async function measured(run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const endpoint = url.pathname.split("/").at(-1);
    if (url.origin !== "https://api.openai.com" || !["embeddings", "responses"].includes(endpoint)) return original(input, init);
    const entry = { endpoint, status: null, model: null, tier: null, tokens: null };
    calls.push(entry);
    const response = await original(input, init);
    entry.status = response.status;
    try {
      const body = await response.clone().json();
      entry.model = body.model ?? null;
      entry.tier = body.service_tier ?? null;
      entry.tokens = reportedTokens(endpoint, body.usage);
    } catch { /* A missing usage record is not free usage. */ }
    return response;
  };
  const start = performance.now();
  try {
    return { result: await run(), elapsedMs: performance.now() - start, calls };
  } finally {
    globalThis.fetch = original;
  }
}

async function evaluate(mode, snapshot, selectedCases) {
  if (!process.env.DATABASE_URL?.trim()) throw new Error("Set DATABASE_URL to the database with the indexed Unity snapshot.");
  if (mode !== "keyword" && !process.env.OPENAI_API_KEY?.trim()) throw new Error("OPENAI_API_KEY is required for live modes.");
  const url = new URL(process.env.DATABASE_URL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.search || url.hash) throw new Error("Evaluation requires a local DATABASE_URL without URL overrides.");
  url.searchParams.set("options", `${url.searchParams.get("options") ?? ""} -c default_transaction_read_only=on`.trim());
  const pool = new pg.Pool({ connectionString: url.toString(), max: 2, connectionTimeoutMillis: 5_000, statement_timeout: 20_000 });
  pool.on("error", () => {});
  try {
    const { sourceLines, sliceSource } = await import("../src/lib/retrieval/source-lines.ts");
    const { keywordSearch } = await import("../src/lib/retrieval/keyword-search.ts");
    const { hybridSearch } = await import("../src/lib/retrieval/hybrid-search.ts");
    const { answerRepository } = await import("../src/lib/ai/answer-repository.ts");
    const { rows } = await pool.query(`SELECT r.id, count(c.id)::int AS chunks,
      count(c.embedding)::int AS embedded FROM repositories r LEFT JOIN code_chunks c ON c.repository_id = r.id
      WHERE r.full_name = $1 AND r.commit_sha = $2 GROUP BY r.id`, [snapshot.fullName, snapshot.commitSha]);
    if (rows.length !== 1 || rows[0].chunks !== snapshot.embeddedChunks || rows[0].embedded !== snapshot.embeddedChunks) {
      throw new Error("Expected one matching pinned snapshot with the configured number of embedded chunks. No API calls were made.");
    }
    const scope = { repositoryId: rows[0].id, commitSha: snapshot.commitSha };
    const { rows: chunks } = await pool.query(`SELECT id, path, start_line, end_line, content, $2::text AS "commitSha"
      FROM code_chunks WHERE repository_id = $1`, [scope.repositoryId, scope.commitSha]);
    for (const fixture of selectedCases) for (const span of fixture.evidence) {
      const lines = new Set(chunks.filter((c) => c.path === span.path && sourceLines(c)).flatMap((c) => {
        const start = Math.max(c.start_line, span.startLine), end = Math.min(c.end_line, span.endLine);
        return start <= end ? (sliceSource(c, start, end) ?? "").split(/\r\n|\n|\r/) : [];
      }));
      if (!span.anchors.every((anchor) => [...lines].some((line) => line.includes(anchor)))) {
        throw new Error(`Evidence mismatch in ${fixture.id}; check the indexed snapshot before running live cases.`);
      }
    }
    const retrieval = [], rag = [];
    for (const fixture of selectedCases) {
      const query = fixture.query ?? fixture.question;
      const sample = await measured(async () => mode === "keyword"
        ? { chunks: await keywordSearch(scope, query, pool), vectorStatus: "not_requested" }
        : hybridSearch(scope, query, { pool }));
      retrieval.push({ id: fixture.id, category: fixture.category, query, vectorStatus: sample.result.vectorStatus,
        elapsedMs: Math.round(sample.elapsedMs), calls: sample.calls,
        ...scoreRetrieval(sample.result.chunks, fixture.evidence, scope.commitSha) });
    }
    if (mode === "full") for (const fixture of selectedCases) {
      const events = [];
      const sample = await measured(() => answerRepository(scope, fixture.question, pool, (event) => events.push(event)));
      const result = sample.result;
      const citations = "citations" in result ? result.citations : [];
      const expectedStatus = fixture.evidence.length ? "answered" : "insufficient_context";
      const sources = new Map(events.flatMap((event) => (event.sources ?? []).map((source) => [source.chunkId, source])));
      rag.push({ id: fixture.id, question: fixture.question, expected: fixture.expected, expectedStatus,
        status: result.status, vectorStatus: "vectorStatus" in result ? result.vectorStatus : null,
        ...judgeAnswerStatus(expectedStatus, result.status, citations, events),
        answer: "answer" in result ? result.answer : null, elapsedMs: Math.round(sample.elapsedMs), calls: sample.calls,
        ...summarizeAnswerTrace(events, fixture.evidence, scope.commitSha),
        citations: scoreCitations(citations, fixture.evidence, scope.commitSha, (cite) => verifyIndexedExcerpt(cite, sources, chunks, sliceSource)),
      });
    }
    const phaseUsage = (phase) => measureUsage(phase.flatMap((row) => row.calls));
    const coverageRate = (key) => {
      const judged = rag.filter((row) => typeof row[key] === "boolean");
      return judged.length ? judged.filter((row) => row[key]).length / judged.length : null;
    };
    console.log(JSON.stringify({ snapshot, mode,
      retrieval: { ...summarizeRetrieval(retrieval), latency: latency(retrieval.map((r) => r.elapsedMs)),
        usage: phaseUsage(retrieval), cases: retrieval },
      rag: mode !== "full" ? null : {
        answerableAnswered: rag.filter((r) => r.expectedStatus === "answered" && r.statusMatches).length,
        answerableTotal: rag.filter((r) => r.expectedStatus === "answered").length,
        initialFullCoverageRate: coverageRate("initialFullCoverage"),
        afterToolsFullCoverageRate: coverageRate("afterToolsFullCoverage"),
        abstentionCorrect: rag.filter((r) => r.outcome === "correct_abstention").length,
        abstentionTotal: rag.filter((r) => r.expectedStatus === "insufficient_context").length,
        semanticCorrectness: "Review each answer against its expected rubric; status alone is not correctness.",
        latency: latency(rag.map((r) => r.elapsedMs)), usage: phaseUsage(rag),
        embeddings: measureUsage(rag.flatMap((r) => r.calls).filter((c) => c.endpoint === "embeddings")),
        responses: measureUsage(rag.flatMap((r) => r.calls).filter((c) => c.endpoint === "responses")), cases: rag,
      },
    }, null, 2));
    if (retrieval.some((r) => mode !== "keyword" && r.vectorStatus !== "ok") ||
        rag.some((r) => r.status === "unavailable" || r.vectorStatus !== "ok")) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

try {
  const { values } = parseArgs({ options: { mode: { type: "string", default: "keyword" }, suite: { type: "string", default: "unity-legacy" },
    case: { type: "string", multiple: true } } });
  if (!["keyword", "hybrid", "full"].includes(values.mode)) throw new Error("Use --mode=keyword, --mode=hybrid, or --mode=full.");
  const suite = new Map([["unity-legacy", unity], ["unity", { snapshot: unity.snapshot, cases: unity.showcaseCases }], ["axios", axios]]).get(values.suite);
  if (!suite) throw new Error("Use --suite=unity-legacy, --suite=unity, or --suite=axios.");
  const { snapshot, cases } = suite;
  if (values.case?.some((id) => !cases.some((fixture) => fixture.id === id))) throw new Error("Unknown --case ID.");
  await evaluate(values.mode, snapshot, values.case ? cases.filter((fixture) => values.case.includes(fixture.id)) : cases);
} catch (error) {
  // Only show our own known configuration/evidence errors, not driver messages or arguments.
  const message = error instanceof Error ? error.message : "";
  console.error(/^(Set DATABASE_URL|OPENAI_API_KEY is required|Expected one matching pinned snapshot|Evaluation requires a local|Evidence mismatch in|Use --(?:mode|suite)=|Unknown --case ID)/.test(message)
    ? message : "Showcase evaluation failed. Check command arguments, database access, and runtime configuration.");
  process.exitCode = 1;
}