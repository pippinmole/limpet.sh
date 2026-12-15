import Link from "next/link";
import { redirect } from "next/navigation";
import { invitationIdFromNext } from "@/lib/organizations/invitation-link";
import { AuthShell } from "../login/auth-shell";
import { verifyEmail } from "./actions";

export const metadata = { referrer: "no-referrer" } as const;

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; next?: string }>;
}) {
  const { token, next } = await searchParams;
  const status = await verifyEmail(token ?? "");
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
      <Link href="/account" className="text-sm hover:underline">
        Go to your account
      </Link>
    </AuthShell>
  );
}
