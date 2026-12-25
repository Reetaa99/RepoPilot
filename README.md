# RepoPilot

RepoPilot is a Next.js workspace for importing the supported public Unity repository and asking questions with commit-pinned citations. It also provides a local MCP stdio server.

## Run the app and checks

Run these commands from the directory containing `package.json` and `.nvmrc` (the inner `repopilot/` folder if VS Code opened its parent). With `nvm` installed:

```bash
nvm install
nvm use
npm ci
npm run dev
```

Open `http://localhost:3000` and sign in as described below. Listing snapshots needs a working `DATABASE_URL`, and chat needs `OPENAI_API_KEY`. To try an existing index, select a snapshot and ask **How are pickups collected?** Follow its citation to the pinned GitHub commit and lines. To index the current default-branch commit, choose **Use the supported Unity repository**, then **Import and index**. Set a server-side `GITHUB_TOKEN` in `.env.local` for full imports: per-blob requests can exhaust the anonymous quota. The page reports real progress and embedding failures rather than marking a failed import as complete.

```bash
npm run lint
npm run typecheck  # Generate Next.js route types, then check TypeScript.
npm test           # Run Vitest once.
npm run build      # Build RepoPilot itself, not any imported repository.
```

Use `npm run test:watch` while editing. The setup test checks that the tracked environment template contains only the expected placeholders and local database URL. It doesn't read `.env.local`, contact any service, or start Next.js.

## Server environment variables

Next.js loads `.env.local` from the project root, alongside `package.json`, not from `src/`. Read these variables through `process.env` in server code, such as an App Router route handler:

```ts
const openaiApiKey = process.env.OPENAI_API_KEY;
const databaseUrl = process.env.DATABASE_URL;
const githubToken = process.env.GITHUB_TOKEN;
```

`OPENAI_API_KEY` will authenticate requests to OpenAI, `DATABASE_URL` tells the PostgreSQL client where and how to connect, and `GITHUB_TOKEN` will authenticate GitHub REST API requests when configured. Keep them out of client props, HTTP responses, and logs. Do not prefix them with `NEXT_PUBLIC_`.

## Single-admin sign-in

Set `APP_ACCESS_PASSWORD` to a strong, unique password and `SESSION_SECRET` to an independent random value (generate one with `openssl rand -hex 32`). Set both on the server or in your ignored `.env.local`; example placeholders do not enable sign-in. Visit `/login` and use **Sign out** in the workspace to clear the browser session.

The workspace and chat/repository APIs require a signed session cookie that expires after eight hours. Use HTTPS in production: the cookie is `HttpOnly`, `SameSite=Strict`, and `Secure` in production. The login and logout POSTs require a same-origin request; preserve the public origin when configuring a reverse proxy. Sign-out clears the browser cookie; rotating either credential invalidates all existing sessions. Local MCP stdio does not use web authentication.

## Rate limits and cost controls

| Operation | Default | Server environment variables |
| --- | --- | --- |
| Login attempts | 5 per 15 minutes | `LOGIN_RATE_LIMIT`, `LOGIN_RATE_WINDOW_SECONDS` |
| Chat requests | 10 per minute | `CHAT_RATE_LIMIT`, `CHAT_RATE_WINDOW_SECONDS` |
| Repository imports | 3 per hour | `IMPORT_RATE_LIMIT`, `IMPORT_RATE_WINDOW_SECONDS` |

Requests over quota return HTTP 429 with `Retry-After` in seconds. Login attempts share one quota regardless of IP or whether the password is correct; anyone who can reach the login page can temporarily exhaust it. Unauthenticated or invalid chat/import requests do not consume quota. Logout and snapshot listing are not limited. Each operation uses a single fixed-window counter in memory, replaced when it expires. Limits apply to one server process and reset on restart; use a private deployment or gateway controls for public or multi-instance deployments.

`CHAT_MAX_OUTPUT_TOKENS` defaults to 2,000 per model response (maximum 32,768). Chat still permits at most three tool calls, so a single chat may use up to four model responses; this is not a total token budget. Settings must be positive integers. Unset or invalid values fall back to defaults. Rate limits above 1,000,000 or windows longer than 31,536,000 seconds also fall back.

## Start local PostgreSQL with pgvector

Install and start Docker with the Compose plugin, then check `docker compose version` and `docker info`. If `.env.local` doesn't exist, copy the template:

```bash
cp .env.example .env.local
```

Use `.env.docker` for Docker Compose, not `.env.local`. The username, password, and database in the host application's `DATABASE_URL` must match the PostgreSQL service settings. Don't export a different `POSTGRES_PASSWORD` in your shell: it can override the value Compose reads from `.env.docker`. No API credentials are needed to start PostgreSQL.

```bash
docker compose --env-file .env.docker config --quiet
docker compose --env-file .env.docker up -d --wait db
docker compose --env-file .env.docker ps
```

Compose starts PostgreSQL 16 with pgvector and publishes it on `127.0.0.1:5432` only. The `postgres16_data` volume keeps its data separate from any previous PostgreSQL 17 volume. Next.js runs on your host and the server-side pool uses `DATABASE_URL`.

```bash
npm run db:migrate
npm run test:integration
```

`db:migrate` applies checked-in SQL and records applied filenames in `schema_migrations`. The schema keeps one repository row per GitHub repository ID and commit, and one chunk per snapshot, path, and line range. Identical content at different paths keeps both citations but reuses the vector within that snapshot. Embeddings use `text-embedding-3-small` with 1,536 dimensions. The integration tests create and drop a separate local schema and stub all embedding HTTP requests; `npm test` does not need a database.

The embedding layer rejects individual inputs over 8,192 UTF-8 bytes rather than truncating their source. That conservative cap means some chunks accepted by Stage B may need to be split further before indexing. If a batch only partially succeeds, successful chunks are stored and failed locations are returned. Replaying the same input reuses the stored hashes.

Verify the connection **from the host** using the installed `pg` driver:

```bash
node --env-file=.env.local --input-type=module <<'JS'
import pg from 'pg';

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  const { rows } = await client.query("SELECT '[1,2,3]'::vector AS sample");
  console.log(rows[0].sample);
} finally {
  await client.end();
}
JS
```

Expect `[1,2,3]`. If port `5432` is already taken, choose a different host port in `docker-compose.yml` and match it in `.env.local`. To stop PostgreSQL and retain its data, run `docker compose --env-file .env.docker down`. Changing `POSTGRES_PASSWORD` does not update an existing database volume. `down --volumes` deletes the stored data; use it only if you intend to start over.

## Ask a question about an indexed snapshot

Send `POST /api/chat` with a JSON body containing `repositoryId` (the internal PostgreSQL ID as a string, not the GitHub ID), `commitSha` (the full 40-character lowercase SHA), and `question` (1–2,000 characters). The API sends the top five hybrid hits with numbered source lines to the OpenAI Responses API. The model cites only retrieved chunk IDs and inclusive line ranges. The server verifies each range and returns the repository path, commit SHA, and exact excerpt from the stored source. Runtime claims still require implementation code. For supported `.unity` and `.prefab` fields (NavMesh reference file ID, tag, collider trigger), the server can report a literal value from the exact cited line without inferring runtime behavior.

A valid request without enough verified evidence returns `insufficient_context`. Missing or invalid sessions return HTTP 401, invalid input returns 400, a generation failure returns 502, and a retrieval failure returns 503. Automated tests mock OpenAI and do not need real API credentials.

## Read-only repository tools (Stage G)

Chat can make up to three sequential Responses API tool calls to gather more evidence. The server pins all calls to the snapshot selected in the chat request; the model cannot supply a different repository ID or commit. Tool results go through the same citation checks as the initial search results.

RepoPilot also ships a standalone local MCP server using the official TypeScript SDK over stdio. No Next.js server, GitHub token, or fresh import is needed. Configure your MCP host to launch Node 24 directly (the `npm run mcp` wrapper is for manual startup; npm can print a banner on stdout). For example, in the host's command configuration:

```json
{
  "command": "node",
  "args": [
    "--env-file-if-exists=/absolute/path/to/repopilot/.env.local",
    "/absolute/path/to/repopilot/scripts/mcp.mjs"
  ]
}
```

Set `DATABASE_URL` in the server environment or `.env.local`. Optionally set `OPENAI_API_KEY` to enable vector search; without it, `search_code` falls back to keyword search. Each MCP call requires the internal `repositoryId` as a string and the matching full lowercase `commitSha` of an indexed snapshot.

| Tool          | Additional arguments           | Result                                                                                    |
| ------------- | ------------------------------ | ----------------------------------------------------------------------------------------- |
| `search_code` | `query` (1–2,000 characters)   | Up to five ranked indexed chunks                                                          |
| `read_file`   | `path`, `startLine`, `endLine` | Exact inclusive range of up to 80 indexed lines, with no partial result if there is a gap |

The server doesn't read working-tree files, fetch URLs, run commands, or write to the database. A connected local client can read any indexed snapshot it can identify in the configured database; snapshot validation is not per-user authorization. Use a trusted local host and a dedicated read-only database role where possible. Do not expose this server publicly as-is.

## Unity evaluation (Stage H)

With the existing 386-chunk Unity snapshot in `DATABASE_URL`, run `npm run eval:unity` for a zero-API keyword baseline. `npm run eval:unity -- --mode=hybrid` runs live retrieval only; `npm run eval:unity -- --mode=full` also runs live RAG. Live modes require `OPENAI_API_KEY`. The suite is read-only and prints per-case scores, rankings, latency, and reported token usage as JSON. See the [evaluation report](docs/stage-h-evaluation.md) for the pinned evidence, scoring rules, and observed results.

## Boundaries for future milestones

- Accept only public GitHub repositories via the GitHub REST API. Treat submitted URLs and repository content as untrusted. Never fetch arbitrary URLs or execute, install, or build imported code.
- Keep credentials out of Git and browser bundles. Track only `.env.example`, and never use `NEXT_PUBLIC_` for secrets.
- Derive citation paths, line ranges, and commit SHAs from retrieved source records, not from model-generated metadata.

## Continuous Integration

Pull requests to `main` automatically run GitHub Actions:

- Lint
- TypeScript type checking
- Unit tests
- PostgreSQL integration tests (pgvector)
- Production build
