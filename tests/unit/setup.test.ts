import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { expect, test } from "vitest";

test("the example environment has no credentials and points at local PostgreSQL", () => {
  const template = new URL("../../.env.example", import.meta.url);
  const env = parseEnv(readFileSync(template, "utf8"));

  // Compare as a boolean so a leaked credential never appears in test output.
  const expected = {
    OPENAI_API_KEY: "YOUR_OPENAI_API_KEY",
    DATABASE_URL:
      "postgresql://repopilot:YOUR_LOCAL_POSTGRES_PASSWORD@localhost:5432/repopilot",
    GITHUB_TOKEN: "YOUR_GITHUB_TOKEN",
    APP_ACCESS_PASSWORD: "YOUR_APP_ACCESS_PASSWORD",
    SESSION_SECRET: "YOUR_SESSION_SECRET",
    POSTGRES_PASSWORD: "YOUR_LOCAL_POSTGRES_PASSWORD",
  };
  expect(
    Object.keys(env).length === Object.keys(expected).length &&
      Object.entries(expected).every(([key, value]) => env[key] === value),
    ".env.example must contain only the expected placeholders and local URL",
  ).toBe(true);
});