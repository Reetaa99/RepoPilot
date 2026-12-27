import "server-only";

import { z } from "zod";
import { snapshotFields } from "./tools/schemas";

const scopeSchema = z.object(snapshotFields);

export function deploymentMode() {
  const mode = process.env.REPOPILOT_DEPLOYMENT_MODE;
  if (mode === "local" || (mode === undefined && process.env.VERCEL !== "1")) return "local";
  return mode === "hosted-demo" ? mode : "invalid";
}

export function demoScope() {
  const scope = scopeSchema.safeParse({
    repositoryId: process.env.DEMO_REPOSITORY_ID,
    commitSha: process.env.DEMO_COMMIT_SHA,
  });
  return scope.success ? scope.data : null;
}

export function localOnly() {
  return deploymentMode() === "local" ? null : Response.json({ error: "Not found." }, {
    status: 404, headers: { "Cache-Control": "no-store" },
  });
}