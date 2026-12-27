"use client";

import { useRef, useCallback, useEffect, useState, type FormEvent } from "react";
import { type Citation, type ChatAnswer, type ImportEvent, type Snapshot } from "../lib/workspace/types";
import { expressShowcase, findLocalShowcase, localShowcase } from "../lib/supported-repository";

import { Answer, SourcePanel } from "./source";
import { Brand, Icon, Commit, Stack } from "./ui";
export { Answer };

type Turn = { question: string; result?: ChatAnswer; error?: string };
const stageLabels = {
  discovering: "Resolving GitHub commit",
  reading: "Reading and chunking files",
  embedding: "Embedding and storing chunks",
};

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
  if (!complete)
    throw new Error("Import ended before indexing was confirmed. Check the saved snapshot before retrying.");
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
  const snapshotTarget = [localShowcase, expressShowcase].find(
    ({ commitSha }) => commitSha === snapshot?.commitSha,
  );
  const importTarget = findLocalShowcase(url.trim());

  const [collapsed, setCollapsed] = useState(false);
  const [source, setSource] = useState<Citation>();
  const drawer = useRef<HTMLDialogElement>(null);
  const importer = useRef<HTMLDialogElement>(null);
  const preview = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const disabled = asking || importing;
  const indexed = snapshots.some((item) => item.commitSha === importTarget?.commitSha);

  useEffect(() => {
    if (turns.length) log.current?.lastElementChild?.scrollIntoView({ block: "start" });
  }, [turns]);

  useEffect(() => {
    if (!source) return;
    const narrow = matchMedia("(max-width: 1050px)");
    const dialog = preview.current;
    function sync() {
      if (narrow.matches) dialog?.showModal();
      else dialog?.close();
    }
    sync();
    narrow.addEventListener("change", sync);
    return () => narrow.removeEventListener("change", sync);
  }, [source]);

  function resetChat() {
    setTurns([]);
    setSource(undefined);
    setQuestion("");
  }
  function fill(text: string) {
    setQuestion(text);
    input.current?.focus();
  }
  function showImport() {
    drawer.current?.close();
    setUrl("");
    setImportError("");
    setReport(null);
    importer.current?.showModal();
  }
  const loadSnapshots = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/repositories", { signal });
      if (signal?.aborted) return;
      if (response.status === 401) {
        signInAgain();
        return;
      }
      if (response.status === 503) {
        setListError("Snapshot storage is unavailable. Check PostgreSQL and migrations, then retry.");
        setListState("error");
        return;
      }
      if (!response.ok) throw new Error();
      const data = (await response.json()).snapshots as Snapshot[];
      setSnapshots(data);
      setSelected((id) =>
        data.some((item) => item.id === id) ? id : ((data.find((item) => item.chunks > 0) ?? data[0])?.id ?? ""),
      );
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
    if (disabled || !importTarget || indexed || listState !== "loaded") return;
    setImporting(true);
    setImportError("");
    setReport(null);
    setProgress({ type: "stage", stage: "discovering" });
    try {
      const response = await fetch("/api/repositories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (response.status === 401) {
        signInAgain();
        return;
      }
      await readImport(response, (update) => {
        if (update.type === "stage") setProgress(update);
        if (update.type === "complete") {
          setReport(update);
          setSnapshots((items) => [update.snapshot, ...items.filter(({ id }) => id !== update.snapshot.id)]);
          setSelected(update.snapshot.id);
          resetChat();
          setListState("loaded");
        }
      });
    } catch (error) {
      setImportError(
        error instanceof SyntaxError
          ? "Could not read import progress."
          : error instanceof Error
            ? error.message
            : "Import failed.",
      );
    } finally {
      setProgress(null);
      setImporting(false);
    }
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = question.trim();
    if (!snapshot?.chunks || !text || asking || importing) return;
    setSource(undefined);
    setAsking(true);
    setQuestion("");
    setTurns((items) => [...items, { question: text }]);
    let update: Turn;
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repositoryId: snapshot.id, commitSha: snapshot.commitSha, question: text }),
      });
      if (response.status === 401) {
        signInAgain();
        return;
      }
      const data = await response.json();
      update = response.ok
        ? { question: text, result: data }
        : { question: text, error: data.error ?? "Could not get an answer." };
    } catch {
      update = { question: text, error: "Could not get an answer. Check the connection and try again." };
    }
    setTurns((items) => [...items.slice(0, -1), update]);
    setAsking(false);
  }

  const prompts =
    snapshotTarget === localShowcase
      ? [
          "Where does Axios transform outgoing request data before selecting the adapter?",
          "How does `getAdapter` resolve a named adapter and decide when to stop trying candidates?",
          "Where is the request adapter chosen, and what is the default preference order?",
        ]
      : snapshotTarget === expressShowcase
        ? [
            "What values does res.status(code) accept, and what does it return on success?",
            "How does res.json() serialize an object, and when does it set Content-Type?",
            "What conditions does req.fresh check, and what does res.send() do when the response is fresh?",
          ]
        : [];
  const repositories = (
    <aside className="sidebar" aria-label="Repository workspace">
      <div className="side-title">
        <h2>Repositories</h2>
        <button
          className="mobile icon push"
          aria-label="Close repositories"
          onClick={() => drawer.current?.close()}
        >
          <Icon name="close" />
        </button>
      </div>
      {snapshots.map((item) => (
        <button
          key={item.id}
          className="repo"
          disabled={disabled}
          aria-pressed={selected === item.id}
          onClick={() => {
            if (selected !== item.id) {
              setSelected(item.id);
              resetChat();
            }
            drawer.current?.close();
          }}
        >
          <Icon name="repo" />
          <span>
            <span className="repo-name">{item.fullName}</span>
            <small>{item.chunks} indexed chunks</small>
          </span>
          {selected === item.id && <Icon name="check" />}
        </button>
      ))}
      <button className="add" disabled={disabled || listState !== "loaded"} onClick={showImport}>
        <Icon name="plus" />
        Import repository
      </button>
      {!!turns.length && <p>Switching repositories clears this chat.</p>}
      <div className="scope">
        <Icon name="layers" />
        <strong>Snapshot scope</strong>
        <p>Questions use only the selected commit.</p>
      </div>
    </aside>
  );
  const panel = source && snapshot && (
    <SourcePanel
      snapshot={snapshot}
      citation={source}
      close={() => {
        preview.current?.close();
        setSource(undefined);
      }}
    />
  );
  const canAsk = !!snapshot?.chunks && !disabled;
  return (
    <main className="workspace">
      <header className="bar topbar">
        <button
          className="icon desktop"
          aria-label="Toggle repositories"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          <Icon name="side" />
        </button>
        <button className="icon mobile" aria-label="Open repositories" onClick={() => drawer.current?.showModal()}>
          <Icon name="side" />
        </button>
        <Brand />
        <span className="crumb">/</span>
        <h1>
          <Icon name="chat" />
          Repository chat
        </h1>
        <form className="push" action="/api/session" method="post">
          <button name="action" value="logout" aria-label="Sign out">
            <Icon name="logout" />
            <span>Sign out</span>
          </button>
        </form>
      </header>
      <div className="panes">
        {!collapsed && <div className="desktop">{repositories}</div>}
        <dialog ref={drawer} className="drawer" aria-label="Repositories">
          {repositories}
        </dialog>
        <section className="chat" aria-label="Repository chat">
          {snapshot && (
            <header className="context">
              <Icon name="repo" />
              <strong title={snapshot.fullName}>{snapshot.fullName}</strong>
              <Commit sha={snapshot.commitSha} />
              <span className="push">{snapshot.chunks} chunks</span>
            </header>
          )}
          {snapshot && snapshotTarget && snapshot.chunks !== snapshotTarget.chunks && (
            <p className="notice">Incomplete snapshot. Expected {snapshotTarget.chunks} chunks.</p>
          )}
          <div className="conversation" ref={log} role="log" aria-label="Conversation">
            {!turns.length && (
              <div className="empty">
                <Stack />
                {snapshot?.chunks ? (
                  <>
                    <h2>Explore {snapshot.fullName.split("/").pop()}</h2>
                    <p>Ask about the code and inspect the lines behind each answer.</p>
                    {!!prompts.length && (
                      <div className="suggestions">
                        <h3>Suggested questions</h3>
                        {prompts.map((q, i) => (
                          <button key={q} onClick={() => fill(q)} disabled={disabled}>
                            <Icon name={i === 0 ? "code" : i === 1 ? "branch" : "layers"} />
                            {q}
                            <Icon name="enter" />
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <h2>Open an indexed snapshot</h2>
                    {listState === "loading" ? (
                      <p role="status" className="pending">
                        Loading snapshots…
                      </p>
                    ) : listState === "error" ? (
                      <div role="alert" className="notice error">
                        {listError}
                        <button
                          onClick={() => {
                            setListState("loading");
                            void loadSnapshots();
                          }}
                        >
                          Retry
                        </button>
                      </div>
                    ) : (
                      <>
                        <p>
                          {snapshot
                            ? "No indexed chunks. Choose another repository."
                            : "Import a pinned Axios or Express snapshot to start asking questions."}
                        </p>
                        <button className="primary" onClick={showImport}>
                          <Icon name="plus" />
                          Import repository
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            )}
            {turns.map((turn, index) => (
              <article className="turn" key={index}>
                <p className="question">{turn.question}</p>
                <Brand />
                {snapshot && turn.result ? (
                  <Answer snapshot={snapshot} result={turn.result} open={setSource} active={source} />
                ) : turn.error ? (
                  <div role="alert" className="notice error">
                    {turn.error}
                    <button disabled={disabled} onClick={() => fill(turn.question)}>
                      Restore question
                    </button>
                  </div>
                ) : (
                  <p role="status" className="pending">
                    Waiting for an answer…
                  </p>
                )}
              </article>
            ))}
          </div>
          <form className="composer" onSubmit={ask} aria-busy={asking}>
            <div className="box">
              <textarea
                ref={input}
                id="question"
                aria-label="Your question"
                aria-describedby="question-scope"
                rows={2}
                value={question}
                maxLength={2000}
                onChange={(e) => setQuestion(e.target.value)}
                disabled={!canAsk}
                placeholder="Ask about this repository…"
                required
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div className="actions">
                <Icon name="branch" />
                <span id="question-scope">Each question is independent. No chat history is sent.</span>
                <button className="primary push" disabled={!canAsk || !question.trim()} aria-label="Ask">
                  <Icon name="up" />
                </button>
              </div>
            </div>
            <small>
              Check answers against source code.<span>Enter to send · Shift + Enter for a new line</span>
            </small>
          </form>
        </section>
        {panel && <div className="wide">{panel}</div>}
        <dialog className="sheet" ref={preview} onCancel={() => setSource(undefined)} aria-label="Source preview">
          {panel}
        </dialog>
      </div>
      <dialog
        className="importer"
        ref={importer}
        aria-labelledby="import-title"
        onCancel={(e) => {
          if (importing) e.preventDefault();
        }}
      >
        <form onSubmit={importSnapshot}>
          <h2 id="import-title">
            Import repository
            <button
              type="button"
              className="icon push"
              aria-label="Close import"
              disabled={importing}
              onClick={() => importer.current?.close()}
            >
              <Icon name="close" />
            </button>
          </h2>
          <p>Only lib/ and index.js at these pinned commits are supported. Importing opens a new chat.</p>
          <label htmlFor="repository-url">GitHub repository</label>
          <select
            id="repository-url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
            disabled={disabled}
          >
            <option value="">Select repository</option>
            <option value={repositoryUrl}>axios/axios · {localShowcase.commitSha.slice(0, 8)}</option>
            <option value={expressShowcase.url}>
              expressjs/express · {expressShowcase.commitSha.slice(0, 8)}
            </option>
          </select>
          <button className="primary" disabled={!importTarget || indexed || disabled || listState !== "loaded"}>
            {importing ? "Importing…" : indexed ? "Already imported" : "Import and index"}
          </button>
          {progress && (
            <div role="status" className="notice">
              <strong>{stageLabels[progress.stage]}</strong>
              {progress.total !== undefined && (
                <div>
                  {progress.completed === undefined
                    ? `${progress.total} chunks`
                    : `${progress.completed} / ${progress.total} files checked`}
                </div>
              )}
              {progress.completed !== undefined && !!progress.total && (
                <progress value={progress.completed} max={progress.total} aria-label="Files checked" />
              )}
            </div>
          )}
          {importError && (
            <p role="alert" className="notice error">
              {importError}
            </p>
          )}
          {report && (
            <p role="status" className="notice">
              {report.failed ? "Indexing completed with failures. " : "Indexing complete. "}
              {report.inserted} inserted · {report.reused} reused · {report.failed} failed.
            </p>
          )}
        </form>
      </dialog>
    </main>
  );
}
