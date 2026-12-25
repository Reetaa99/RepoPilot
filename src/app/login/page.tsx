import { Suspense } from "react";

async function LoginError({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  if ((await searchParams).error !== "1") return null;
  return <p className="error" role="alert">Sign-in failed. Check your password or contact the administrator.</p>;
}

export default function Login({ searchParams }: PageProps<"/login">) {
  return <main className="shell">
    <section className="hero"><h1>Sign in to RepoPilot</h1></section>
    <form className="panel sidebar" action="/api/session" method="post">
      <input type="hidden" name="action" value="login" />
      <label htmlFor="password">Access password</label>
      <input id="password" name="password" type="password" autoComplete="current-password" required />
      <Suspense fallback={null}><LoginError searchParams={searchParams} /></Suspense>
      <button className="primary import-button" type="submit">Sign in</button>
    </form>
  </main>;
}