"use server";

import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authServer } from "@/lib/auth";
import { jsonHeaders, oauthRedirectUrl, oauthRequest } from "@/lib/oauth-query";
import { invitationIdFromNext } from "@/lib/organizations/invitation-link";
import { THROTTLED } from "@/lib/throttle";
import { isHosted } from "@/lib/settings";
import { landingPath } from "@/lib/viewer";

export type SignInState = { error: string | null; username?: string };

// useActionState action. Bad credentials come back as { error }; anything
// that isn't a Better Auth APIError propagates. The session cookie is set by
// the nextCookies plugin, and the redirect stays outside the try so Next's
// redirect throw is never swallowed.
//
// With an oauth_query (an MCP client's authorization request, see
// lib/oauth-query.ts), the OAuth provider's sign-in hook checks its signature
// and continues the request: the answer is the consent page, or the client's
// redirect URI when the user already consented.
export async function signInWithPassword(
  _prev: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const username = String(formData.get("username") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const oauthQuery = String(formData.get("oauth_query") ?? "");
  const byEmail = username.includes("@");

  if (isHosted() && !byEmail) return { error: "Enter your email address.", username };

  let result;

  try {
    const h = oauthQuery ? jsonHeaders(await headers()) : await headers();
    const endpoint = byEmail ? "/sign-in/email" : "/sign-in/username";
    const options = { headers: h, ...(oauthQuery ? { request: oauthRequest(endpoint, h) } : {}) };
    const body = { password, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) };

    result = byEmail
      ? await authServer.api.signInEmail({
          ...options,
          body: { ...body, email: username.toLowerCase() },
        })
      : await authServer.api.signInUsername({ ...options, body: { ...body, username } });
  } catch (err) {
    if (isAPIError(err)) return { error: signInError(err.body), username };

    throw err;
  }

  // Called with a Request, Better Auth answers a failed sign-in with an error
  // Response instead of throwing.
  if (result instanceof Response && !result.ok) {
    return { error: signInError(await result.json().catch(() => null)), username };
  }

  if (!oauthQuery && "user" in result) {
    const id = invitationIdFromNext(formData.get("next"));

    redirect(id ? "/invite/" + id : await landingPath(result.user.id));
  }

  const next = await oauthRedirectUrl(result);

  if (!next) {
    return {
      error:
        "Signed in, but the connection request could not continue. Start it again from your app.",
      username,
    };
  }

  redirect(next);
}

function signInError(body: { code?: unknown; error?: unknown } | null | undefined): string {
  if (
    body?.code === "INVALID_USERNAME_OR_PASSWORD" ||
    body?.code === "INVALID_EMAIL_OR_PASSWORD" ||
    body?.code === "INVALID_EMAIL"
  )
    return "Wrong username, email or password.";

  if (body?.code === "ATTEMPT_LIMIT") return THROTTLED;

  if (body?.code === "ACCOUNT_DISABLED") return "This account is disabled. Ask an administrator.";

  if (body?.error === "invalid_signature")
    return "This sign-in link has expired. Start the connection again from your app.";

  return "Could not sign in. Please try again.";
}
