import Link from "next/link";
import { AuthShell } from "../login/auth-shell";
import { verifyEmail } from "./actions";

export const metadata = { referrer: "no-referrer" } as const;

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const status = await verifyEmail(token ?? "");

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
