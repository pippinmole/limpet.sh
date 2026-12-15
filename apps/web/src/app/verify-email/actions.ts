"use server";
import { isAPIError } from "better-auth/api";
import { confirmVerification, requestVerification } from "@/lib/auth";
import { redirect } from "next/navigation";
import { getAccount } from "@/lib/viewer";

export async function verifyEmail(token: string) {
  if (!token || typeof token !== "string") return "invalid";
  try {
    return (await confirmVerification(token)) ? "verified" : "already";
  } catch (err) {
    if (!isAPIError(err)) throw err;
    return "invalid";
  }
}

export async function resendVerification() {
  const account = await getAccount();
  if (!account) redirect("/login");
  await requestVerification(account);
}
