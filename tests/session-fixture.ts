import { vi } from "vitest";
import { createSession, sessionCookie } from "../src/lib/auth/session";

export const adminPassword = "unit-test-admin-password";

export function configureSession() {
  vi.stubEnv("APP_ACCESS_PASSWORD", adminPassword);
  vi.stubEnv("SESSION_SECRET", "unit-test-only-session-secret-123456789");
}

export function adminCookie() {
  return `${sessionCookie}=${createSession(adminPassword)}`;
}