import { z } from "zod";
import { requireSession } from "../../../lib/auth/session";
import { storeCodeChunks } from "../../../lib/db/code-chunks";
import { getPool } from "../../../lib/db/pool";
import { saveRepository } from "../../../lib/db/repositories";
import { createRepositoryBlobReader, GitHubImportError, githubRepositoryUrlSchema, importRepositoryWithFiles } from "../../../lib/github/import-repository";
import { readJson } from "../../../lib/http/read-json";
import { limitRequest } from "../../../lib/http/rate-limit";
import { chunkSourceFile, type SourceChunk } from "../../../lib/indexing/chunking";
import { MAX_FILE_BYTES, shouldIndexFile } from "../../../lib/indexing/filters";
import type { ImportEvent, Snapshot } from "../../../lib/workspace/types";
import { localOnly } from "../../../lib/deployment";
import { expressShowcase, findLocalShowcase, localShowcase } from "../../../lib/supported-repository";

async function snapshots(target?: NonNullable<ReturnType<typeof findLocalShowcase>>, id?: string) {
  const targets = target ? [target] : [localShowcase, expressShowcase];
  const pair = targets.length === 1 ? "r.url = $1 AND r.commit_sha = $2" :
    "(r.url, r.commit_sha) IN (SELECT * FROM unnest($1::text[], $2::text[]))";
  const { rows } = await getPool().query<Snapshot>(`
    SELECT r.id, r.full_name AS "fullName", r.commit_sha AS "commitSha", count(c.id)::int AS chunks
    FROM repositories r LEFT JOIN code_chunks c ON c.repository_id = r.id
    WHERE ${pair} AND ($3::bigint IS NULL OR r.id = $3)
    GROUP BY r.id ORDER BY r.created_at DESC, r.id DESC LIMIT 20
  `, [target?.url ?? targets.map((item) => item.url), target?.commitSha ?? targets.map((item) => item.commitSha), id ?? null]);
  return rows;
}

const headers = { "Cache-Control": "no-store" };
function databaseUnavailable() {
  return Response.json({ error: "Snapshot storage is unavailable. Check that PostgreSQL is running and migrations have been applied." }, { status: 503, headers });
}
export async function GET(request: Request) {
  const disabled = localOnly();
  if (disabled) return disabled;
  const denied = requireSession(request);
  if (denied) return denied;
  try {
    return Response.json({ snapshots: await snapshots() }, { headers });
  } catch {
    return databaseUnavailable();
  }
}

let importing = false;
const bodySchema = z.strictObject({ url: z.string().trim().pipe(githubRepositoryUrlSchema) });
const unsupportedRepository = "Only the pinned Axios and Express showcases can be imported.";
const unexpectedScope = "The source no longer matches the evaluated scope. No embeddings were requested.";
const importErrors = {
  invalid_url: unsupportedRepository,
  not_public: "Only public repositories can be imported.",
  api_error: "GitHub could not complete the request.",
  rate_limited: "GitHub rate limit reached. Try again later.",
  tree_truncated: "GitHub returned an incomplete file list.",
} as const;

export async function POST(request: Request) {
  const disabled = localOnly();
  if (disabled) return disabled;
  const denied = requireSession(request);
  if (denied) return denied;
  const json = await readJson(request, 1024);
  if (!json.ok) return json.response;
  const body = bodySchema.safeParse(json.value);
  if (!body.success) return Response.json({ error: unsupportedRepository }, { status: 400, headers });
  const target = findLocalShowcase(body.data.url);
  if (!target) return Response.json({ error: unsupportedRepository }, { status: 400, headers });
  if (importing) return Response.json({ error: "An import is already running. Try again shortly." }, { status: 409, headers });
  const limited = limitRequest("import");
  if (limited) return limited;
  importing = true;
  let existing: Snapshot | undefined;
  try {
    [existing] = await snapshots(target);
  } catch {
    importing = false;
    return databaseUnavailable();
  }
  const encoder = new TextEncoder();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const stopped = () => cancelled || request.signal.aborted;
      const send = (event: ImportEvent) => {
        if (!stopped()) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };
      try {
        if (existing) {
          if (existing.chunks === target.chunks) {
            send({ type: "complete", snapshot: existing, inserted: 0, reused: existing.chunks, failed: 0 });
          } else {
            send({ type: "error", message: `This repository already has a saved snapshot with ${existing.chunks} of ${target.chunks} expected chunks. Review it before retrying; no files were read or embeddings requested.` });
          }
          return;
        }
        send({ type: "stage", stage: "discovering" });
        const repo = await importRepositoryWithFiles(body.data.url);
        const files = repo.files.filter(({ path, sizeBytes }) =>
          (path === "index.js" || path.startsWith("lib/")) && shouldIndexFile(path, sizeBytes));
        if (files.length !== target.files) {
          send({ type: "error", message: unexpectedScope });
          return;
        }
        const readBlob = createRepositoryBlobReader(repo.url);
        const chunks: SourceChunk[] = [];
        send({ type: "stage", stage: "reading", completed: 0, total: files.length });
        for (let i = 0; i < files.length; i += 6) {
          if (stopped()) return;
          const batch = files.slice(i, i + 6);
          const settled = await Promise.allSettled(batch.map(async (file) => {
            const bytes = await readBlob(file.blobSha, MAX_FILE_BYTES);
            return bytes ? chunkSourceFile(file.path, bytes) : [];
          }));
          for (const result of settled) {
            if (result.status === "rejected") throw result.reason;
            chunks.push(...result.value);
          }
          send({ type: "stage", stage: "reading", completed: i + batch.length, total: files.length });
        }
        if (stopped()) return;
        const bytes = chunks.reduce((sum, { content }) => sum + Buffer.byteLength(content, "utf8"), 0);
        if (chunks.length !== target.chunks || bytes !== target.bytes || new Set(chunks.map(({ path }) => path)).size !== target.files) {
          send({ type: "error", message: unexpectedScope });
          return;
        }
        send({ type: "stage", stage: "embedding", total: chunks.length });
        const stored = await saveRepository(repo);
        const result = await storeCodeChunks(stored.id, chunks);
        const [snapshot] = await snapshots(target, stored.id);
        if (!snapshot) throw new Error("Missing snapshot");
        send({ type: "complete", snapshot, inserted: result.inserted, reused: result.duplicates, failed: result.failures.length });
      } catch (error) {
        send({ type: "error", message: (error instanceof GitHubImportError && Object.hasOwn(importErrors, error.code)
          ? importErrors[error.code] : "Import failed. Try again later.") });
      } finally {
        importing = false;
        if (!cancelled) controller.close();
      }
    },
    cancel() { cancelled = true; },
  });
  return new Response(stream, { headers: { ...headers, "Content-Type": "application/x-ndjson; charset=utf-8" } });
}