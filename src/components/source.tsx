"use client";
import { useState } from "react";
import { citationHref, type Citation, type Snapshot, type ChatAnswer } from "../lib/workspace/types";
import { Icon, Commit } from "./ui";

type Source = Pick<Citation, "path" | "startLine" | "endLine" | "excerpt"> & { href: string };

// A small lexical pass, not a parser. Every token is rendered as React text.
const keywords = new Set(
  (
    "as async await break case catch class const continue default do else enum export extends finally for foreach from function if implements import in instanceof interface let new of private protected public readonly return static switch this throw try typeof var void while yield " +
    "abstract bool boolean byte char decimal double float int internal is long namespace number object out override partial ref sealed short string struct type using virtual"
  ).split(" "),
);

function sourceLines(path: string, text: string, start: number, end: number) {
  const supported = /\.(?:[cm]?[jt]sx?|cs)$/i.test(path);
  const tokens =
    /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|@"(?:""|[^"])*"|`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[\w$]+|[^\w$]/g;
  const lines: React.ReactNode[][] = [[]];
  let buffer = "";
  // Group unstyled text to avoid a React node for every punctuation mark.
  function append(value: string, kind?: string) {
    const parts = value.split(/(\r?\n)/);
    parts.forEach((part, i) => {
      const row = lines[lines.length - 1];
      if (i % 2) {
        row.push(part);
        lines.push([]);
      } else if (part)
        row.push(
          kind ? (
            <span key={row.length} className={kind}>
              {part}
            </span>
          ) : (
            part
          ),
        );
    });
  }
  if (supported) {
    for (const match of text.matchAll(tokens)) {
      const word = match[0];
      let kind;
      if (word.startsWith("//") || word.startsWith("/*")) kind = "comment";
      else if (/^(?:@"|["'`])/.test(word)) kind = "string";
      else if (keywords.has(word)) kind = "keyword";
      else if (/^(?:true|false|null|undefined|\d\w*)$/.test(word)) kind = "literal";
      else if (/^[\w$]/.test(word) && text[match.index + word.length] === "(") kind = "call";
      if (!kind) {
        buffer += word;
        continue;
      }
      append(buffer);
      buffer = "";
      append(word, kind);
    }
  }
  append(supported ? buffer : text);
  if (text.endsWith("\n") && lines.length > end - start + 1) lines.pop();
  return lines.map((line, i) => (
    <span className="line" key={i}>
      <span aria-hidden="true">{start + i}</span>
      {line}
    </span>
  ));
}
export function CodePreview({ source }: { source: Source }) {
  const { path, href, startLine, endLine, excerpt } = source;
  const [copy, setCopy] = useState("Copy");
  async function copyCode() {
    if (!excerpt) return;
    try {
      await navigator.clipboard.writeText(excerpt);
      setCopy("Copied");
    } catch {
      setCopy("Select code to copy");
    }
  }
  return (
    <section className="preview">
      <h3>
        <Icon name="code" />
        {path}
      </h3>
      <div className="tools">
        <span>
          Lines {startLine}–{endLine}
        </span>
        {excerpt && (
          <button onClick={copyCode} aria-live="polite">
            <Icon name={copy === "Copied" ? "check" : "copy"} />
            {copy}
          </button>
        )}
      </div>
      {excerpt ? (
        <pre tabIndex={0} aria-label="Source excerpt">
          <code>{sourceLines(path, excerpt, startLine, endLine)}</code>
        </pre>
      ) : (
        <p>No excerpt available.</p>
      )}
      <a className="external" href={href} target="_blank" rel="noopener noreferrer">
        Open on GitHub <Icon name="external" />
      </a>
    </section>
  );
}
export function SourcePanel({
  snapshot,
  citation,
  close,
}: {
  snapshot: Snapshot;
  citation: Citation;
  close: () => void;
}) {
  const href = citationHref(snapshot, citation);
  if (!href) return null;
  return (
    <section className="source" aria-label="Source preview">
      <header className="bar">
        <Icon name="code" />
        <h2>Source [{citation.id}]</h2>
        <button className="icon push" aria-label="Close source" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="source-body">
        <Commit sha={snapshot.commitSha} />
        <CodePreview key={href} source={{ ...citation, href }} />
      </div>
    </section>
  );
}
export function Answer({
  result,
  snapshot,
  open,
  active,
}: {
  result: ChatAnswer;
  snapshot: Snapshot;
  open?: (citation: Citation) => void;
  active?: Citation;
}) {
  const insufficient = result.status === "insufficient_context";
  return (
    <div className={insufficient ? "answer notice" : "answer"}>
      {insufficient && (
        <h3>
          <Icon name="alert" />
          Not enough evidence
        </h3>
      )}
      <p className="answer-text">
        {result.answer.split(/(\[\d+\])/).map((part, i) => {
          const ref = result.citations.find((c) => `[${c.id}]` === part);
          return ref && open && citationHref(snapshot, ref) ? (
            <button key={i} className="ref" aria-label={`Preview ${ref.path}`} onClick={() => open(ref)}>
              {part}
            </button>
          ) : (
            part
          );
        })}
      </p>
      {insufficient && <p>Try naming a function or asking about a single file in this snapshot.</p>}
      {result.vectorStatus === "embedding_unavailable" && <p>Keyword results only for this question.</p>}
      {!!result.citations.length && (
        <section className="citations" aria-label="Citations">
          <h3>Sources · {result.citations.length}</h3>
          {result.citations.map((c) => {
            const href = citationHref(snapshot, c);
            const label = `[${c.id}] ${c.path}:${c.startLine}–${c.endLine}`;
            return (
              <div className="cite" key={c.id}>
                {href && open ? (
                  <button aria-pressed={active === c} onClick={() => open(c)}>
                    <Icon name="code" />
                    <span>
                      [{c.id}] {c.path}
                      <wbr />
                      <bdi>
                        :{c.startLine}–{c.endLine}
                      </bdi>
                    </span>
                  </button>
                ) : (
                  <span>{label}</span>
                )}
                {href && (
                  <a
                    href={href}
                    className="icon"
                    aria-label={`Open ${label} on GitHub`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Icon name="external" />
                  </a>
                )}
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
