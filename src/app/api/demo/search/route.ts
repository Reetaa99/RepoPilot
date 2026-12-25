import { z } from "zod";
import { getPool } from "../../../../lib/db/pool";
import { demoQueryLimit, pinnedSourceLink, type DemoHit } from "../../../../lib/demo-content";
import { demoScope, deploymentMode } from "../../../../lib/deployment";
import { readJson } from "../../../../lib/http/read-json";
import { keywordSearch } from "../../../../lib/retrieval/keyword-search";
import { sliceSource } from "../../../../lib/retrieval/source-lines";
import { allowedRepositoryUrl } from "../../../../lib/supported-repository";
import { readInput } from "../../../../lib/tools/schemas";

const input = z.strictObject({ query: z.string().trim().min(1).max(demoQueryLimit).refine((q) => !q.includes("\0")) });
const limit = 5;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  if (deploymentMode() !== "hosted-demo") return json({ error: "Not found." }, 404);
  const scope = demoScope();
  const unavailable = () => json({ error: "Demo search is unavailable. Try again later." }, 503);
  if (!scope) return unavailable();
  if (new URL(request.url).search) return json({ error: "Submit only a search query in the request body." }, 400);
  const body = await readJson(request, 2_048);
  if (!body.ok) return body.response;
  const parsed = input.safeParse(body.value);
  if (!parsed.success) return json({ error: `Enter a query of 1–${demoQueryLimit} characters.` }, 400);

  try {
    const client = await getPool().connect();
    let destroy = true;
    try {
      await client.query("BEGIN READ ONLY");
      // Transaction-local settings also work through a transaction-mode pooler.
      await client.query("SET LOCAL statement_timeout = '3s'; SET LOCAL search_path = public");
      const chunks = await keywordSearch(scope, parsed.data.query, client, { limit, repositoryUrl: allowedRepositoryUrl });
      await client.query("ROLLBACK");
      destroy = false;
      const results: DemoHit[] = [];
      for (const chunk of chunks.slice(0, limit)) {
        const range = readInput.safeParse({ path: chunk.path, startLine: chunk.start_line, endLine: chunk.end_line });
        if (!range.success || chunk.commitSha !== scope.commitSha || chunk.end_line - chunk.start_line >= 80) continue;
        const { path, startLine, endLine } = range.data;
        const excerpt = sliceSource(chunk, startLine, endLine);
        // Don't truncate excerpts in the middle of a line or return oversized results.
        if (excerpt === null || Buffer.byteLength(excerpt, "utf8") > 8_192) continue;
        results.push({ path, startLine, endLine, excerpt, href: pinnedSourceLink(scope.commitSha, path, startLine, endLine) });
      }
      return json({ results });
    } finally {
      // Discard unfinished transactions (including client-side query timeouts).
      client.release(destroy);
    }
  } catch {
    return unavailable();
  }
}