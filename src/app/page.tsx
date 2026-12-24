import { Workspace } from "../components/workspace";
import { allowedRepositoryUrl } from "../lib/github/import-repository";

export default function Home() {
  return <Workspace repositoryUrl={allowedRepositoryUrl} />;
}