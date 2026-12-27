import { allowedRepositoryUrl } from "./supported-repository";

export const demoQueryLimit = 160;

export type DemoHit = { path: string; startLine: number; endLine: number; excerpt: string; href: string };

export function pinnedSourceLink(commitSha: string, path: string, startLine: number, endLine: number) {
  return `${allowedRepositoryUrl}/blob/${commitSha}/${path.split("/").map(encodeURIComponent).join("/")}#L${startLine}-L${endLine}`;
}

export const recordedExample = {
  label: "Recorded Chat example — not live AI",
  commitSha: "af25b8038dce352c07e00bdc6f511ffbc0588619",
  question: "How are pickups collected?",
  answer: "In the recorded run, the answer identified the trigger handler: when the player enters a collider tagged PickUp, it deactivates the pickup, increments the count, and refreshes the UI.",
  path: "Assets/Scripts/PlayerController.cs", startLine: 50, endLine: 58,
} as const;