# RepoPilot

RepoPilot is a **commit-pinned code RAG workspace** built with Next.js, TypeScript, PostgreSQL, and pgvector. **Hybrid retrieval** combines keyword and vector search. An OpenAI agent uses **bounded tool calling** to gather evidence, and the server **validates citations** against the source lines it supplied. A local **MCP** server exposes the same read-only tools to coding assistants.

**3 repositories · 624 chunks · 38 benchmark questions · 255 automated tests**

[**▶ Watch Demo · 1:24**](https://youtu.be/3DXqEwIHwmE) · [Download MP4 · 10,487,057 bytes](https://github.com/Reetaa99/RepoPilot/releases/download/v1.0.0/repopilot-demo.mp4)

[![Watch the RepoPilot demo: a verified historical answer with its cited source panel](docs/assets/repopilot-demo-cover.png)](https://youtu.be/3DXqEwIHwmE)

The video shows the real workspace using saved snapshots and a verified historical Unity answer, not live generation. [Chapters and provenance](docs/demo-video.md)

[Quick start](#quick-start) · [Architecture](#system-architecture) · [Evaluation](#evaluation-and-benchmark-results) · [Setup guide](docs/setup.md) · [CI checks](https://github.com/Reetaa99/RepoPilot/actions/workflows/ci.yml)

## Key features

| Mode | What you can do |
| --- | --- |
| Local workspace | Sign in, index the pinned Axios or Express source, ask independent questions and inspect citations. |
| Hosted Demo configuration | Search one pre-seeded Unity snapshot by keyword and view a labeled recording. No live AI, imports or sign-in. No public deployment is assumed. |
| Local MCP server | Search indexed code or read exact line ranges over stdio without starting the web app. |

The responsive source panel shows line numbers, lightweight JS/TS/C# highlighting, exact excerpt copying and GitHub links pinned to the indexed commit.

[Axios workspace](docs/assets/axios-workspace.png) (archived snapshot metadata) · [Mobile source preview](docs/assets/mobile-source.png) (verified excerpt from a draft replay, not an accepted answer) · [Read-only demo](docs/assets/hosted-demo.png) (local capture, recorded example)

## System architecture

```mermaid
flowchart TD
  subgraph Indexing
    GH[GitHub REST at pinned SHA] --> C[Filter and chunk source]
    C --> E[OpenAI embeddings]
    C --> DB[(PostgreSQL + pgvector)]
    E --> DB
  end
  Q[Next.js chat] --> H[Hybrid search]
  H --> K[Full-text ranking]
  H --> V[Query embedding and cosine ranking]
  DB --> K
  DB --> V
  K --> R[Reciprocal rank fusion - RRF]
  V --> R
  R -->|Top five| A[OpenAI Responses API]
  A -->|Tool calling| T[Read-only repository tools]
  T -->|search_code| H
  T -->|read_file| DB
  T -->|Tool results| A
  M[Local MCP client] <-->|stdio| S[MCP server]
  S <--> T
  A -->|Structured claims| X[Server citation checks]
  X --> UI[Source panel or insufficient context]
```

The diagram shows the local paths. Chat calls the [tool executor](src/lib/tools/repository-tools.ts) directly. MCP returns tool results to its client, not to the chat model. [Hosted search](src/app/api/demo/search/route.ts) uses only the keyword path.

## Retrieval pipeline and agent tool calling

1. **Index.** The [importer](src/app/api/repositories/route.ts) checks the pinned source scope. It splits files into windows of up to 80 lines with 10 lines of overlap and stores paths, inclusive line ranges and 1,536-dimensional `text-embedding-3-small` vectors.
2. **Rank.** [Hybrid search](src/lib/retrieval/hybrid-search.ts) runs keyword and vector retrieval concurrently, each returning up to 20 candidates. [RRF](src/lib/retrieval/rrf.ts) sums `1 / (60 + rank)` per chunk across lists. If query embedding fails, keyword results remain available.
3. **Gather evidence.** Chat sends up to five numbered excerpts to `gpt-4.1-mini`. The model can request up to three sequential `search_code` or `read_file` calls. The server supplies the repository ID and SHA; the model cannot switch snapshots.
4. **Check citations.** The [answer handler](src/lib/ai/answer-repository.ts) resolves source IDs and ranges against excerpts actually supplied to the model. It derives paths and text from stored code. Invalid evidence can produce `insufficient_context`.

## Evaluation and benchmark results

| Evaluation repository | Commit | Files | Chunks | Questions |
| --- | --- | ---: | ---: | ---: |
| [Unity Roll-a-Ball](scripts/evaluation/unity-cases.mjs) | `af25b803` | 174 | 386 | 23 |
| [Axios](scripts/evaluation/axios-cases.mjs) | `c044b62e` | 79 | 196 | 7 |
| [Express](scripts/evaluation/express-cases.mjs) | `cf6722bf` | 7 | 42 | 8 |
| **3 repositories** | | **260** | **624** | **38** |

The 38 questions describe the showcase suites, not 38 successful answers. The [earlier Unity study](docs/stage-h-evaluation.md) is not counted again. Separately, **255 automated tests** passed at `f6a6f1b`: 235 unit and 20 PostgreSQL integration tests.

**Express trust proxy: one offline comparison.** With the same prior context and query (`numeric trust proxy configuration`), filtering previously supplied chunks reduced repeated source lines from **35% to 6.25%** (280 to 50 of 800). Coverage rose from **1/3 to 3/3** labeled evidence ranges. The Phase 2 server rejected the live draft for formatting before the claim-validator fix (`90314fc`). Manual review separately found an unsupported inference about traversal direction. The fix did not change the historical result; these figures measure retrieval, not answer accuracy. [Method and limitations](docs/showcase-offline-evaluation.md#express-one-search-replay)

## Engineering challenges and optimizations

- **Overlapping evidence.** A file read may expose only part of a chunk. Follow-up search checks covered line ranges before taking the top five, so unseen candidates can fill the remaining slots.
- **Duplicate content.** [Storage](src/lib/db/code-chunks.ts) reuses vectors by content hash within a snapshot while preserving distinct file locations for citations.

## Security

Local web routes use a signed, eight-hour admin session and per-process request limits. Imports never execute repository code. The app, migrations and MCP use separate database roles. Live indexing and chat send source text to OpenAI; keep credentials server-side. [Configuration and rotation](docs/setup.md#production-secrets-and-rotation)

## Quick start

From the checkout root, install dependencies with Node 24. The unit tests need no database or API keys.

```bash
nvm install
nvm use
npm ci
npm test
```

For the full workspace, start Docker with Compose and [configure the three environment files](docs/setup.md#local-configuration). Set `GITHUB_TOKEN` for GitHub request limits and `OPENAI_API_KEY` for indexing and chat. On a fresh database:

```bash
docker compose --env-file .env.docker up -d --wait db
docker compose --env-file .env.docker run --rm -T db-roles < docker/postgres/provision-roles.sh
npm run db:migrate
npm run dev
```

Open `http://localhost:3000/login`. Choose **Import repository → Express → Import and index**, then ask: *What values does res.status(code) accept, and what does it return on success?* Fresh imports and live chat can incur API charges.

## MCP integration

Set `MCP_DATABASE_URL` for the read-only role and launch `node scripts/mcp.mjs` from the project root. Both tools require an internal `repositoryId` string and full `commitSha`. `search_code` works without an OpenAI key using keywords; `read_file` returns up to 80 contiguous indexed lines or fails on gaps. [Host configuration and arguments](docs/setup.md#mcp-configuration)

## Known limitations and future improvements

Local imports cover only `lib/` and `index.js` at two fixed commits. Questions do not share chat history. Valid citations establish where text came from, not whether every inference is correct. Next steps are broader snapshot coverage and separate regression checks for evidence retrieval and claim correctness.

## Attribution

The Roll-a-Ball example is based on the
[Unity Learn Roll-a-Ball tutorial](https://learn.unity.com/project/roll-a-ball)
by Unity Technologies. It was completed as a personal learning
project and is shown here solely for non-commercial portfolio
demonstration and technical evaluation.

RepoPilot is an independent project and is not affiliated with
or endorsed by Unity Technologies.