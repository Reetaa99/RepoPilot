import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST } from "../../src/app/api/session/route";
import { requireSession, sessionSeconds } from "../../src/lib/auth/session";
import { adminPassword, configureSession } from "../session-fixture";

vi.mock("server-only", () => ({}));

const origin = "https://repopilot.test";
const form = (action: string, password = "", from = origin) => new Request(`${origin}/api/session`, {
  method: "POST", headers: { Origin: from, Host: new URL(origin).host }, body: new URLSearchParams({ action, password }),
});
const access = (cookie: string) => requireSession(new Request(`${origin}/api/chat`, { headers: { cookie } }));

beforeEach(configureSession);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("accepts same-origin loopback forms when Next normalizes the URL hostname", async () => {
  const submit = (origin: string) => POST(new Request("http://localhost:3000/api/session", {
    method: "POST", headers: { Origin: origin, Host: "127.0.0.1:3000", "X-Forwarded-Host": "localhost:3000" },
    body: new URLSearchParams({ action: "login", password: adminPassword }),
  }));
  expect((await submit("http://127.0.0.1:3000")).headers.get("Location")).toBe("/");
  expect((await submit("http://localhost:3000")).status).toBe(403);
});

test("signs in with a secure cookie and never returns the password or secret", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const response = await POST(form("login", adminPassword));
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/");
  const cookie = response.headers.get("Set-Cookie")!;
  expect(cookie).toContain(`Max-Age=${sessionSeconds}; HttpOnly; SameSite=Strict; Secure`);
  expect(cookie).not.toContain(adminPassword);
  expect(cookie).not.toContain(process.env.SESSION_SECRET!);
  expect(await response.text()).toBe("");
  expect(access(cookie.split(";")[0])).toBeNull();
});

test("refuses wrong passwords, placeholder configuration, and cross-origin login/logout", async () => {
  const wrong = await POST(form("login", "wrong"));
  expect(wrong.headers.get("Location")).toBe("/login?error=1");
  expect(wrong.headers.has("Set-Cookie")).toBe(false);
  for (const action of ["login", "logout"]) {
    const crossOrigin = await POST(form(action, adminPassword, "https://another.test"));
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.has("Set-Cookie")).toBe(false);
  }
  vi.stubEnv("APP_ACCESS_PASSWORD", "YOUR_APP_ACCESS_PASSWORD");
  expect((await POST(form("login", "YOUR_APP_ACCESS_PASSWORD"))).headers.has("Set-Cookie")).toBe(false);
});

test("rejects expired, tampered, and rotated sessions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  const cookie = (await POST(form("login", adminPassword))).headers.get("Set-Cookie")!.split(";")[0];
  expect(access(cookie)).toBeNull();
  expect(access(cookie.slice(0, -1) + (cookie.endsWith("a") ? "b" : "a"))?.status).toBe(401);
  vi.setSystemTime(Date.now() + sessionSeconds * 1000 - 1000);
  expect(access(cookie)).toBeNull();
  vi.setSystemTime(Date.now() + 1000);
  expect(access(cookie)?.status).toBe(401);
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  vi.stubEnv("APP_ACCESS_PASSWORD", "rotated-test-password");
  expect(access(cookie)?.status).toBe(401);
  vi.stubEnv("APP_ACCESS_PASSWORD", adminPassword);
  vi.stubEnv("SESSION_SECRET", "rotated-test-only-secret-1234567890");
  expect(access(cookie)?.status).toBe(401);
});

test("signs out by clearing the cookie on the same path", async () => {
  const response = await POST(form("logout"));
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/login");
  const cookie = response.headers.get("Set-Cookie")!;
  expect(cookie).toContain("repopilot_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict");
  expect(access(cookie.split(";")[0])?.status).toBe(401);
});