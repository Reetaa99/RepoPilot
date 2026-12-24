import "server-only";

import type { Pool } from "pg";
import { getPool } from "./pool";

export type RepositorySnapshot = {
  id: number; // GitHub's repository ID, not the database row ID.
  fullName: string;
  url: string;
  description: string | null;
  defaultBranch: string;
  commitSha: string;
};

export type StoredRepository = Omit<RepositorySnapshot, "id"> & { id: string; githubRepositoryId: string };

const columns = `id, github_repository_id AS "githubRepositoryId", full_name AS "fullName",
  url, description, default_branch AS "defaultBranch", commit_sha AS "commitSha"`;

export async function saveRepository(snapshot: RepositorySnapshot, pool: Pool = getPool()): Promise<StoredRepository> {
  try {
    const result = await pool.query<StoredRepository>(`
      INSERT INTO repositories (github_repository_id, full_name, url, description, default_branch, commit_sha)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (github_repository_id, commit_sha) DO UPDATE SET
        full_name = EXCLUDED.full_name, url = EXCLUDED.url,
        description = EXCLUDED.description, default_branch = EXCLUDED.default_branch
      RETURNING ${columns}
    `, [snapshot.id, snapshot.fullName, snapshot.url, snapshot.description, snapshot.defaultBranch, snapshot.commitSha]);
    return result.rows[0];
  } catch {
    throw new Error("Could not save the repository snapshot.");
  }
}

export async function getRepository(id: string, pool: Pool = getPool()): Promise<StoredRepository | null> {
  try {
    const result = await pool.query<StoredRepository>(`SELECT ${columns} FROM repositories WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  } catch {
    throw new Error("Could not read the repository snapshot.");
  }
}