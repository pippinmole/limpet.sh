"use client";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resetPassword } from "../reset-password/actions";
import { forgotPassword } from "./actions";

export function RecoveryForm({ token }: { token?: string }) {
  const [state, action, pending] = useActionState<
    { ok: boolean; message: string } | null,
    FormData
  >(token ? resetPassword : forgotPassword, null);

  if (state?.ok)
    return (
      <p role="status" className="text-sm">
        {state.message}
      </p>
    );

  return (
    <form action={action} className="flex flex-col gap-4">
      {token ? (
        <>
          <input type="hidden" name="token" value={token} />
          <Label htmlFor="newPassword">New password</Label>
          <Input
            type="password"
            name="newPassword"
            id="newPassword"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
          />
        </>
      ) : (
        <>
          <Label htmlFor="email">Email address</Label>
          <Input type="email" name="email" id="email" autoComplete="email" required />
        </>
      )}
      {state && (
        <p role="alert" className="text-chatcn-red text-sm">
          {state.message}
        </p>
      )}
      <Button type="submit" disabled={pending}>
        {token ? "Reset password" : "Send reset link"}
      </Button>
    </form>
  );
}
