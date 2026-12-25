const jsonContentType = /^application\/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?$/i;

function failure(status: 400 | 413 | 415, error: string) {
  return { ok: false, response: Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } }) } as const;
}

export async function readJson(request: Request, maxBytes: number) {
  if (!jsonContentType.test(request.headers.get("Content-Type")?.trim() ?? "")) {
    return failure(415, "Content-Type must be application/json with UTF-8 encoding.");
  }
  const body = await readText(request, maxBytes);
  if (!body.ok) return body;
  try {
    return { ok: true, value: JSON.parse(body.value) as unknown } as const;
  } catch {
    return failure(400, "Expected a JSON request body.");
  }
}

export async function readText(request: Request, maxBytes: number) {
  const tooLarge = () => failure(413, "Request body is too large.");
  const invalid = () => failure(400, "Expected a JSON request body.");
  const length = request.headers.get("Content-Length");
  if (length !== null && !/^\d+$/.test(length)) return invalid();
  if (length !== null && Number(length) > maxBytes) return tooLarge();
  if (!request.body) return invalid();

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  let done = false;
  try {
    reader = request.body.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        done = true;
        break;
      }
      size += next.value.byteLength;
      if (size > maxBytes) return tooLarge();
      text += decoder.decode(next.value, { stream: true });
    }
    return { ok: true, value: text + decoder.decode() } as const;
  } catch {
    return invalid();
  } finally {
    // Don't let an underlying stream delay the error response during cancellation.
    if (!done) void reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}