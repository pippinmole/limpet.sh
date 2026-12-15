import Link from "next/link";
import { redirect } from "next/navigation";
import { invitationIdFromNext } from "@/lib/organizations/invitation-link";
import { Button } from "@/components/ui/button";
import { isHosted } from "@/lib/settings";
import { getAccount, landingPath } from "@/lib/viewer";
import { AuthShell } from "../login/auth-shell";
import { requestMyVerification, verifyEmail } from "./actions";

export const metadata = { referrer: "no-referrer" } as const;

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; next?: string }>;
}) {
  const { token, next } = await searchParams;
  const status = await verifyEmail(token ?? "");

  if (isHosted() && !token) {
    const account = await getAccount();

    if (account?.emailVerified) redirect(await landingPath(account.userId));

    return (
      <AuthShell
        title="Verify your email address"
        description="Open the link in your inbox to continue."
        footer={<Link href="/login">Sign in</Link>}
      >
        {account && (
          <form action={requestMyVerification}>
            <Button type="submit">Send verification email</Button>
          </form>
        )}
      </AuthShell>
    );
  }

  const invitationId = invitationIdFromNext(next);

  if (invitationId && status !== "invalid") redirect("/invite/" + invitationId);

  return (
    <AuthShell
      title="Verify your email address"
      description={
        status === "verified"
          ? "Your email address is verified."
          : status === "already"
            ? "Your email address is already verified."
            : "This link is invalid or expired. Sign in and request a new link from your account."
      }
      footer={<Link href="/login">Sign in</Link>}
    >
      <Link href={isHosted() ? "/new" : "/account"} className="text-sm hover:underline">
        {isHosted() ? "Continue to upkeep.sh" : "Go to your account"}
      </Link>
    </AuthShell>
  );
}
