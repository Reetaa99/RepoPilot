import "server-only";

import type { Pool } from "pg";
import { getPool } from "../db/pool";
import type { SearchChunk, SearchScope } from "./search-types";

// Keep the original lexemes as well: PickUp must still match "pickups", and
// a query for PlayerController should prefer that name over its split parts.
function splitIdentifiers(sql: string) {
  return String.raw`regexp_replace(regexp_replace(regexp_replace(${sql},
    '([[:upper:]])([[:upper:]][[:lower:]])', '\1 \2', 'g'),
    '([[:lower:]0-9])([[:upper:]])', '\1 \2', 'g'),
    '[._]+', ' ', 'g')`;
}

export async function keywordSearch(scope: SearchScope, query: string, db?: Pick<Pool, "query">,
  options?: { limit: number; repositoryUrl: string }): Promise<SearchChunk[]> {
  const text = query.trim();
  if (!text) return [];
  const identifier = /^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*$/u.test(text) ? text : null;

  try {
    const { rows } = await (db ?? getPool()).query<SearchChunk>(`
      WITH search_query AS (
        SELECT string_agg(DISTINCT quote_literal(lexeme), ' | ')::tsquery AS terms,
          array_agg(DISTINCT lexeme) AS lexemes,
          plainto_tsquery('simple', $4) AS exact
        FROM unnest(tsvector_to_array(to_tsvector('english', $3) ||
          to_tsvector('english', ${splitIdentifiers("$3")}))) AS t(lexeme)
      )
      SELECT c.id, c.path, c.start_line, c.end_line, r.commit_sha AS "commitSha", c.content
      FROM code_chunks AS c
      JOIN repositories AS r ON r.id = c.repository_id
      CROSS JOIN search_query AS q
      CROSS JOIN LATERAL (SELECT translate(c.path, '/._-', '    ') AS path_words) AS p
      CROSS JOIN LATERAL (SELECT
        setweight(to_tsvector('english', c.content) || to_tsvector('english', ${splitIdentifiers("c.content")}), 'A') ||
        setweight(to_tsvector('english', p.path_words) || to_tsvector('english', ${splitIdentifiers("p.path_words")}), 'B') AS document,
        to_tsvector('simple', c.content) || to_tsvector('simple', translate(c.content, '.', ' ')) AS exact_content,
        to_tsvector('simple', c.path) || to_tsvector('simple', p.path_words) AS exact_path
      ) AS d
      WHERE c.repository_id = $1 AND r.commit_sha = $2
        ${options ? "AND r.url = $6" : ""}
        AND (d.document @@ q.terms OR d.exact_content @@ q.exact OR d.exact_path @@ q.exact)
      ORDER BY (CASE WHEN d.exact_content @@ q.exact THEN 2
                     WHEN d.exact_path @@ q.exact THEN 1 ELSE 0 END) DESC,
        -- Repetition must not outrank wider query coverage. For questions,
        -- prefer source over serialized assets when coverage is equal.
        (SELECT count(*) FROM unnest(q.lexemes) AS term(lexeme)
          WHERE term.lexeme = ANY(tsvector_to_array(d.document))) DESC,
        ($5::boolean AND c.path ~* '[.](cs|[cm]?[jt]sx?|py|java|kt|go|rs|c|cc|cpp|h|hpp|swift|rb|php|lua|gd)$') DESC,
        ts_rank_cd(d.document, q.terms, 32) DESC NULLS LAST, c.id ASC
      LIMIT ${options ? "$7" : "20"}
    `, [scope.repositoryId, scope.commitSha, text, identifier, text.endsWith("?"),
      ...(options ? [options.repositoryUrl, options.limit] : [])]);
    return rows;
  } catch {
    throw new Error("Could not complete keyword search.");
  }
}