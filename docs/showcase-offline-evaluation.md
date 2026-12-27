# Portfolio Showcase — offline retrieval baseline

Run from the repository root with Node 24 and the existing local snapshots. These commands disable the OpenAI key, use read-only PostgreSQL sessions, and do not import or rewrite embeddings.

```sh
OPENAI_API_KEY='' npm run --silent eval:unity -- --suite=unity --mode=keyword
OPENAI_API_KEY='' npm run --silent eval:unity -- --suite=axios --mode=keyword
```

`unity-legacy` (the default) retains the original Stage H questions and its bare-symbol retrieval overrides. The new suites send the same question to retrieval and RAG; explicit bare-symbol controls are separate cases. Do not compare the expanded suites directly with Stage H's historical Hybrid results.

| Pinned suite | All / answerable / multi-evidence | Recall@5 before → trial | MRR@5 before → trial | Multi-evidence full coverage before → trial |
| --- | ---: | ---: | ---: | ---: |
| Roll-a-Ball (`af25b803`) | 23 / 18 / 2 | 97.22% → 97.22% | 0.880 → 0.880 | 1/2 → 1/2 |
| Axios (`c044b62`) | 7 / 5 / 3 | 53.33% → 53.33% | 0.400 → 0.400 | 1/3 → 1/3 |

The trial added a Keyword tie-breaker for exact code-shaped identifiers in full questions, after lexical term coverage. It did not improve any measured case and was removed. The table is a same-suite, same-snapshot Keyword comparison, not a new Vector or Hybrid measurement.

Future approved full-mode runs can report initial and post-tool evidence coverage and separate model abstention from retrieval gaps, failed tools, and rejected citations. A recovered retrieval gap is not an end-to-end failure. Citation redundancy counts lines outside labeled ranges for citations that cover a labeled range; it is not a semantic judgment, and unlabeled but useful context may be counted. Review substantive answer correctness manually. Offline fixtures verify that narrow evidence is accepted and remains complete, not that a live model consistently produces narrow citations.

For the pinned Express snapshot (`cf6722bf89a86905281d9160b6482e08166b5ef0`), `req.fresh` allows GET, HEAD, and QUERY. In the original evaluation, the gzip-internals case was budget-truncated after a tool call and the production-IP case was not run; neither verified model abstention.

### Historical Express regression runner

| Case | Responses (includes final) | New Embeddings | Non-transferable USD cap |
| --- | ---: | ---: | ---: |
| B: trust proxy | 10 | 1 | $0.05 |
| C: gzip internals | 5 | 1 | $0.03 |

The last response slot is tools-disabled. `scripts/evaluate-express-regression.mjs` integrates the per-case budget at the HTTP boundary and reserves an upper bound for the final turn including the next bounded tool result. Its `--dry-run` requires a blank key and uses a mock transport; `--live-approved` requires a fresh successful dry-run latch and an explicit approval. Failed or unmetered calls are not retried. Do not run the existing unbudgeted `eval:unity --mode=full` command as this regression. Reuse only an exact-text query-vector match: if the initial query is not cached, it uses that case's one new Embeddings request. Label any resulting keyword-only lookup as such, not Hybrid. The prior exact-text initial batch was not saved by the external harness.

The runner calls the generator directly, limits each response to 768 output tokens and continuation payloads to 22,000 bytes, and can disable tools once the held-out evidence spans have been delivered. The production `/api/chat` route instead allows up to four Responses, three tool calls, and 2,000 output tokens per response without those runner-specific limits or rubric-based stopping. Compare these results separately. Offline mocks exercise control flow, not live model decisions.

In the Phase 2 live `/api/chat` run, Trust Proxy reached 3/3 delivered evidence but the server rejected the draft; this was not a retrieval failure. For gzip, the model chose `insufficient_context` with no claims or citations, but a nonempty `requiredFacts` list failed the strict abstention contract. Server-side citation rejection, middleware or provider refusal, and budget exhaustion do not count as valid model abstention.