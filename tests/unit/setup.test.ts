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
      "postgresql://repopilot_app:YOUR_APP_DB_PASSWORD@localhost:5432/repopilot",
    MIGRATION_DATABASE_URL: "postgresql://repopilot_migration:YOUR_MIGRATION_DB_PASSWORD@localhost:5432/repopilot",
    MCP_DATABASE_URL: "postgresql://repopilot_mcp:YOUR_MCP_DB_PASSWORD@localhost:5432/repopilot",
    GITHUB_TOKEN: "YOUR_GITHUB_TOKEN",
    APP_ACCESS_PASSWORD: "YOUR_APP_ACCESS_PASSWORD",
    SESSION_SECRET: "YOUR_SESSION_SECRET",
    REPOPILOT_DEPLOYMENT_MODE: "local",
    DEMO_REPOSITORY_ID: "",
    DEMO_COMMIT_SHA: "",
    DATABASE_POOL_MAX: "2",
    LOGIN_RATE_LIMIT: "5",
    LOGIN_RATE_WINDOW_SECONDS: "900",
    CHAT_RATE_LIMIT: "10",
    CHAT_RATE_WINDOW_SECONDS: "60",
    IMPORT_RATE_LIMIT: "3",
    IMPORT_RATE_WINDOW_SECONDS: "3600",
    CHAT_MAX_OUTPUT_TOKENS: "2000",
    POSTGRES_PASSWORD: "YOUR_LOCAL_POSTGRES_PASSWORD",
    APP_DB_PASSWORD: "YOUR_APP_DB_PASSWORD",
    MIGRATION_DB_PASSWORD: "YOUR_MIGRATION_DB_PASSWORD",
    MCP_DB_PASSWORD: "YOUR_MCP_DB_PASSWORD",
  };
  expect(
    Object.keys(env).length === Object.keys(expected).length &&
      Object.entries(expected).every(([key, value]) => env[key] === value),
    ".env.example must contain only the expected placeholders and local URL",
  ).toBe(true);
});