import { DemoSearch } from "./demo-search";
import { pinnedSourceLink, recordedExample } from "../lib/demo-content";
import { allowedRepositoryUrl, supportedRepository } from "../lib/supported-repository";

export function DemoWorkspace({ commitSha }: { commitSha: string | null }) {
  return <main className="shell">
    <header className="hero">
      <p className="eyebrow">READ-ONLY PORTFOLIO DEMO</p>
      <h1>RepoPilot</h1>
      <p>Explore source from a pinned Unity repository snapshot. Search runs on indexed code, not live AI.</p>
      {commitSha && <p><a className="link-button" href={`${allowedRepositoryUrl}/tree/${commitSha}`}>
        {supportedRepository.owner}/{supportedRepository.repo} · <code>{commitSha.slice(0, 12)}</code>
      </a></p>}
    </header>
    {commitSha ? <div className="workspace">
      {commitSha === recordedExample.commitSha && <aside className="panel sidebar">
        <h2>{recordedExample.label}</h2>
        <p className="question">{recordedExample.question}</p>
        <p>{recordedExample.answer}</p>
        <p className="citations"><a href={pinnedSourceLink(commitSha, recordedExample.path, recordedExample.startLine, recordedExample.endLine)}>
          PlayerController.cs:50–58
        </a></p>
      </aside>}
      <DemoSearch />
    </div> : <p role="status" className="notice">Demo search is unavailable.</p>}
  </main>;
}