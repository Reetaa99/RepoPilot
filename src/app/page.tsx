import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Workspace } from "../components/workspace";
import { sessionCookie, validSession } from "../lib/auth/session";
import { allowedRepositoryUrl } from "../lib/github/import-repository";

export default function Home() {
  return <Suspense fallback={null}><AdminWorkspace /></Suspense>;
}

async function AdminWorkspace() {
  await connection(); // Session expiry uses the request-time clock, not the prerender clock.
  if (!validSession((await cookies()).get(sessionCookie)?.value)) redirect("/login");
  return <>
    <form className="shell session-toolbar" action="/api/session" method="post">
      <button className="link-button" name="action" value="logout">Sign out</button>
    </form>
    <Workspace repositoryUrl={allowedRepositoryUrl} />
  </>;
}