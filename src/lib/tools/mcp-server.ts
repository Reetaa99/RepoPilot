import "server-only";

import { McpServer } from "@modelcontextprotocol/server";
import type { Pool } from "pg";
import { executeRepositoryTool, type ToolResult } from "./repository-tools";
import { scopedReadInput, scopedSearchInput, toolDescriptions } from "./schemas";

function toolResponse(result: ToolResult) {
  return { isError: !result.ok, content: [{ type: "text" as const, text: JSON.stringify(result) }] };
}

export function createRepoPilotMcpServer(pool?: Pool) {
  const server = new McpServer({ name: "repopilot", version: "0.1.0" }, { capabilities: { tools: {} } });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
  server.registerTool("search_code", {
    description: toolDescriptions.search_code, inputSchema: scopedSearchInput, annotations,
  }, async (input) => toolResponse(await executeRepositoryTool("search_code", input, pool)));
  server.registerTool("read_file", {
    description: toolDescriptions.read_file, inputSchema: scopedReadInput, annotations,
  }, async (input) => toolResponse(await executeRepositoryTool("read_file", input, pool)));
  return server;
}