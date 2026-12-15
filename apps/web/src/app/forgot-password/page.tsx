import Link from "next/link";
import { emailConfigured } from "@/lib/email";
import { AuthShell } from "../login/auth-shell";
import { RecoveryForm } from "./recovery-form";

export const dynamic = "force-dynamic";

export default function ForgotPasswordPage() {
  const configured = emailConfigured();

  return (
    <AuthShell
      title="Forgot password?"
      description={
        configured
          ? "Enter your email address to request a password reset link."
          : "Ask an administrator to reset your password."
      }
      footer={<Link href="/login">Back to sign in</Link>}
    >
      {configured && <RecoveryForm />}
    </AuthShell>
  );
}
