import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Answer, Workspace } from "../../src/components/workspace";
import { CodePreview } from "../../src/components/source";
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
  expect(html).toContain('aria-describedby="question-scope"');
  expect(html).toContain("Each question is independent");
});

test.each([
  ["axios.js", "const url = 'https://example.test';\n\nreturn send(url);"],
  ["types.ts", "interface Result {\r\n  ok: boolean;\r\n}\r\n"],
  ["Example.cs", "/* first\nsecond */\npublic string Name = @\"<script>\";"],
])("highlights %s without altering text or numbering an extra line", (path, excerpt) => {
  const html = renderToStaticMarkup(<CodePreview source={{ path, excerpt, startLine: 10, endLine: 12, href: "#" }} />);
  const code = html.split("<code>")[1].split("</code>")[0];
  expect(code).toContain('class="keyword"');
  expect(code).not.toContain("<script>");
  expect(Array.from(code.matchAll(/aria-hidden="true">(\d+)</g), (m) => m[1])).toEqual(["10", "11", "12"]);
  const text = code.replace(/<span aria-hidden="true">\d+<\/span>/g, "").replace(/<\/?span[^>]*>/g, "");
  expect(text).toEqual(renderToStaticMarkup(<>{excerpt}</>));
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