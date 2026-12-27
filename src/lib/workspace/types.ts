export type Snapshot = {
  id: string;
  fullName: string;
  commitSha: string;
  chunks: number;
};

export type ImportEvent =
  | { type: "stage"; stage: "discovering" | "reading" | "embedding"; completed?: number; total?: number }
  | { type: "complete"; snapshot: Snapshot; inserted: number; reused: number; failed: number }
  | { type: "error"; message: string };

export type Citation = { id: number; path: string; startLine: number; endLine: number; commitSha: string; excerpt?: string };
export type ChatAnswer = { status: "answered" | "insufficient_context"; answer: string; citations: Citation[]; vectorStatus: string };

export function citationHref(snapshot: Snapshot, citation: Citation) {
  const segments = citation.path.split("/");
  if (!/^[\w.-]+\/[\w.-]+$/.test(snapshot.fullName) || snapshot.fullName.split("/").some((s) => s === "." || s === "..") ||
    !/^[a-f0-9]{40}$/.test(snapshot.commitSha) || citation.commitSha !== snapshot.commitSha ||
    segments.some((s) => !s || s === "." || s === "..") ||
    !Number.isSafeInteger(citation.startLine) || !Number.isSafeInteger(citation.endLine) ||
    citation.startLine < 1 || citation.endLine < citation.startLine) return null;
  const { startLine, endLine } = citation;
  return `https://github.com/${snapshot.fullName}/blob/${snapshot.commitSha}/${segments.map(encodeURIComponent).join("/")}#L${startLine}${endLine === startLine ? "" : `-L${endLine}`}`;
}