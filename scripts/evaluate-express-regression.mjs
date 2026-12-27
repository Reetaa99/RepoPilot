import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { cases, snapshot } from "./evaluation/express-cases.mjs";
import { expressRegressionLimits as limits } from "./evaluation/express-regression-budget.mjs";
import { guardedTransport, maxContinuationBytes, maxOutputTokens } from "./evaluation/express-regression-transport.mjs";
import { fullEvidenceCoverage, judgeAnswerStatus, scoreCitations, verifyIndexedExcerpt } from "./evaluation/metrics.mjs";

const plan = [
  { id: "trust-proxy-hops", question: "How does numeric trust proxy configuration determine the number of trusted hops, and how does req.ip use it?" },
  { id: "json-gzip-internals", question: "How does express.json() decompress gzip request bodies internally?" },
];
const mode = process.argv[2];
const native = globalThis.fetch;
let pool;
let stage = "configuration";
try {
  assert(["--dry-run", "--live-approved"].includes(mode));
  const live = mode === "--live-approved";
  assert(live ? !!process.env.OPENAI_API_KEY?.trim() : !process.env.OPENAI_API_KEY?.trim());
  const url = new URL(process.env.DATABASE_URL);
  assert(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && !url.search && !url.hash);
  registerHooks({ resolve(specifier, context, next) {
    if (specifier === "server-only") return next("next/dist/compiled/server-only/empty.js", context);
    return next(specifier.startsWith(".") && context.parentURL?.endsWith(".ts") && !specifier.endsWith(".ts") ? `${specifier}.ts` : specifier, context);
  } });
  const { answerRepository } = await import("../src/lib/ai/answer-repository.ts");
  const { isEmbedding } = await import("../src/lib/ai/embeddings.ts");
  const { sliceSource } = await import("../src/lib/retrieval/source-lines.ts");
  if (!live) process.env.OPENAI_API_KEY = "offline-fixture";
  stage = "read-only snapshot preflight";
  pool = new pg.Pool({ connectionString: url.toString(), options: "-c default_transaction_read_only=on -c statement_timeout=8000", connectionTimeoutMillis: 5000 });
  const { rows } = await pool.query(`SELECT r.id, count(DISTINCT c.path)::int AS files, count(*)::int AS chunks,
    count(c.embedding)::int AS vectors, current_setting('transaction_read_only') AS ro
    FROM repositories r JOIN code_chunks c ON r.id = c.repository_id
    WHERE lower(r.full_name) = $1 AND r.commit_sha = $2 GROUP BY r.id`, [snapshot.fullName, snapshot.commitSha]);
  assert(rows.length === 1 && rows[0].files === 7 && rows[0].chunks === 42 && rows[0].vectors === 42 && rows[0].ro === "on");
  const scope = { repositoryId: rows[0].id, commitSha: snapshot.commitSha };
  const indexed = (await pool.query(`SELECT c.id, c.path, c.start_line, c.end_line, c.content, r.commit_sha AS "commitSha"
    FROM code_chunks c JOIN repositories r ON r.id = c.repository_id WHERE r.id = $1 AND r.commit_sha = $2`,
  [scope.repositoryId, scope.commitSha])).rows;
  for (const { id } of plan) for (const span of cases.find((test) => test.id === id).evidence) {
    assert(indexed.some((chunk) => chunk.path === span.path && span.anchors.every((anchor) =>
      sliceSource(chunk, span.startLine, span.endLine)?.includes(anchor))));
  }
  const latch = process.argv[3];
  assert(typeof latch === "string" && latch.startsWith("/tmp/") && !latch.includes(".."));
  if (live) {
    const { readFileSync } = await import("node:fs");
    assert.equal(readFileSync(`${latch}.dry-pass`, "utf8"), "passed\n");
    writeFileSync(`${latch}.started`, "started\n", { flag: "wx", mode: 0o600 });
  }
  for (const { id, question } of plan) {
    stage = id;
    const { evidence } = cases.find((test) => test.id === id);
    let fakeResponses = 0;
    const transport = live ? native : async (input, init) => {
      const body = JSON.parse(init.body);
      if (String(input).endsWith("/embeddings")) return Response.json({ model: body.model, usage: { prompt_tokens: 10 },
        data: [{ index: 0, embedding: Array.from({ length: 1536 }, (_, i) => Number(i === 0)) }] });
      fakeResponses++;
      const output = body.tool_choice === "none" ? [{ type: "message", role: "assistant", content: [{ type: "output_text",
        text: JSON.stringify({ status: "insufficient_context", requiredFacts: [], claims: [] }) }] }] : [{ type: "function_call",
        name: "search_code", call_id: `dry_${fakeResponses}`, arguments: JSON.stringify({ query: `fixture lookup ${fakeResponses}` }) }];
      return Response.json({ object: "response", status: "completed", model: body.model, service_tier: body.service_tier, output,
        usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 500 }, output_tokens: 32 } });
    };
    const guard = guardedTransport(id, transport, isEmbedding);
    globalThis.fetch = guard.fetch;
    const events = [];
    const result = await answerRepository(scope, question, pool, (event) => events.push(event), {
      maxResponses: limits[id].responses, maxContinuationBytes, maxOutputTokens,
      allowToolTurn: (body) => {
        const seen = events.flatMap((event) => event.sources ?? []);
        // Use the rubric only as a held-out stopping check; never include anchors or spans in the request.
        const complete = live && fullEvidenceCoverage(seen, evidence, scope.commitSha) === true;
        return !complete && guard.allowToolTurn(body);
      },
    });
    if (!live) {
      assert(!guard.fatal && guard.snapshot().responses >= 2 && guard.snapshot().responses <= limits[id].responses);
      assert.equal(guard.snapshot().embeddings, 1);
      assert(guard.stops.has("embedding_limit_keyword_fallback"));
      assert.equal(guard.calls.at(-1).toolChoice, "none");
      assert.equal(events.at(-1)?.stage, "model_abstention");
      console.log(JSON.stringify({ id, dryRun: "passed", mockCalls: guard.snapshot() }));
      continue;
    }
    const citations = result.citations ?? [];
    const traceSources = new Map(events.flatMap((event) => (event.sources ?? []).map((source) => [source.chunkId, source])));
    if (["budget_truncation", "final_reserve_guard"].some((reason) => guard.stops.has(reason))) {
      events.push({ stage: "budget_truncation", reason: "transport_budget" });
    }
    const spans = (sources) => evidence.map((span) => fullEvidenceCoverage(sources, [span], scope.commitSha));
    const seen = [];
    const trace = events.map((event) => {
      if (!event.sources) return event;
      seen.push(...event.sources);
      return { stage: event.stage, coverage: spans(seen), sources: event.sources.map(({ chunkId, indexedChunkId, path, startLine, endLine, commitSha }) =>
        ({ chunkId, indexedChunkId, path, startLine, endLine, commitSha })) };
    });
    const scores = scoreCitations(citations, evidence, scope.commitSha, (cite) => verifyIndexedExcerpt(cite, traceSources, indexed, sliceSource));
    const judgment = judgeAnswerStatus(evidence.length ? "answered" : "insufficient_context", result.status, citations, events);
    const outcome = evidence.length && judgment.outcome === "answered" && !scores.fullCoverage ? "incomplete_answer" : judgment.outcome;
    const safeAnswer = result.status === "answered" ? result.answer.replace(/(?:sk-[\w-]+|gh[pousr]_[\w-]+|github_pat_[\w-]+|(?:bearer|cookie)\s*[:=]?\s*\S+)/gi, "[redacted]") : undefined;
    const report = { id, status: result.status, outcome, answer: safeAnswer, scores, calls: guard.calls, trace, budget: guard.snapshot(), stops: [...guard.stops] };
    writeFileSync(`${latch}.${id}.json`, JSON.stringify(report, null, 2), { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify({ id, outcome, budget: report.budget }));
    if (guard.fatal) throw Error("Unverified accounting or provider failure");
  }
  if (!live) writeFileSync(`${latch}.dry-pass`, "passed\n", { flag: "wx", mode: 0o600 });
} catch {
  console.error(`Express regression stopped at ${stage}. No automatic retry.`);
  process.exitCode = 1;
} finally {
  globalThis.fetch = native;
  if (pool) await pool.end();
}