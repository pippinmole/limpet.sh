"use server";
import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import { authServer } from "@/lib/auth";
import { emailConfigured } from "@/lib/email";
import { validatePassword } from "@/lib/organizations/member-input";

export async function resetPassword(_prev: unknown, data: FormData) {
  if (!emailConfigured())
    return { ok: false, message: "Ask an administrator to reset your password." };

  const token = String(data.get("token") ?? "");
  const newPassword = String(data.get("newPassword") ?? "");
  const error = validatePassword(newPassword);

  if (error) return { ok: false, message: error };

  try {
    await authServer.api.resetPassword({ body: { token, newPassword }, headers: await headers() });
  } catch (err) {
    if (!isAPIError(err)) throw err;

    return {
      ok: false,
      message: "This link is invalid or expired. Request another password reset.",
    };
  }

  return { ok: true, message: "Password changed. Sign in with your new password." };
}
