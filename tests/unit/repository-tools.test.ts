import type { Pool } from "pg";
import { expect, test, vi } from "vitest";
import { executeRepositoryTool } from "../../src/lib/tools/repository-tools";

vi.mock("server-only", () => ({}));
const scope = { repositoryId: "1", commitSha: "ab".repeat(20) };
const range = { ...scope, path: "src/pickup.cs", startLine: 11, endLine: 13 };

test.each([
  ["search_code", { ...scope, repositoryId: "9223372036854775808", query: "pickup" }],
  ["search_code", { ...scope, commitSha: "main", query: "pickup" }],
  ["search_code", { ...scope, query: "  " }],
  ["search_code", { ...scope, query: "pickup", limit: 100 }],
  ["read_file", { ...range, path: "../secret" }],
  ["read_file", { ...range, path: "https://example.test/file" }],
  ["read_file", { ...range, path: "/absolute/file" }],
  ["read_file", { ...range, path: "src\\secret" }],
  ["read_file", { ...range, endLine: 91 }],
  ["read_file", { ...range, endLine: 10 }],
])("rejects invalid %s input before accessing PostgreSQL", async (name, input) => {
  const query = vi.fn();
  expect(await executeRepositoryTool(name, input, { query } as unknown as Pool)).toEqual({ ok: false, error: "invalid_input" });
  expect(query).not.toHaveBeenCalled();
});

test("stitches overlapping chunks without emitting extra source or changing line endings", async () => {
  const query = vi.fn().mockResolvedValueOnce({ rows: [scope] }).mockResolvedValueOnce({ rows: [
    { id: "4", path: range.path, commitSha: scope.commitSha, start_line: 10, end_line: 12, content: "hidden\r\nline 11\r\nline 12" },
    { id: "5", path: range.path, commitSha: scope.commitSha, start_line: 12, end_line: 14, content: "line 12\nline 13\nhidden" },
  ] });
  expect(await executeRepositoryTool("read_file", range, { query } as unknown as Pool)).toMatchObject({ ok: true, chunks: [
    { id: "4", start_line: 11, end_line: 12, content: "line 11\r\nline 12" },
    { id: "5", start_line: 13, end_line: 13, content: "line 13" },
  ] });
  expect(query.mock.calls[1][1]).toEqual([scope.repositoryId, scope.commitSha, range.path, 11, 13]);
});