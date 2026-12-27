"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { citationHref, type ChatAnswer, type ImportEvent, type Snapshot } from "../lib/workspace/types";
import { expressShowcase, findLocalShowcase, localShowcase } from "../lib/supported-repository";

type Turn = { question: string; result?: ChatAnswer; error?: string };
const stageLabels = { discovering: "Resolving GitHub commit", reading: "Reading and chunking files", embedding: "Embedding and storing chunks" };
const exampleQuestion = "When do Axios request interceptors run synchronously, and where is the adapter selected?";

function signInAgain() {
  // Drop the workspace's in-memory answers and snapshots when the session ends.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign("/login");
}

async function readImport(response: Response, onEvent: (event: ImportEvent) => void) {
  if (!response.ok || !response.body) {
    throw new Error((await response.json().catch(() => null))?.error ?? "Could not start import.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      if (done && pending.trim()) lines.push(pending);
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line) as ImportEvent;
        if (event.type === "error") throw new Error(event.message);
        if (event.type === "complete") complete = true;
        onEvent(event);
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!complete) throw new Error("Import ended before indexing was confirmed. Check the saved snapshot before retrying.");
}

export function Answer({ result, snapshot }: { result: ChatAnswer; snapshot: Snapshot }) {
  return <div className="answer">
    {result.status === "insufficient_context" && <strong className="muted">Not enough evidence</strong>}
    <p className="answer-text">{result.answer}</p>
    {result.vectorStatus === "embedding_unavailable" && <p className="muted">Keyword results only for this question.</p>}
    {result.citations.length > 0 && <ul className="citations" aria-label="Citations">
      {result.citations.map((citation) => {
        const href = citationHref(snapshot, citation);
        const label = `[${citation.id}] ${citation.path}:${citation.startLine}–${citation.endLine}`;
        return <li key={citation.id}>{href ? <a href={href} target="_blank" rel="noopener noreferrer">{label} ↗</a> : <span>{label}</span>}</li>;
      })}
    </ul>}
  </div>;
}

export function Workspace({ repositoryUrl }: { repositoryUrl: string }) {
  const [url, setUrl] = useState("");
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [selected, setSelected] = useState("");
  const [listState, setListState] = useState<"loading" | "loaded" | "error">("loading");
  const [listError, setListError] = useState("");
  const [progress, setProgress] = useState<Extract<ImportEvent, { type: "stage" }> | null>(null);
  const [report, setReport] = useState<Extract<ImportEvent, { type: "complete" }> | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [asking, setAsking] = useState(false);
  const snapshot = snapshots.find(({ id }) => id === selected);
  const snapshotTarget = [localShowcase, expressShowcase].find(({ commitSha }) => commitSha === snapshot?.commitSha);
  const importTarget = findLocalShowcase(url.trim());

  const loadSnapshots = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/repositories", { signal });
      if (signal?.aborted) return;
      if (response.status === 401) { signInAgain(); return; }
      if (response.status === 503) {
        setListError("Snapshot storage is unavailable. Check PostgreSQL and migrations, then retry.");
        setListState("error");
        return;
      }
      if (!response.ok) throw new Error();
      const data = (await response.json()).snapshots as Snapshot[];
      setSnapshots(data);
      setSelected((id) => data.some((item) => item.id === id) ? id : (data.find((item) => item.chunks > 0) ?? data[0])?.id ?? "");
      setListState("loaded");
    } catch {
      if (!signal?.aborted) {
        setListError("Could not load snapshots.");
        setListState("error");
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) return loadSnapshots(controller.signal);
    });
    return () => controller.abort();
  }, [loadSnapshots]);

  async function importSnapshot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (importing || asking) return;
    setImporting(true);
    setImportError("");
    setReport(null);
    setProgress({ type: "stage", stage: "discovering" });
    try {
      const response = await fetch("/api/repositories", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }),
      });
      if (response.status === 401) { signInAgain(); return; }
      await readImport(response, (update) => {
        if (update.type === "stage") setProgress(update);
        if (update.type === "complete") {
          setReport(update);
          setSnapshots((items) => [update.snapshot, ...items.filter(({ id }) => id !== update.snapshot.id)]);
          setSelected(update.snapshot.id);
          setTurns([]);
          setListState("loaded");
        }
      });
    } catch (error) {
      setImportError(error instanceof SyntaxError ? "Could not read import progress." : error instanceof Error ? error.message : "Import failed.");
    } finally {
      setProgress(null);
      setImporting(false);
    }
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = question.trim();
    if (!snapshot?.chunks || !text || asking || importing) return;
    setAsking(true);
    setQuestion("");
    setTurns((items) => [...items, { question: text }]);
    let update: Turn;
    try {
      const response = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repositoryId: snapshot.id, commitSha: snapshot.commitSha, question: text }),
      });
      if (response.status === 401) { signInAgain(); return; }
      const data = await response.json();
      update = response.ok ? { question: text, result: data } : { question: text, error: data.error ?? "Could not get an answer." };
    } catch {
      update = { question: text, error: "Could not get an answer. Check the connection and try again." };
    }
    setTurns((items) => [...items.slice(0, -1), update]);
    setAsking(false);
  }

  return <main className="shell">
    <header className="masthead"><div className="brand"><span aria-hidden="true">&gt;_</span> RepoPilot</div><span className="tag">COMMIT-PINNED WORKSPACE</span></header>
    <section className="hero"><span className="eyebrow">REPOSITORY EXPLORER</span><h1>Ask your codebase.</h1><p>Index a public repository, then ask how it works. Every cited answer links to the exact lines at the indexed commit.</p></section>
    <div className="workspace">
      <aside className="panel sidebar" aria-label="Repository workspace">
        <h2>Repository</h2>
        <form onSubmit={importSnapshot}>
          <label htmlFor="repository-url">GitHub repository URL</label>
          <input id="repository-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/repo" required disabled={importing || asking} />
          <button type="button" className="link-button" onClick={() => setUrl(repositoryUrl)} disabled={importing || asking}>Use the pinned Axios repository</button>
          <button type="button" className="link-button" onClick={() => setUrl(expressShowcase.url)} disabled={importing || asking}>Use the pinned Express repository</button>
          <p className="muted">Only <code>lib/</code> and <code>index.js</code>{importTarget && <> at <code>{importTarget.commitSha.slice(0, 7)}</code></>} are indexed.</p>
          <button className="primary import-button" disabled={!importTarget || importing || asking || listState !== "loaded" || snapshots.some((item) => item.commitSha === importTarget?.commitSha)}>{importing ? "Importing…" : "Import and index"}</button>
        </form>
        {progress && <div role="status" className="notice"><strong>{stageLabels[progress.stage]}</strong>
          {progress.total !== undefined && <div>{progress.completed === undefined ? `${progress.total} chunks` : `${progress.completed} / ${progress.total} files checked`}</div>}
          {progress.completed !== undefined && !!progress.total && <progress value={progress.completed} max={progress.total} aria-label="Files checked" />}
        </div>}
        {importError && <p role="alert" className="notice error">{importError}</p>}
        {report && <p role="status" className="notice">{report.failed ? "Indexing completed with failures. " : "Indexing complete. "}{report.inserted} inserted · {report.reused} reused · {report.failed} failed.</p>}
        <div className="snapshot">
          <label htmlFor="snapshot">Indexed snapshot</label>
          {listState === "loading" && <p role="status" className="muted">Loading snapshots…</p>}
          {listState === "error" && <p role="alert" className="error">{listError} <button className="link-button" type="button" onClick={() => { setListState("loading"); void loadSnapshots(); }} disabled={importing || asking}>Retry</button></p>}
          {listState === "loaded" && !snapshots.length && <p className="muted">No snapshots yet. Import a repository to get started.</p>}
          {!!snapshots.length && <select id="snapshot" value={selected} disabled={importing || asking} onChange={(e) => { setSelected(e.target.value); setTurns([]); setReport(null); }}>
            {snapshots.map((item) => <option key={item.id} value={item.id}>{item.fullName} · {item.commitSha.slice(0, 8)}</option>)}
          </select>}
          {snapshot && <div className="snapshot-detail"><span className="tag">{snapshot.chunks ? `${snapshot.chunks} indexed chunks` : "No indexed chunks"}</span><code title={snapshot.commitSha}>{snapshot.commitSha}</code></div>}
          {snapshot && snapshotTarget && snapshot.chunks !== snapshotTarget.chunks && <p className="muted">This snapshot does not have all {snapshotTarget.chunks} expected chunks. Review it before retrying.</p>}
        </div>
      </aside>
      <section className="panel chat" aria-labelledby="chat-title" aria-busy={asking}>
        <div className="chat-heading"><h2 id="chat-title">Repository chat</h2><span className="tag">SOURCE CITATIONS</span></div>
        <div className="conversation" role="log" aria-label="Conversation">
          {!turns.length && <div className="empty"><strong>{snapshot?.chunks ? "Start with a question" : "Open an indexed snapshot"}</strong><p>{snapshot?.chunks ? "Ask about a class, a feature, or how the code fits together." : "Select an indexed snapshot or import the supported repository to enable chat."}</p>
            {!!snapshot?.chunks && snapshotTarget === localShowcase && <button type="button" className="link-button" onClick={() => setQuestion(exampleQuestion)} disabled={importing}>Try: {exampleQuestion}</button>}</div>}
          {turns.map((turn, index) => <article key={index} className="turn"><p className="question">{turn.question}</p>
            {snapshot && turn.result ? <Answer result={turn.result} snapshot={snapshot} /> : turn.error ? <p role="alert" className="notice error">{turn.error} <button type="button" className="link-button" disabled={asking || importing} onClick={() => setQuestion(turn.question)}>Restore question</button></p> : <p role="status" className="muted">Searching and generating an answer…</p>}
          </article>)}
        </div>
        <form className="composer" onSubmit={ask}>
          <label htmlFor="question">Your question</label>
          <div><textarea id="question" rows={2} value={question} maxLength={2000} onChange={(e) => setQuestion(e.target.value)} disabled={!snapshot?.chunks || importing || asking} placeholder="Ask about this commit…" required />
            <button className="primary" disabled={!snapshot?.chunks || !question.trim() || importing || asking}>{asking ? "Asking…" : "Ask"}</button></div>
        </form>
      </section>
    </div>
  </main>;
}