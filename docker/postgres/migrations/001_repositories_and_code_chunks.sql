CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

CREATE TABLE repositories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  github_repository_id bigint NOT NULL CHECK (github_repository_id > 0),
  full_name text NOT NULL,
  url text NOT NULL,
  description text,
  default_branch text NOT NULL,
  commit_sha text NOT NULL CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (github_repository_id, commit_sha)
);

CREATE TABLE code_chunks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repository_id bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  path text NOT NULL CHECK (path <> ''),
  start_line integer NOT NULL CHECK (start_line >= 1),
  end_line integer NOT NULL CHECK (end_line >= start_line),
  content text NOT NULL CHECK (content <> ''),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  embedding public.vector(1536) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repository_id, path, start_line, end_line)
);

-- Same content at two locations keeps two citations but can reuse one API result.
CREATE INDEX code_chunks_repository_content_hash_idx ON code_chunks (repository_id, content_hash);