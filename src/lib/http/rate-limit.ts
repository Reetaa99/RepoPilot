import "server-only";

const policies = {
  login: { prefix: "LOGIN", limit: 5, seconds: 900 },
  chat: { prefix: "CHAT", limit: 10, seconds: 60 },
  import: { prefix: "IMPORT", limit: 3, seconds: 3600 },
} as const;

type Operation = keyof typeof policies;
type Window = { used: number; expiresAt: number };
// Exactly one slot per operation: no IP, cookie, or other user-controlled keys.
const windows: Partial<Record<Operation, Window>> = {};

export function positiveIntegerEnv(name: string, fallback: number, max: number) {
  const raw = process.env[name];
  const value = Number(raw);
  return raw && /^\d+$/.test(raw) && Number.isSafeInteger(value) && value > 0 && value <= max ? value : fallback;
}

export function limitRequest(operation: Operation) {
  const { prefix, limit, seconds } = policies[operation];
  const max = positiveIntegerEnv(`${prefix}_RATE_LIMIT`, limit, 1_000_000);
  const windowMs = positiveIntegerEnv(`${prefix}_RATE_WINDOW_SECONDS`, seconds, 31_536_000) * 1000;
  const now = Date.now();
  let window = windows[operation];
  if (!window || now >= window.expiresAt) {
    window = windows[operation] = { used: 0, expiresAt: now + windowMs };
  }
  // Check and increment synchronously, before any upstream await.
  if (window.used >= max) {
    return Response.json({ error: "Too many requests. Try again later." }, {
      status: 429,
      headers: { "Retry-After": String(Math.ceil((window.expiresAt - now) / 1000)), "Cache-Control": "no-store" },
    });
  }
  window.used++;
  return null;
}