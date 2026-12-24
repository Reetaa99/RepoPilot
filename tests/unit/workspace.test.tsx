import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Answer, Workspace } from "../../src/components/workspace";
import { citationHref } from "../../src/lib/workspace/types";

const snapshot = { id: "1", fullName: "fixture/Unity", chunks: 386, commitSha: "a".repeat(40) };
const citation = { id: 1, path: "Assets/My Scripts/Player#1.cs", startLine: 50, endLine: 58, commitSha: snapshot.commitSha };

test("renders a repository import form, loading state, and disabled empty chat", () => {
  const html = renderToStaticMarkup(<Workspace repositoryUrl="https://github.com/fixture/Unity" />);
  expect(html).toContain('for="repository-url"');
  expect(html).toContain("Import and index");
  expect(html).toContain("Loading snapshots");
  expect(html).toContain("Open an indexed snapshot");
  expect(html).toMatch(/<textarea[^>]*disabled/);
});

test("renders an encoded commit-pinned GitHub citation and escapes answer HTML", () => {
  const html = renderToStaticMarkup(<Answer snapshot={snapshot} result={{
    status: "answered", answer: "<b>answer</b>", citations: [citation], vectorStatus: "ok",
  }} />);
  expect(html).toContain(`href="https://github.com/fixture/Unity/blob/${snapshot.commitSha}/Assets/My%20Scripts/Player%231.cs#L50-L58"`);
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain("&lt;b&gt;answer&lt;/b&gt;");
});

test("does not link mismatched commits or invalid ranges and marks insufficient evidence", () => {
  expect(citationHref(snapshot, { ...citation, endLine: 49 })).toBeNull();
  expect(citationHref(snapshot, { ...citation, path: "../secret.cs" })).toBeNull();
  expect(citationHref(snapshot, { ...citation, endLine: 50 })).toMatch(/#L50$/);
  const html = renderToStaticMarkup(<Answer snapshot={snapshot} result={{
    status: "insufficient_context", answer: "No implementation evidence.", citations: [{ ...citation, commitSha: "b".repeat(40) }], vectorStatus: "ok",
  }} />);
  expect(html).toContain("Not enough evidence");
  expect(html).not.toContain("href=");
});