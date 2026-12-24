import { z } from "zod";
import { answerRepository } from "../../../lib/ai/answer-repository";

export const runtime = "nodejs";

const input = z.strictObject({
  repositoryId: z.string().regex(/^[1-9][0-9]{0,18}$/).refine((id) => id.length < 19 || id <= "9223372036854775807"),
  commitSha: z.string().regex(/^[0-9a-f]{40}$/),
  question: z.string().trim().min(1).max(2_000).refine((q) => !q.includes("\0")),
});

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected a JSON request body." }, 400);
  }
  const parsed = input.safeParse(body);
  if (!parsed.success) return json({ error: "Provide a repositoryId, commitSha, and question." }, 400);

  const { question, ...scope } = parsed.data;
  try {
    const result = await answerRepository(scope, question);
    if (result.status === "unavailable") return json({ error: "Answer generation unavailable." }, 502);
    return json(result);
  } catch {
    return json({ error: "Could not retrieve repository context." }, 503);
  }
}