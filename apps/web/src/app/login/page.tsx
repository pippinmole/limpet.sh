import type { Metadata } from "next";
import Link from "next/link";

import { emailConfigured } from "@/lib/email";
import { invitationIdFromNext } from "@/lib/organizations/invitation-link";
import { installHasUsers } from "@/lib/auth";
import { oauthQueryFrom, type PageSearchParams } from "@/lib/oauth-query";

import { isHosted } from "@/lib/settings";

import { AuthShell } from "./auth-shell";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "Sign in",
};

export const dynamic = "force-dynamic";

// Sign-up is offered for the first account or through an invitation.
//
// An MCP client's authorization request lands here (as signed query
// parameters) when the user isn't signed in; signing in continues it
// (lib/oauth-query.ts).
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<PageSearchParams>;
}) {
  const [bootstrapping, oauthQuery] = await Promise.all([
    installHasUsers().then((has) => !has),
    searchParams.then(oauthQueryFrom),
  ]);
  const id = oauthQuery ? null : invitationIdFromNext((await searchParams).next);
  const next = id ? "/invite/" + id : undefined;

  return (
    <AuthShell
      title="Sign in"
      description={
        oauthQuery
          ? "Sign in to connect an app to limpet.sh."
          : "Welcome back. Sign in to see your estate."
      }
      footer={
        next ? (
          <Link
            href={"/signup?next=" + encodeURIComponent(next)}
            className="text-chatcn-fg font-medium hover:underline"
          >
            Create an account for this invitation
          </Link>
        ) : isHosted() ? (
          <Link href="/signup" className="text-chatcn-fg font-medium hover:underline">
            Create an account
          </Link>
        ) : bootstrapping ? (
          <p>
            New install?{" "}
            <Link href="/signup" className="text-chatcn-fg font-medium hover:underline">
              Create the first account
            </Link>
          </p>
        ) : (
          <p>No account? Ask an administrator to create one.</p>
        )
      }
    >
      <LoginForm hosted={isHosted()} next={next} oauthQuery={oauthQuery} />
      {emailConfigured() && (
        <Link className="mt-4 block text-center text-sm hover:underline" href="/forgot-password">
          Forgot password?
        </Link>
      )}
    </AuthShell>
  );
}
