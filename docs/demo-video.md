# RepoPilot portfolio demo

[Watch on YouTube · 1:24](https://youtu.be/3DXqEwIHwmE) · [Project overview](../README.md)

The published cut runs **84 seconds** at 1080p and 30 fps, with English captions and no narration or audio. Chrome captured the real workspace in a local, isolated replay session. No OpenAI requests were made for the video.

## Chapters

| Time | On screen |
| --- | --- |
| 0:00–0:08 | RepoPilot chat and source panel, labeled as a historical replay. |
| 0:08–0:19 | Switch from Axios `c044b62e` to Express `cf6722bf` using saved snapshot metadata. |
| 0:19–0:49 | Replay the verified Unity pickup answer, open its citation, preview and copy the excerpt, then follow the pinned GitHub link. |
| 0:49–0:58 | Show the recorded cloud-save abstention: `insufficient_context`, zero citations. |
| 0:58–1:10 | Diagram hybrid retrieval, reciprocal rank fusion (RRF), agent tool calls, citation validation, and the separate MCP path. |
| 1:10–1:24 | Show the Express retrieval comparison and 255 automated tests (235 unit and 20 PostgreSQL integration). |

## What the demo verifies

- **Historical answer:** The Phase 2 Unity pickup response passed manual review. The video replays that response in the workspace and opens [`PlayerController.cs:50–58`](https://github.com/Reetaa99/3D-Beginner-Game-Roll-a-Ball/blob/af25b8038dce352c07e00bdc6f511ffbc0588619/Assets/Scripts/PlayerController.cs#L50-L58) at the recorded commit. Unity was loaded for replay; it is not a local import option.
- **Historical abstention:** The cloud-save card reports the [Stage H evaluation result](stage-h-evaluation.md#full-20-case-live-evaluation). It does not reconstruct a chat response or claim the repository cannot support cloud saves in any configuration.
- **Retrieval comparison:** One offline Express comparison held the query and prior context fixed. Repeated source lines fell from **35% to 6.25%**, and labeled evidence coverage rose from **1/3 to 3/3**. These are retrieval measurements, not a gain in answer accuracy. The original answer outcome is preserved in the [evaluation notes](showcase-offline-evaluation.md#express-one-search-replay).