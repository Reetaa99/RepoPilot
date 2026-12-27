import { Suspense } from "react";
import { Brand, Icon } from "../../components/ui";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { deploymentMode } from "../../lib/deployment";

async function LoginError({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  if ((await searchParams).error !== "1") return null;
  return (
    <p className="error" role="alert">
      Sign-in failed. Check your password or contact the administrator.
    </p>
  );
}

export default function Login({ searchParams }: PageProps<"/login">) {
  return (
    <Suspense fallback={null}>
      <LoginForm searchParams={searchParams} />
    </Suspense>
  );
}

async function LoginForm({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  await connection();
  if (deploymentMode() !== "local") redirect("/");
  return (
    <main className="login">
      <form className="card" action="/api/session" method="post">
        <Brand />
        <h1>Sign in to your workspace</h1>
        <p>Enter your local access password to continue.</p>
        <input type="hidden" name="action" value="login" />
        <label htmlFor="password">Access password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required />
        <Suspense fallback={null}>
          <LoginError searchParams={searchParams} />
        </Suspense>
        <button className="primary" type="submit">
          Sign in <Icon name="lock" />
        </button>
      </form>
    </main>
  );
}
