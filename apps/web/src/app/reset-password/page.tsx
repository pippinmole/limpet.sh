import Link from "next/link";
import { emailConfigured } from "@/lib/email";
import { AuthShell } from "../login/auth-shell";
import { RecoveryForm } from "../forgot-password/recovery-form";

export const metadata = { referrer: "no-referrer" } as const;

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && token && emailConfigured();

  return (
    <AuthShell
      title="Reset password"
      description={
        valid
          ? "Choose a new password of at least 8 characters."
          : "This link is invalid. Request another password reset."
      }
      footer={<Link href="/login">Back to sign in</Link>}
    >
      {valid && <RecoveryForm token={token} />}
      <Link href="/forgot-password" className="block mt-4 text-sm hover:underline">
        Request a new link
      </Link>
    </AuthShell>
  );
}
