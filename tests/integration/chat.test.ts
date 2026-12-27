import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { adminCookie, configureSession } from "../session-fixture";
import { applyMigrations } from "../../scripts/migrations.mjs";
import { POST } from "../../src/app/api/chat/route";
import { EMBEDDING_MODEL } from "../../src/lib/ai/embeddings";
import { saveRepository } from "../../src/lib/db/repositories";

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/db/pool", () => ({ getPool: () => pool }));

const schema = `stage_e_test_${randomUUID().replaceAll("-", "")}`;
const commitSha = "a".repeat(40);
const alternateSha = "b".repeat(40);
const snapshot = { id: 210, fullName: "fixture/repo", url: "https://github.com/fixture/repo", description: null, defaultBranch: "main", commitSha };
const question = "How are pickups collected?";
const path = "Assets/Scripts/PlayerController.cs";
const excerpt = '    if (other.CompareTag("PickUp"))\n    {\n        other.gameObject.SetActive(false);';
const embedding = [1, ...Array<number>(1535).fill(0)];
const mockFetch = vi.fn<typeof fetch>();
let admin: Pool | undefined;
let pool: Pool;
let schemaCreated = false;
let repositoryId: string;
let chunkId: string;
let manifestId: string;

beforeAll(async () => {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(connectionString).hostname)) {
    throw new Error("Integration tests require a disposable local TEST_DATABASE_URL.");
  }
  admin = new Pool({ connectionString, connectionTimeoutMillis: 5_000 });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    schemaCreated = true;
    pool = new Pool({ connectionString, options: `-c search_path=${schema},public`, connectionTimeoutMillis: 5_000 });
    await applyMigrations(pool);
    repositoryId = (await saveRepository(snapshot, pool)).id;
    const other = await saveRepository({ ...snapshot, commitSha: alternateSha }, pool);
    const sql = `INSERT INTO code_chunks (repository_id, path, start_line, end_line, content, content_hash, embedding)
      VALUES ($1, $2, 50, 55, $3, $4, $5::public.vector) RETURNING id`;
    const content = `    void OnTriggerEnter(Collider other)\n    {\n${excerpt}\n    }`;
    chunkId = (await pool.query<{ id: string }>(sql, [repositoryId, path, content, "a".repeat(64), JSON.stringify(embedding)])).rows[0].id;
    manifestId = (await pool.query<{ id: string }>(sql, [repositoryId, "Packages/manifest.json",
      '{\n  "dependencies": {\n    "com.unity.collab-proxy": "2.13.6"\n  }\n}\n\n', "b".repeat(64), JSON.stringify(embedding)])).rows[0].id;
    await pool.query(sql, [other.id, "OtherCommit.cs", content, "a".repeat(64), JSON.stringify(embedding)]);
  } catch {
    throw new Error("Chat integration setup failed. Check local PostgreSQL and migration permissions.");
  }
});

afterAll(async () => {
  try {
    await pool?.end();
    if (schemaCreated) await admin?.query(`DROP SCHEMA ${schema} CASCADE`);
  } finally {
    await admin?.end();
  }
});

beforeEach(() => {
  configureSession();
  mockFetch.mockReset().mockRejectedValue(new Error("Unexpected HTTP request"));
  vi.stubGlobal("fetch", mockFetch);
  vi.stubEnv("OPENAI_API_KEY", "fixture-only");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const embeddingResponse = () => Response.json({ model: EMBEDDING_MODEL, data: [{ index: 0, embedding }] });
const request = (body: unknown) => new Request("http://localhost/api/chat", {
  method: "POST", headers: { "Content-Type": "application/json", cookie: adminCookie() }, body: JSON.stringify(body),
});

test("queries PostgreSQL through Stage D and returns only commit-pinned verified citations", async () => {
  mockFetch.mockResolvedValueOnce(embeddingResponse()).mockResolvedValueOnce(Response.json({
    object: "response", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({
      status: "answered", requiredFacts: ["Pickup behavior"], claims: [{ factIndex: 0, explanation: "The trigger deactivates objects tagged PickUp.", serialized: null, evidence: [{ chunkId, startLine: 52, endLine: 54 }] }],
    }) }] }],
  }));
  const response = await POST(request({ repositoryId, commitSha, question }));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ status: "answered", answer: "The trigger deactivates objects tagged PickUp. [1]",
    citations: [{ id: 1, chunkId, path, startLine: 52, endLine: 54, commitSha, excerpt }], vectorStatus: "ok" });
  expect(mockFetch.mock.calls.map(([url]) => String(url))).toEqual(["https://api.openai.com/v1/embeddings", "https://api.openai.com/v1/responses"]);
  const body = JSON.parse(String(mockFetch.mock.calls[1][1]?.body));
  expect(JSON.parse(body.input[0].content).sources).toContainEqual(expect.objectContaining({ chunkId, path, startLine: 50, endLine: 55 }));
  expect(body.input[0].content).not.toContain("OtherCommit.cs");
});

test("abstains on cloud save when the model cites only package metadata", async () => {
  mockFetch.mockResolvedValueOnce(embeddingResponse()).mockResolvedValueOnce(Response.json({
    object: "response", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({
      status: "answered", requiredFacts: ["Cloud save implementation"], claims: [{ factIndex: 0, explanation: "The dependency implements cloud save synchronization.", serialized: null,
        evidence: [{ chunkId: manifestId, startLine: 52, endLine: 52 }] }],
    }) }] }],
  }));
  const response = await POST(request({ repositoryId, commitSha, question: "Does this project implement cloud save synchronization?" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: "insufficient_context", citations: [] });
  expect(JSON.parse(JSON.parse(String(mockFetch.mock.calls[1][1]?.body)).input[0].content).sources)
    .toContainEqual(expect.objectContaining({ chunkId: manifestId, path: "Packages/manifest.json" }));
});

test("does not send another commit's source to the model", async () => {
  mockFetch.mockResolvedValueOnce(embeddingResponse());
  const response = await POST(request({ repositoryId, commitSha: alternateSha, question }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: "insufficient_context", citations: [] });
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

test("rejects a scoped Responses read_file call for lines already supplied and keeps the initial citation", async () => {
  mockFetch.mockResolvedValueOnce(embeddingResponse()).mockResolvedValueOnce(Response.json({
    object: "response", status: "completed", output: [{ type: "function_call", call_id: "call_read",
      name: "read_file", arguments: JSON.stringify({ path, startLine: 52, endLine: 54 }) }],
  })).mockResolvedValueOnce(Response.json({ object: "response", status: "completed", output: [{
    type: "message", content: [{ type: "output_text", text: JSON.stringify({ status: "answered", requiredFacts: ["Pickup behavior"], claims: [{
      factIndex: 0, explanation: "The trigger deactivates the pickup.", serialized: null, evidence: [{ chunkId, startLine: 52, endLine: 54 }],
    }] }) }],
  }] }));
  const response = await POST(request({ repositoryId, commitSha, question }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: "answered", citations: [{ chunkId, path, startLine: 52, endLine: 54, commitSha, excerpt }] });
  const followup = JSON.parse(String(mockFetch.mock.calls[2][1]?.body));
  expect(followup.store).toBe(false);
  expect(followup.input.at(-1)).toMatchObject({ type: "function_call_output", call_id: "call_read" });
  expect(JSON.parse(followup.input.at(-1).output)).toEqual({ ok: false, error: "source_already_supplied", uncovered: [] });
});

test("search_code reports no new evidence when the initial hybrid hits exhaust the snapshot", async () => {
  mockFetch.mockResolvedValueOnce(embeddingResponse()).mockResolvedValueOnce(Response.json({
    object: "response", status: "completed", output: [{ type: "function_call", call_id: "call_search",
      name: "search_code", arguments: JSON.stringify({ query: "SetActive" }) }],
  })).mockResolvedValueOnce(embeddingResponse()).mockResolvedValueOnce(Response.json({
    object: "response", status: "completed", output: [{ type: "message", content: [{ type: "output_text",
      text: JSON.stringify({ status: "insufficient_context", requiredFacts: [], claims: [] }) }] }],
  }));
  expect((await POST(request({ repositoryId, commitSha, question }))).status).toBe(200);
  const followup = JSON.parse(String(mockFetch.mock.calls[3][1]?.body));
  const output = followup.input.at(-1);
  expect(output).toMatchObject({ type: "function_call_output", call_id: "call_search" });
  expect(JSON.parse(followup.input[0].content).sources).toEqual(expect.arrayContaining([
    expect.objectContaining({ chunkId, path, code: expect.stringContaining("SetActive(false)") }),
  ]));
  expect(JSON.parse(output.output)).toEqual({ ok: true, vectorStatus: "ok", status: "no_new_evidence", sources: [] });
  expect(JSON.stringify(followup.input)).not.toContain("OtherCommit.cs");
  expect(mockFetch).toHaveBeenCalledTimes(4);
});

test("connects over MCP stdio and runs both tools against the isolated PostgreSQL snapshot", async () => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set("options", `-c search_path=${schema},public`);
  const client = new Client({ name: "repopilot-test", version: "0.1.0" });
  const transport = new StdioClientTransport({ command: process.execPath, args: ["scripts/mcp.mjs"],
    env: { MCP_DATABASE_URL: url.toString(), OPENAI_API_KEY: "" }, stderr: "pipe" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(["read_file", "search_code"]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true);
    async function call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      const content = Array.isArray(result.content) ? result.content[0] : undefined;
      if (content?.type !== "text") throw new Error("Expected an MCP text result");
      return { isError: result.isError, value: JSON.parse(content.text) };
    }
    const scope = { repositoryId, commitSha };
    const read = { ...scope, path, startLine: 52, endLine: 54 };
    expect(await call("read_file", read)).toMatchObject({ isError: false, value: { ok: true, commitSha,
      chunks: [{ id: chunkId, path, start_line: 52, end_line: 54, content: excerpt }] } });
    expect(await call("search_code", { ...scope, query: "SetActive" })).toMatchObject({ isError: false, value: { ok: true,
      chunks: [{ id: chunkId, path, commitSha }] } });
    expect(await call("read_file", { ...read, commitSha: alternateSha })).toMatchObject({ isError: true,
      value: { error: "snapshot_not_found" } });
    expect(await call("read_file", { ...read, endLine: 56 })).toMatchObject({ isError: true,
      value: { error: "range_not_indexed" } });
    expect(await call("read_file", { ...read, startLine: 54, endLine: 52 })).toMatchObject({ isError: true,
      value: { error: "invalid_input" } });
    const invalid = await client.callTool({ name: "read_file", arguments: { ...read, path: "../secret" } });
    expect(invalid.isError).toBe(true);
  } finally {
    await client.close();
  }
});

test("rejects invalid input without making OpenAI requests", async () => {
  const response = await POST(request({ repositoryId: "9223372036854775808", commitSha, question }));
  expect(response.status).toBe(400);
  expect(mockFetch).not.toHaveBeenCalled();
});