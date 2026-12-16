import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { installHasUsers } from "@/lib/auth";
import { invitationIdFromNext, invitationLink } from "@/lib/organizations/invitation-link";

import { isHosted } from "@/lib/settings";

import { AuthShell } from "../login/auth-shell";
import { SignupForm } from "./signup-form";

export const metadata: Metadata = {
  title: "Sign up",
};

// Read the users table on every request: the page flips to "closed" as soon
// as the first account exists.
export const dynamic = "force-dynamic";

function signInLink(next?: string) {
  return (
    <p>
      Already have an account?{" "}
      <Link
        href={next ? "/login?next=" + encodeURIComponent(next) : "/login"}
        className="text-chatcn-fg font-medium hover:underline"
      >
        Sign in
      </Link>
    </p>
  );
}

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const id = invitationIdFromNext((await searchParams).next);

  if (id && (await invitationLink(id))) {
    const next = "/invite/" + id;

    return (
      <AuthShell
        title="Create your account"
        description="Use the email address that received the invitation. You'll verify it before joining."
        footer={signInLink(next)}
      >
        <SignupForm next={next} hosted={isHosted()} />
      </AuthShell>
    );
  }

  if (isHosted())
    return (
      <AuthShell
        title="Create your account"
        description="Verify your email to get started."
        footer={signInLink()}
      >
        <SignupForm hosted />
      </AuthShell>
    );

  if (await installHasUsers()) {
    return (
      <AuthShell
        title="Sign-up is closed"
        description="This install already has an administrator. Ask them to create an account for you."
        footer={signInLink()}
      >
        <Button asChild className="w-full">
          <Link href="/login">Go to sign in</Link>
        </Button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Set up limpet.sh"
      description="Create the first account. It becomes the owner, who adds everyone else."
      footer={signInLink()}
    >
      <SignupForm />
    </AuthShell>
  );
}
