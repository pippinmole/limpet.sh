"use server";
import { isAPIError } from "better-auth/api";
import { confirmVerification, requestVerification } from "@/lib/auth";
import { confirmEmailChange } from "@/lib/change-email";
import { requireAccount } from "@/lib/viewer";

export async function verifyEmail(token: string) {
  if (!token || typeof token !== "string") return "invalid";

  if (token.startsWith("change-"))
    return (await confirmEmailChange(await requireAccount(), token)) ? "verified" : "invalid";

  try {
    return (await confirmVerification(token)) ? "verified" : "already";
  } catch (err) {
    if (!isAPIError(err)) throw err;

    return "invalid";
  }
}

export async function resendVerification() {
  await requestVerification(await requireAccount());
}
