export const supportedRepository = { owner: "Reetaa99", repo: "3D-Beginner-Game-Roll-a-Ball" } as const;
export const allowedRepositoryUrl = `https://github.com/${supportedRepository.owner}/${supportedRepository.repo}`;

// The hosted demo above still uses its recorded Unity snapshot.
export const localShowcase = {
  owner: "axios",
  repo: "axios",
  url: "https://github.com/axios/axios",
  commitSha: "c044b62edc4eca49a19928a12cd480d706054e9f",
  files: 79,
  chunks: 196,
  bytes: 362_401,
} as const;

export const expressShowcase = {
  owner: "expressjs", repo: "express", url: "https://github.com/expressjs/express",
  commitSha: "cf6722bf89a86905281d9160b6482e08166b5ef0", files: 7, chunks: 42, bytes: 70_470,
} as const;

export function findLocalShowcase(url: unknown) {
  return [localShowcase, expressShowcase].find((target) => target.url === url);
}