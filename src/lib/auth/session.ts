import "server-only";

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const sessionCookie = "repopilot_session";
export const sessionSeconds = 8 * 60 * 60;

function config() {
  const password = process.env.APP_ACCESS_PASSWORD;
  const secret = process.env.SESSION_SECRET;
  return password && password !== "YOUR_APP_ACCESS_PASSWORD" && secret &&
    secret !== "YOUR_SESSION_SECRET" && Buffer.byteLength(secret) >= 32 ? { password, secret } : null;
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function signature(payload: string, settings: NonNullable<ReturnType<typeof config>>) {
  return createHmac("sha256", settings.secret).update("repopilot-session-v1\0")
    .update(digest(settings.password)).update(payload).digest("base64url");
}

export function createSession(password: string) {
  const settings = config();
  if (!settings || !timingSafeEqual(digest(password), digest(settings.password))) return null;
  const payload = `${Math.floor(Date.now() / 1000) + sessionSeconds}.${randomBytes(16).toString("base64url")}`;
  return `${payload}.${signature(payload, settings)}`;
}

export function validSession(token?: string) {
  const settings = config();
  if (!settings || !token || token.length > 85) return false;
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match || Number(match[1]) <= Math.floor(Date.now() / 1000)) return false;
  return timingSafeEqual(Buffer.from(match[3]), Buffer.from(signature(`${match[1]}.${match[2]}`, settings)));
}

export function requireSession(request: Request) {
  const values = request.headers.get("cookie")?.split(";").map((part) => part.trim())
    .filter((part) => part.startsWith(`${sessionCookie}=`));
  if (values?.length === 1 && validSession(values[0].slice(sessionCookie.length + 1))) return null;
  return Response.json({ error: "Sign in required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
}