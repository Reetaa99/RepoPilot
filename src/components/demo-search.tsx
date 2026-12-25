"use client";

import { useState, type FormEvent } from "react";
import { demoQueryLimit, type DemoHit } from "../lib/demo-content";

export function DemoSearch() {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<DemoHit[] | null>(null);
  const [error, setError] = useState(false);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !query.trim()) return;
    setBusy(true);
    setResults(null);
    setError(false);
    try {
      const response = await fetch("/api/demo/search", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: query.trim() }), signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("Search unavailable");
      const { results } = await response.json() as { results: DemoHit[] };
      setResults(results);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel sidebar" aria-labelledby="keyword-search">
    <h2 id="keyword-search">Keyword search</h2>
    <form onSubmit={search}>
      <label htmlFor="demo-query">Find source by keyword or identifier</label>
      <input id="demo-query" type="search" value={query} maxLength={demoQueryLimit} placeholder="Try PickUp or SetCountText"
        onChange={(event) => setQuery(event.target.value)} required />
      <button type="submit" className="primary import-button" disabled={busy || !query.trim()}>{busy ? "Searching…" : "Search"}</button>
    </form>
    {error && <p role="alert" className="notice error">Demo search is unavailable. Try again later.</p>}
    {results && <div aria-live="polite">
      <p className="notice">{results.length ? `${results.length} source result${results.length === 1 ? "" : "s"}` : "No matching source. Try a code identifier."}</p>
      {results.map(({ path, startLine, endLine, excerpt, href }) => <article key={href} className="turn">
        <p className="citations"><a href={href} target="_blank" rel="noreferrer">{path}:{startLine}–{endLine}</a></p>
        <pre className="notice overflow-x-auto"><code>{excerpt}</code></pre>
      </article>)}
    </div>}
  </section>;
}