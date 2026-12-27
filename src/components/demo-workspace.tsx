import { DemoSearch } from "./demo-search";
import { Brand, Commit, Icon } from "./ui";
import { pinnedSourceLink, recordedExample } from "../lib/demo-content";
import { allowedRepositoryUrl, supportedRepository } from "../lib/supported-repository";

export function DemoWorkspace({ commitSha }: { commitSha: string | null }) {
  return (
    <main className="demo">
      <header className="bar">
        <Brand />
        <span className="badge push">
          <Icon name="lock" />
          Read-only demo
        </span>
      </header>
      {commitSha ? (
        <div className="demo-wrap">
          <a className="project" href={`${allowedRepositoryUrl}/tree/${commitSha}`}>
            <Icon name="repo" />
            {supportedRepository.owner}/{supportedRepository.repo}
            <Commit sha={commitSha} />
          </a>
          <div className="demo-grid">
            {commitSha === recordedExample.commitSha && (
              <aside className="recording card">
                <h2>
                  <Icon name="chat" />
                  {recordedExample.label}
                </h2>
                <h1>{recordedExample.question}</h1>
                <p>{recordedExample.answer}</p>
                <a
                  className="external"
                  href={pinnedSourceLink(
                    commitSha,
                    recordedExample.path,
                    recordedExample.startLine,
                    recordedExample.endLine,
                  )}
                >
                  PlayerController.cs:50–58 <Icon name="external" />
                </a>
              </aside>
            )}
            <DemoSearch />
          </div>
        </div>
      ) : (
        <p role="status" className="notice">
          Demo search is unavailable.
        </p>
      )}
    </main>
  );
}
