import "server-only";

import { Octokit } from "@octokit/rest";
import { z } from "zod";

const target = { owner: "Reetaa99", repo: "3D-Beginner-Game-Roll-a-Ball" };
const fullName = `${target.owner}/${target.repo}`;
export const allowedRepositoryUrl = `https://github.com/${fullName}`;
export const githubRepositoryUrlSchema = z.literal(allowedRepositoryUrl);

const gitSha = z.string().regex(/^[a-f0-9]{40}$/i);
const repositorySchema = z.object({
  id: z.int().positive(),
  full_name: z.string(),
  description: z.string().nullable(),
  private: z.boolean(),
  default_branch: z.string().min(1),
});
const branchSchema = z.object({
  commit: z.object({
    sha: gitSha,
    commit: z.object({ tree: z.object({ sha: gitSha }) }),
  }),
});
const treeSchema = z.object({
  sha: gitSha,
  truncated: z.boolean(),
  tree: z.array(z.object({
    path: z.string().min(1),
    type: z.enum(["blob", "tree", "commit"]),
    mode: z.string(),
    sha: gitSha,
    size: z.int().nonnegative().optional(),
  })),
});

type ImportErrorCode =
  | "invalid_url"
  | "not_public"
  | "api_error"
  | "rate_limited"
  | "tree_truncated";

export class GitHubImportError extends Error {
  constructor(
    public readonly code: ImportErrorCode,
    message: string,
    public readonly details: {
      status?: number;
      retryAfterSeconds?: number;
      rateLimitResetAt?: number;
    } = {},
  ) {
    super(message);
    this.name = "GitHubImportError";
  }
}

const requestErrorSchema = z.object({
  status: z.number().optional(),
  message: z.string().optional(),
  response: z.object({ headers: z.record(z.string(), z.string()) }).optional(),
});

function headerInteger(value: string | undefined) {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

async function readGitHub<T>(schema: z.ZodType<T>, request: () => Promise<{ data: unknown }>) {
  let data: unknown;
  try {
    ({ data } = await request());
  } catch (error) {
    const upstream = requestErrorSchema.safeParse(error).data;
    const status = upstream?.status;
    const headers = upstream?.response?.headers;
    const retryAfterSeconds = headerInteger(headers?.["retry-after"]);
    const rateLimitResetAt = headerInteger(headers?.["x-ratelimit-reset"]);
    if (
      status === 429 ||
      (status === 403 && (
        headers?.["x-ratelimit-remaining"] === "0" ||
        retryAfterSeconds !== undefined ||
        /rate limit/i.test(upstream?.message ?? "")
      ))
    ) {
      throw new GitHubImportError("rate_limited", "GitHub rate limit reached. Try again later.", {
        status,
        retryAfterSeconds,
        rateLimitResetAt,
      });
    }

    // Do not expose Octokit request objects, headers, or response bodies to callers.
    throw new GitHubImportError("api_error", "GitHub could not complete the request.", { status });
  }

  const result = schema.safeParse(data);
  if (!result.success) {
    throw new GitHubImportError("api_error", "GitHub returned an unexpected response.");
  }
  return result.data;
}

function requestOptions() {
  return { redirect: "error" as const, signal: AbortSignal.timeout(10_000) };
}

function createGitHubClient(input: unknown) {
  if (!githubRepositoryUrlSchema.safeParse(input).success) {
    throw new GitHubImportError("invalid_url", "Only the configured HTTPS GitHub repository URL is allowed.");
  }

  const token = process.env.GITHUB_TOKEN?.trim();
  const quiet = () => {};
  return new Octokit({ auth: token || undefined, log: { debug: quiet, info: quiet, warn: quiet, error: quiet } });
}

async function readRepositoryMetadata(octokit: Octokit) {
  const repository = await readGitHub(repositorySchema, () =>
    octokit.rest.repos.get({ ...target, request: requestOptions() }),
  );
  if (repository.private) {
    throw new GitHubImportError("not_public", "Only public repositories can be imported.");
  }
  if (repository.full_name.toLowerCase() !== fullName.toLowerCase()) {
    throw new GitHubImportError("api_error", "GitHub returned an unexpected repository.");
  }

  const { commit } = await readGitHub(branchSchema, () =>
    octokit.rest.repos.getBranch({
      ...target,
      branch: repository.default_branch,
      request: requestOptions(),
    }),
  );

  return {
    id: repository.id,
    fullName: repository.full_name,
    url: allowedRepositoryUrl,
    description: repository.description,
    defaultBranch: repository.default_branch,
    commitSha: commit.sha,
    treeSha: commit.commit.tree.sha,
  };
}

export async function importRepository(input: unknown) {
  return readRepositoryMetadata(createGitHubClient(input));
}

export async function importRepositoryWithFiles(input: unknown) {
  const octokit = createGitHubClient(input);
  const repository = await readRepositoryMetadata(octokit);
  const tree = await readGitHub(treeSchema, () =>
    octokit.rest.git.getTree({
      ...target,
      tree_sha: repository.treeSha,
      recursive: "1",
      request: requestOptions(),
    }),
  );

  if (tree.sha !== repository.treeSha) {
    throw new GitHubImportError("api_error", "GitHub returned an unexpected tree.");
  }
  if (tree.truncated) {
    throw new GitHubImportError("tree_truncated", "GitHub returned an incomplete file list.");
  }

  // Keep regular files only: no directories, submodules, or symbolic links.
  const files = tree.tree
    .filter(({ type, mode }) => type === "blob" && (mode === "100644" || mode === "100755"))
    .map(({ path, sha, size }) => ({ path, blobSha: sha, sizeBytes: size ?? null }));

  return { ...repository, files };
}

/** Read only blobs identified by the validated Git tree, never URLs from source. */
export function createRepositoryBlobReader(input: unknown) {
  const octokit = createGitHubClient(input);
  const blobSchema = z.object({ sha: gitSha, encoding: z.literal("base64"), size: z.int().nonnegative(), content: z.string() });
  return async (sha: string, maxBytes: number) => {
    gitSha.parse(sha);
    const blob = await readGitHub(blobSchema, () => octokit.rest.git.getBlob({
      ...target, file_sha: sha, request: requestOptions(),
    }));
    if (blob.sha !== sha) throw new GitHubImportError("api_error", "GitHub returned an unexpected blob.");
    if (blob.size > maxBytes) return null;
    const bytes = Buffer.from(blob.content, "base64");
    if (bytes.length !== blob.size) throw new GitHubImportError("api_error", "GitHub returned an incomplete blob.");
    return bytes;
  };
}