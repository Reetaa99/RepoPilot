import { registerHooks } from "node:module";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import pg from "pg";

// Node runs the same TypeScript modules as Next, outside Next's resolver.
registerHooks({ resolve(specifier, context, next) {
  if (specifier === "server-only") return next("next/dist/compiled/server-only/empty.js", context);
  if (specifier.startsWith(".") && context.parentURL?.endsWith(".ts") && !specifier.endsWith(".ts")) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
} });

let pool;
try {
  const connectionString = process.env.MCP_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("Missing configuration");
  const url = new URL(connectionString);
  url.searchParams.set("options", `${url.searchParams.get("options") ?? ""} -c default_transaction_read_only=on`.trim());
  const { createRepoPilotMcpServer } = await import("../src/lib/tools/mcp-server.ts");
  pool = new pg.Pool({ connectionString: url.toString(), max: 4, connectionTimeoutMillis: 5_000, statement_timeout: 15_000 });
  pool.on("error", () => console.error("RepoPilot MCP database connection closed unexpectedly."));
  const handle = serveStdio(() => createRepoPilotMcpServer(pool), {
    onerror: () => console.error("RepoPilot MCP transport error."),
  });
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    try { await handle.close(); } finally { await pool.end(); }
  }
  const shutdown = () => { void close().catch(() => { process.exitCode = 1; }); };
  process.stdin.once("end", shutdown);
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
} catch {
  await pool?.end().catch(() => {});
  console.error("Could not start RepoPilot MCP. Check server-side configuration.");
  process.exitCode = 1;
}