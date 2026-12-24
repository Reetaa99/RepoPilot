export type SearchScope = {
  /** The internal ID of a repository snapshot, not the GitHub repository ID. */
  repositoryId: string;
  commitSha: string;
};

export type SearchChunk = {
  id: string;
  path: string;
  start_line: number;
  end_line: number;
  commitSha: string;
  content: string;
};