"use client";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changeEmail } from "./actions";
import { resendVerification } from "../verify-email/actions";

export function EmailForm({
  email,
  verified,
  configured,
}: {
  email: string;
  verified: boolean;
  configured: boolean;
}) {
  const [state, action, pending] = useActionState(changeEmail, null);
  const [sent, resend, sending] = useActionState(async () => {
    await resendVerification();

    return true;
  }, false);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm break-all">
        {email} <span className="text-chatcn-fg-muted">{verified ? "Verified" : "Unverified"}</span>
      </p>
      {!verified && configured && (
        <form action={resend}>
          <Button variant="outline" disabled={sending || sent}>
            {sent ? "Verification email requested" : "Resend verification email"}
          </Button>
        </form>
      )}
      <form action={action} className="flex flex-col gap-3">
        <Label htmlFor="email">New email address</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required />
        <Label htmlFor="current">Current password</Label>
        <Input
          id="current"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
        {state && (
          <p className="text-sm" role={state.ok ? "status" : "alert"}>
            {state.message}
          </p>
        )}
        <Button variant="outline" disabled={pending} className="self-start">
          {configured ? "Send confirmation link" : "Change email address"}
        </Button>
      </form>
    </div>
  );
}
