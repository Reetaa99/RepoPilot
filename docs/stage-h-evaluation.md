# Stage H — Unity evaluation

**Snapshot:** `Reetaa99/3D-Beginner-Game-Roll-a-Ball` at `af25b8038dce352c07e00bdc6f511ffbc0588619`, 386 embedded chunks. The runner resolves the database ID from the name and SHA, verifies the evidence against the index before making API calls, and does not import or write anything. Evidence anchors were also checked against the pinned GitHub source.

## Reproduce

```sh
npm run --silent eval:unity                       # keyword baseline, no API calls
npm run --silent eval:unity -- --mode=hybrid      # live embeddings, no answer generation
npm run --silent eval:unity -- --mode=full        # hybrid retrieval and separate live RAG runs
```

Use Node 24 and configure `DATABASE_URL` and (for live modes) `OPENAI_API_KEY` in the environment or `.env.local`. Full mode executes one retrieval and one existing RAG path per case; RAG performs its own retrieval and any model-requested tool calls. The runner adds no judge, pricing, or retry requests. Live model outputs, caching, and latency can vary. The current dataset has 20 cases; the historical five-case results are retained separately below.

## Full 20-case live evaluation

One full run used `text-embedding-3-small` and Responses model `gpt-4.1-mini-2025-04-14`. The saved keyword baseline uses the same snapshot, queries, and labels. Retrieval averages exclude the four unanswerable cases.

| Retrieval mode | Recall@5 | MRR@5 | Precision@5 | Relevant at rank 1 | Latency p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Keyword | 100% | 0.896 | 21.25% | 13/16 | 1.323 / 3.491 s |
| Live hybrid | 93.75% | 0.755 | 20.00% | 10/16 | 1.359 / 3.593 s |

Hybrid recovered 16/17 labeled ranges; the only miss was the MiniGame Player trigger at `Assets/Scenes/MiniGame.unity:1311` (keyword rank 2). The first relevant rank also fell for pickup collection (3→4), enemy collision (1→2), DynamicBox gravity (1→2), and `OnMove` (1→3). No case improved its first relevant rank.

**Grounded answer correctness: 14/16** by manual rubric review. The app returned answers on 15/16; the MiniGame trigger answer gave the right literal `0` but cited a different collider at line 267, so it did not establish the Player's setting. DynamicBox `m_UseGravity` was retrieved at rank 2, but RAG abstained; that field is outside the current allowlist. The other 14 answerable cases passed.

**Citation accuracy:** all 16 emitted citations had the expected file path, pinned SHA, and an exact indexed slice. **15/16** supported the labeled evidence; **15/17** labeled ranges were covered. **Abstention: 4/4**, each with `insufficient_context` and no citations: cloud-save sync, online leaderboard endpoint, Android profiler timing, and UDP reconnect timeout.

| Phase | API calls (embedding / Responses) | Input tokens (cached subset) | Output tokens | Estimated USD | Latency p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Standalone hybrid | 20 / 0 | 224 (0) | 0 | $0.00000448 | 1.359 / 3.593 s |
| End-to-end RAG | 26 / 26 | 173,186 (50,560) | 1,606 | $0.05656428 | 4.020 / 6.161 s |
| **Combined** | **46 / 26** | **173,410 (50,560)** | **1,606** | **$0.05656876** | — |

All 72 calls returned HTTP 200, with usage recorded for each. Total reported tokens: **175,016**. Cost uses the runner's Standard rates, not an invoice. Latency is per case, including local retrieval and actual API calls but excluding snapshot validation.

## Expanded dataset: 20-case keyword baseline

The original five cases are unchanged. The expanded fixture contains four cases in each category, with **17 labeled ranges across eight files** (four C# scripts, two scenes, and two prefabs). Each positive label includes exact path, inclusive lines, and source anchors checked against the pinned index before scoring. The four unanswerable cases (cloud saves, leaderboard endpoint, missing profiler measurement, and UDP reconnect timeout) have no positive labels and are excluded from ranking averages. This run did not score RAG abstention.

| Category | Cases | Recall@5 | MRR@5 | Precision@5 | Relevant at rank 1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| C# | 4 | 1.000 | 0.833 | 20% | 3/4 |
| Unity scenes | 4 | 1.000 | 0.875 | 20% | 3/4 |
| Prefabs | 4 | 1.000 | 0.875 | 25% | 3/4 |
| Exact identifiers | 4 | 1.000 | 1.000 | 20% | 4/4 |
| Unanswerable | 4 | — | — | — | — |
| **All judged** | **16** | **1.000** | **0.896** | **21.25%** | **13/16** |

The first relevant hit for pickup collection was at rank 3, and for the pickup prefab and MiniGame Player trigger at rank 2. All 17 labeled spans appeared in the top five. Across all 20 queries, elapsed latency was **1.323 s p50 / 3.491 s p95**. This baseline made **zero OpenAI requests**. The `m_UseGravity` case deliberately labels an exact serialized field outside the current RAG allowlist; retrieval relevance does not imply that the current answer policy supports it.

## Original baseline: retrieval and ranking

A result is relevant if its exact path and SHA match and its lines fully cover a labeled evidence range. Recall@5 counts unique covered ranges; MRR@5 uses the first relevant rank (zero for a miss). Precision@5 counts relevant hits out of five, with unfilled ranks scored as misses. Metrics are macro-averaged over four answerable cases; the unanswerable case has no positive retrieval labels. Results not matching a labeled span count as nonrelevant for this benchmark, even if useful as supplementary context.

| Retrieval mode | Recall@5 | MRR@5 | Precision@5 | Top-1 relevant |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 1.00 | 0.708 | 0.25 | 2/4 |
| Live hybrid | 1.00 | 0.688 | 0.25 | 2/4 |

| Case | Ground truth at the pinned SHA | Relevant ranks keyword / hybrid | Live RAG, manually graded |
| --- | --- | --- | --- |
| Pickup (C#) | `Assets/Scripts/PlayerController.cs:52–56` | 3 / 4 | Correct: tag check, deactivation, count increment, UI refresh. |
| MiniGame scene | `Assets/Scenes/MiniGame.unity:3214` | 1 / 1 | Incorrect abstention; NavMesh fileID `23800000` was retrievable. |
| Pickup prefab | `Assets/Prefabs/PickUp.prefab:19,107` | 2,3 / 2,3 | Incorrect abstention; both the `PickUp` tag and the trigger flag were retrievable. |
| `SetCountText` exact identifier | `Assets/Scripts/PlayerController.cs:37–40` | 1 / 1 | Correct: at count ≥12, shows win text and destroys the tagged enemy. |
| Cloud-save sync | No implementation evidence expected | N/A | Correct abstention with no citations. |

For pickup collection, the hybrid rank-1 scene chunk and rank-2 rotation script did not contain the collection handler. The scene and prefab abstentions are consistent with Stage E’s existing requirement for implementation-code evidence, which rejects serialized assets as sole support. The benchmark counts both as misses because these questions ask for verifiable serialized fields, not inferred behavior.

## Original baseline: answers, citations, and performance

**Answer correctness: 2/4** answerable cases by manual rubric review, not inferred from `answered` status. **Abstention: 1/1** unanswerable cases. Both emitted citations passed the exact path, SHA, and indexed excerpt checks, and covered their labeled ranges: pickup **50–58** and threshold **34–42** in `PlayerController.cs`. Citation precision was **2/2 emitted**; evidence coverage across answerable questions was **2/5 labeled ranges**. A citation may include surrounding lines if its excerpt exactly matches the full returned range.

| Phase (5 queries each) | p50 / p95 latency | OpenAI requests | Input / cached subset / output tokens | Estimated USD |
| --- | ---: | ---: | ---: | ---: |
| Keyword retrieval | 1,262 / 5,753 ms | 0 | 0 / 0 / 0 | $0 |
| Live hybrid retrieval | 1,497 / 3,992 ms | 5 | 52 / 0 / 0 | $0.00000104 |
| Live RAG end-to-end | 8,231 / 10,409 ms | 19 (8 embedding, 11 Responses) | 70,894 / 30,976 / 565 | $0.01994068 |

Nearest-rank latency measures elapsed service time, including local database work and usage capture but excluding snapshot validation. RAG usage includes tool-loop calls; Responses alone used 70,820 input and 565 output tokens. Combined live estimate: **$0.01994172** for 24 requests, with usage and pricing available for every request. Estimates use [OpenAI’s GPT-4.1 mini rates](https://developers.openai.com/api/docs/models/gpt-4.1-mini) and [embedding rates](https://developers.openai.com/api/docs/models/text-embedding-3-small) in the runner, not actual invoicing.

## Live rerun after the serialized-evidence fix

| Case | Result | Citation at the pinned SHA |
| --- | --- | --- |
| Pickup (C#) | Correct: deactivates the tagged pickup, increments the count, and updates the UI. | `Assets/Scripts/PlayerController.cs:50–58` |
| MiniGame scene | Correct: serialized NavMesh `fileID` is `23800000`. | `Assets/Scenes/MiniGame.unity:3214` |
| Pickup prefab | Correct: the serialized tag is `PickUp`, and `m_IsTrigger = 1`. | `Assets/Prefabs/PickUp.prefab:19,107` |
| `SetCountText` | Correct: reaching 12 shows the win text and destroys the tagged enemy. | `Assets/Scripts/PlayerController.cs:34–42` |
| Cloud-save sync | Correct abstention. | None |

Answer correctness improved from **2/4 to 4/4**. Abstention stayed **1/1**. All **5/5** emitted citations matched the exact path, SHA, and indexed lines, covering all five labeled ranges. Hybrid retrieval was unchanged (Recall@5 **1.00**, MRR@5 **0.688**, Precision@5 **0.25**). Live RAG took **3.73 s p50 / 6.40 s p95**. The complete rerun used **25,985 tokens** across **15 requests**, at an estimated **$0.01088**.