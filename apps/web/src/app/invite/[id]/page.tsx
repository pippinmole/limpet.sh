import Link from "next/link";
import { redirect } from "next/navigation";

import { AuthShell } from "@/app/login/auth-shell";
import { Button } from "@/components/ui/button";
import { emailConfigured } from "@/lib/email";
import { invitationLink } from "@/lib/organizations/invitation-link";
import { THROTTLED } from "@/lib/throttle";
import { ROLE_LABELS } from "@/lib/roles";
import { getAccount } from "@/lib/viewer";

import { joinOrganization, signOutForInvitation, verifyForInvitation } from "./actions";

export const metadata = { title: "Organization invitation", referrer: "no-referrer" } as const;

export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ sent?: string; ownerLimit?: string }>;
}) {
  const { id } = await params;
  const account = await getAccount();
  const invitation = await invitationLink(id, account?.email);
  const home = (
    <Link href="/" className="hover:underline">
      Back to upkeep.sh
    </Link>
  );

  if (!invitation)
    return (
      <AuthShell
        title="This invitation is no longer valid."
        description="Ask an administrator to send you a new invitation."
        footer={null}
      >
        {home}
      </AuthShell>
    );

  const next = encodeURIComponent("/invite/" + id);

  if (!account)
    return (
      <AuthShell
        title="Organization invitation"
        description="Sign in or create an account using the address that received the invitation."
        footer={home}
      >
        <div className="flex flex-col gap-3">
          <Button asChild>
            <Link href={"/login?next=" + next}>Sign in</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href={"/signup?next=" + next}>Create an account</Link>
          </Button>
        </div>
      </AuthShell>
    );

  const signOut = (
    <form action={signOutForInvitation.bind(null, id)}>
      <Button type="submit" variant="outline">
        Sign out
      </Button>
    </form>
  );

  if (!invitation.matches)
    return (
      <AuthShell
        title="This invitation was sent to a different address."
        description="Sign out and use the account that received this invitation."
        footer={home}
      >
        {signOut}
      </AuthShell>
    );

  if (account.mustChangePassword) redirect("/change-password?next=" + next);

  if (!account.emailVerified) {
    const sent = (await searchParams).sent;

    return (
      <AuthShell
        title="Verify your email address"
        description={
          sent === "limited"
            ? THROTTLED
            : sent
              ? "Check your inbox. The verification link will bring you back to this invitation."
              : "Verify your address before joining this organization."
        }
        footer={signOut}
      >
        {emailConfigured() ? (
          <form action={verifyForInvitation.bind(null, id)}>
            <Button type="submit" className="w-full">
              {sent ? "Re-send verification email" : "Send verification email"}
            </Button>
          </form>
        ) : (
          <p>Ask an administrator to configure email.</p>
        )}
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={"Join " + invitation.organization + "?"}
      description={
        "You've been invited as " +
        (invitation.role === "member" ? "a " : "an ") +
        ROLE_LABELS[invitation.role].toLowerCase() +
        ". If you're already a member, you'll keep your current role."
      }
      footer={home}
    >
      {(await searchParams).ownerLimit === "1" && (
        <p role="alert">You can own up to three organizations.</p>
      )}
      <form action={joinOrganization.bind(null, id)}>
        <Button className="w-full" type="submit">
          Accept invitation
        </Button>
      </form>
    </AuthShell>
  );
}
