"use server";
import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import { authServer } from "@/lib/auth";
import { emailConfigured } from "@/lib/email";

export async function forgotPassword(_prev: unknown, data: FormData) {
  if (!emailConfigured())
    return { ok: false, message: "Ask an administrator to reset your password." };

  const email = String(data.get("email") ?? "")
    .trim()
    .toLowerCase();

  try {
    await authServer.api.requestPasswordReset({ body: { email }, headers: await headers() });
  } catch (err) {
    if (!isAPIError(err)) throw err;
  }

  return {
    ok: true,
    message: "If there is an account for that address, check your email for a password reset link.",
  };
}
