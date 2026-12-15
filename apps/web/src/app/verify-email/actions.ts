"use server";
import { THROTTLED } from "@/lib/throttle";
import { isAPIError } from "better-auth/api";
import { confirmVerification, requestVerification } from "@/lib/auth";
import { confirmEmailChange } from "@/lib/change-email";
import { redirect } from "next/navigation";
import { getAccount, requireAccount } from "@/lib/viewer";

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

export async function requestMyVerification() {
  "use server";
  await resendVerification();
}

export async function resendVerification() {
  const account = await getAccount();
  if (!account) redirect("/login");
  try {
    await requestVerification(account);
    return "Verification email requested";
  } catch (err) {
    if (isAPIError(err) && err.body?.code === "ATTEMPT_LIMIT") return THROTTLED;
    throw err;
  }
}
