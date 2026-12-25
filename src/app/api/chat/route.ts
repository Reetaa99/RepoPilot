import { z } from "zod";
import { answerRepository } from "../../../lib/ai/answer-repository";
import { requireSession } from "../../../lib/auth/session";
import { readJson } from "../../../lib/http/read-json";
import { limitRequest } from "../../../lib/http/rate-limit";
import { snapshotFields } from "../../../lib/tools/schemas";
import { localOnly } from "../../../lib/deployment";

const input = z.strictObject({
  ...snapshotFields,
  question: z.string().trim().min(1).max(2_000).refine((q) => !q.includes("\0")),
});

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const disabled = localOnly();
  if (disabled) return disabled;
  const denied = requireSession(request);
  if (denied) return denied;
  // Leave room for a 2,000-character question even with JSON Unicode escapes.
  const body = await readJson(request, 16 * 1024);
  if (!body.ok) return body.response;
  const parsed = input.safeParse(body.value);
  if (!parsed.success) return json({ error: "Provide a repositoryId, commitSha, and question." }, 400);
  const limited = limitRequest("chat");
  if (limited) return limited;

  const { question, ...scope } = parsed.data;
  try {
    const result = await answerRepository(scope, question);
    if (result.status === "unavailable") return json({ error: "Answer generation unavailable." }, 502);
    return json(result);
  } catch {
    return json({ error: "Could not retrieve repository context." }, 503);
  }
}