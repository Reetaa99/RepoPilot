# RepoPilot

RepoPilot is a Next.js workspace for importing pinned Axios and Express snapshots locally and asking questions with commit-pinned citations. It also provides a local MCP stdio server.

## Run the app and checks

Run these commands from the directory containing `package.json` and `.nvmrc` (the inner `repopilot/` folder if VS Code opened its parent). With `nvm` installed:

```bash
nvm install
nvm use
npm ci
npm run dev
```

Open `http://localhost:3000` and sign in as described below. Listing snapshots needs `DATABASE_URL`; indexing and chat need `OPENAI_API_KEY`. If there is no saved snapshot for your chosen showcase, select **Use the pinned Axios repository** or **Use the pinned Express repository**, then **Import and index** once. Local imports use only `lib/` and `index.js` at the pinned commit, not the live default branch: Axios `c044b62edc4eca49a19928a12cd480d706054e9f` (79 files, 196 chunks) or Express `cf6722bf89a86905281d9160b6482e08166b5ef0` (7 files, 42 chunks). Set a server-side `GITHUB_TOKEN` in `.env.local` before importing: per-blob requests can exhaust the anonymous quota. A complete snapshot is reused without GitHub or Embedding requests; an existing incomplete snapshot is not re-imported automatically. On the Axios snapshot, try **When do Axios request interceptors run synchronously, and where is the adapter selected?** The hosted demo and Stage H evaluation still use their original Unity snapshot.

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

Use `.env.docker` for Compose only. Set `POSTGRES_PASSWORD` to the bootstrap password (use the **current** password for an existing volume). Generate separate `APP_DB_PASSWORD`, `MIGRATION_DB_PASSWORD`, and `MCP_DB_PASSWORD` with `openssl rand -hex 32` for each one. Use the corresponding password in each URL from `.env.example`:

- `.env.local`: `DATABASE_URL` for `repopilot_app`. Remove the provisioning passwords and migration URL from this file.
- `.env.migrate`: `MIGRATION_DATABASE_URL` for `repopilot_migration` (release job only).
- MCP host environment (or `.env.local` for local use): `MCP_DATABASE_URL` for `repopilot_mcp`.

Keep these files ignored and owner-readable only (`chmod 600`). Don't export stale passwords in your shell: they override the values Compose reads from `.env.docker`. Use `config --quiet`, not plain `config`, to validate without printing credentials.

```bash
docker compose --env-file .env.docker config --quiet
docker compose --env-file .env.docker up -d --wait db
docker compose --env-file .env.docker run --rm -T db-roles < docker/postgres/provision-roles.sh
npm run db:migrate
```

Compose starts PostgreSQL 16 with pgvector and publishes it on `127.0.0.1:5432` only. The `postgres16_data` volume keeps its data separate from any previous PostgreSQL 17 volume. Next.js runs on your host and the server-side pool uses `DATABASE_URL`.

Provisioning is explicit, not a startup hook. For an existing volume, back up first and stop web/MCP processes before switching. The provisioning step preserves data and transfers ownership of the existing application tables and migration ledger to the migration role. `db:migrate` retains the existing ledger and applies runtime grants even when there are no pending migrations. Do not delete or recreate the volume. If permissions were customized outside this setup, review the existing grants before cutover.

The app can read and insert repositories and chunks, and update only `full_name`, `url`, `description`, and `default_branch` on repositories. MCP can only read the two app tables. Neither is a schema owner. To run the PostgreSQL suites yourself, use a **disposable** Compose project and volume. Set `TEST_DATABASE_URL` to its bootstrap URL for `npm run test:integration`; those tests create and drop schemas. After provisioning and migrating that disposable database, set `TEST_APP_DATABASE_URL` and `TEST_MCP_DATABASE_URL` to its restricted URLs for `npm run test:db-permissions`. Neither test command loads `.env.local`.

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

Expect `[1,2,3]`. If port `5432` is already taken, set `POSTGRES_PORT` in `.env.docker` and match it in all three URLs. To stop PostgreSQL and retain its data, run `docker compose --env-file .env.docker down`. Changing `POSTGRES_PASSWORD` does not update an existing database volume. `down --volumes` deletes the stored data; use it only if you intend to start over.

### Production secrets and rotation

Inject the app URL and API/session credentials only at runtime; give the MCP host only its own URL and any optional embedding key. Keep the bootstrap and migration credentials out of the web service, CI, build arguments, and images. For a remote database use TLS with certificate verification. Disable request-body and credential-header logging at the proxy/platform, including `Authorization`, `Cookie`, and `Set-Cookie`; never log DSNs or enable SDK debug logging in production.

To rotate a database role password, generate a new value, update `.env.docker`, rerun `db-roles`, and update the corresponding injected URL. Restart the web app and reconnect/restart MCP so pooled connections use the new credentials. Password rotation does not disconnect existing database sessions; terminate old sessions administratively if a credential was exposed. Rotate the bootstrap password separately inside PostgreSQL (e.g. with `psql`'s `\password`) and then update `.env.docker`. Rotate GitHub/OpenAI credentials at their provider, restart the affected process, then revoke replaced credentials. Rotating either web sign-in credential invalidates all existing sessions.

## Ask a question about an indexed snapshot

### Hosted portfolio demo (opt-in)

The local Docker and authenticated workspace remain the default. On Vercel, explicitly set `REPOPILOT_DEPLOYMENT_MODE=hosted-demo` for the portfolio deployment; a missing mode on Vercel or an invalid mode fails closed. Use Node.js 24 and set only these server-side settings for the demo:

| Setting | Hosted value |
| --- | --- |
| `DEMO_REPOSITORY_ID` | Internal `repositories.id` of the pre-seeded supported Unity snapshot on Neon (not the GitHub repository ID). |
| `DEMO_COMMIT_SHA` | Full lowercase 40-character commit SHA of that row. Use `af25b8038dce352c07e00bdc6f511ffbc0588619` to show the recorded example. |
| `DATABASE_URL` | Neon pooled URL for `repopilot_app`, with `sslmode=verify-full`; keep Neon’s `channel_binding` setting if supplied. Use a **SELECT-only** hosted grant on `repositories` and `code_chunks`, not the local import grants. |
| `DATABASE_POOL_MAX` | Optional per-instance pool limit (1–10, default 2). |

Use a separate Neon PostgreSQL 16 database with `vector` installed in `public` and a pre-seeded snapshot. Before exposing it, verify the repository URL and commit, the expected 386 chunks and embeddings for the original snapshot, SELECT-only runtime grants, and a cold-start search. Provisioning and seeding are separate release steps; if you later use the existing migration runner, it reapplies local runtime grants, so recheck and remove app writes on the hosted target before exposing it again. Do not put OpenAI, GitHub, session, bootstrap, migration, or MCP secrets in the demo deployment. MCP remains local.

Hosted visitors need no password. The public endpoint accepts only a JSON `query` (up to 160 characters in a 2 KiB body), runs Stage D keyword search in a read-only transaction with a 3-second PostgreSQL statement timeout, and returns up to five exact excerpts with pinned GitHub links. Hosted repository, import, Chat, and session APIs return `404`. The labeled recorded Chat example is fixed content, not generated from a visitor query. Public search can still consume Vercel/Neon free-tier quotas; monitor usage and apply a deployment-level traffic limit if needed.

### Local Chat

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

Set `MCP_DATABASE_URL` in the MCP host environment or `.env.local`. Optionally set `OPENAI_API_KEY` to enable vector search; without it, `search_code` falls back to keyword search. Each MCP call requires the internal `repositoryId` as a string and the matching full lowercase `commitSha` of an indexed snapshot.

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
