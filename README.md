# RepoPilot

RepoPilot is a Next.js scaffold for asking questions about public GitHub repositories with citations to a specific commit. Repository import, search, answers, and MCP are not implemented yet.

## Run the app and checks

Run these commands from the directory containing `package.json` and `.nvmrc` (the inner `repopilot/` folder if VS Code opened its parent). With `nvm` installed:

```bash
nvm install
nvm use
npm ci
npm run dev
```

Open `http://localhost:3000`. The scaffold does not need Docker, a database, or API keys. The starter layout uses `next/font/google`, so a fresh build can require access to Google Fonts.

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

## Start local PostgreSQL with pgvector

Install and start Docker with the Compose plugin, then check `docker compose version` and `docker info`. If `.env.local` doesn't exist, copy the template:

```bash
cp .env.example .env.local
```

If you copied the template, replace `YOUR_LOCAL_POSTGRES_PASSWORD` in both `POSTGRES_PASSWORD` and `DATABASE_URL` with the same URL-safe, local-only password. Clear the `GITHUB_TOKEN` and `OPENAI_API_KEY` placeholders in `.env.local`; no API credentials are needed for local setup. Don't export a different `POSTGRES_PASSWORD` in your shell: it can override the value Compose reads from the file.

```bash
docker compose --env-file .env.local config --quiet
docker compose --env-file .env.local up -d --wait db
```

Compose starts PostgreSQL 17 with pgvector and publishes it on `127.0.0.1:5432` only. The `postgres_data` volume persists the local database. On first initialization of an empty volume, PostgreSQL runs the checked-in SQL to enable `vector`. Next.js runs on your host; a future server-side database client will use `DATABASE_URL` to connect. No application tables are created yet.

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

Expect `[1,2,3]`. If port `5432` is already taken, choose a different host port in `compose.yaml` and match it in `.env.local`. To stop PostgreSQL and retain its data, run `docker compose --env-file .env.local down`. Initialization SQL and `POSTGRES_PASSWORD` don't reconfigure an existing database volume. `down --volumes` deletes the stored data; use it only if you intend to start over.

## Boundaries for future milestones

- Accept only public GitHub repositories via the GitHub REST API. Treat submitted URLs and repository content as untrusted. Never fetch arbitrary URLs or execute, install, or build imported code.
- Keep credentials out of Git and browser bundles. Track only `.env.example`, and never use `NEXT_PUBLIC_` for secrets.
- Derive citation paths, line ranges, and commit SHAs from retrieved source records, not from model-generated metadata.
- Build and test internal read-only search and file-reading tools before exposing them through MCP.
