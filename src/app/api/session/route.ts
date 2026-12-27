import { createSession, sessionCookie, sessionSeconds } from "../../../lib/auth/session";
import { readText } from "../../../lib/http/read-json";
import { limitRequest } from "../../../lib/http/rate-limit";
import { localOnly } from "../../../lib/deployment";

function redirect(location: string, token?: string, maxAge = 0) {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  if (token !== undefined) {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    headers.set("Set-Cookie", `${sessionCookie}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`);
  }
  return new Response(null, { status: 303, headers });
}

export async function POST(request: Request) {
  const disabled = localOnly();
  if (disabled) return disabled;
  const origin = request.headers.get("Origin");
  const host = request.headers.get("Host");
  // Next can normalize loopback hosts in request.url. Use the incoming Host,
  // not the normalized hostname or a client-supplied X-Forwarded-Host.
  if (!host || !origin || origin !== `${new URL(request.url).protocol}//${host.toLowerCase()}`) {
    return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  if (!/^application\/x-www-form-urlencoded(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(request.headers.get("Content-Type")?.trim() ?? "")) {
    return new Response(null, { status: 415, headers: { "Cache-Control": "no-store" } });
  }
  const body = await readText(request, 16 * 1024);
  if (!body.ok) return body.response;
  const form = new URLSearchParams(body.value);
  const action = form.get("action");
  if (action === "logout") return redirect("/login", "");
  if (action !== "login") return redirect("/login?error=1");
  const limited = limitRequest("login");
  if (limited) return limited;
  const password = form.get("password");
  const token = password && createSession(password);
  return token ? redirect("/", token, sessionSeconds) : redirect("/login?error=1");
}