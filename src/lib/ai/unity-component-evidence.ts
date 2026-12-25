import "server-only";

import type { Pool } from "pg";
import { getPool } from "../db/pool";
import type { SearchChunk, SearchScope } from "../retrieval/search-types";
import { sourceLines } from "../retrieval/source-lines";

export async function verifyUnityComponent(
  scope: SearchScope, path: string, line: number, excerpt: string, name: string, type: string, pool?: Pool,
) {
  try {
    const { rows } = await (pool ?? getPool()).query<SearchChunk>(`
      SELECT c.start_line, c.end_line, c.content
      FROM code_chunks c JOIN repositories r ON r.id = c.repository_id
      WHERE r.id = $1 AND r.commit_sha = $2 AND c.path = $3
      ORDER BY c.start_line, c.id LIMIT 513
    `, [scope.repositoryId, scope.commitSha, path]);
    if (rows.length > 512) return false;
    const lines = new Map<number, string>();
    for (const row of rows) {
      const source = sourceLines(row);
      if (!source) return false;
      for (const [offset, text] of source.lines.entries()) {
        const n = row.start_line + offset;
        if (lines.has(n) && lines.get(n) !== text) return false;
        lines.set(n, text);
      }
    }
    if (lines.get(line) !== excerpt) return false;
    // Walk back through contiguous source only; never infer across an index gap.
    let header = line;
    while (lines.has(header) && !lines.get(header)!.startsWith("---")) header--;
    const componentId = /^--- !u!\d+ &(-?\d+)$/.exec(lines.get(header) ?? "")?.[1];
    const actualType = /^([A-Za-z0-9]+):$/.exec(lines.get(header + 1) ?? "")?.[1]?.toLowerCase();
    if (!componentId || !actualType || (type.toLowerCase() === "collider"
      ? !/^[a-z]+collider(?:2d)?$/.test(actualType) : actualType !== type.toLowerCase())) return false;
    let ownerId: string | undefined;
    for (let n = header + 2; n <= line; n++) {
      const owner = /^  m_GameObject: \{fileID: (-?\d+)\}$/.exec(lines.get(n) ?? "")?.[1];
      if (owner !== undefined) {
        if (ownerId !== undefined) return false;
        ownerId = owner;
      }
    }
    if (!ownerId || ownerId === "0") return false;
    let matches = 0, links = 0;
    for (const [n, text] of lines) {
      const id = /^--- !u!1 &(-?\d+)$/.exec(text)?.[1];
      if (!id || lines.get(n + 1) !== "GameObject:") continue;
      let named = false, linked = false;
      for (let i = n + 2; lines.has(i) && !lines.get(i)!.startsWith("---"); i++) {
        const field = lines.get(i)!;
        if (field.startsWith("  m_Name: ")) named = field.slice(10).trim().toLowerCase() === name.toLowerCase();
        if (field === `  - component: {fileID: ${componentId}}`) linked = true;
      }
      if (named) matches++;
      if (named && linked && id === ownerId) links++;
    }
    return matches === 1 && links === 1;
  } catch {
    return false;
  }
}