"use server";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth, authServer } from "@/lib/auth";
import { pool } from "@/lib/db";
import { oauthChoice } from "@/lib/oauth-organization";
import { jsonHeaders, oauthRedirectUrl, oauthRequest } from "@/lib/oauth-query";
import { isUuid } from "@/lib/queries-inventory";
import { requireAccount } from "@/lib/viewer";

export async function chooseOrganization(
  _prev: string | null,
  data: FormData,
): Promise<string | null> {
  const account = await requireAccount();
  const session = await auth();
  const workspaceId = String(data.get("workspaceId") ?? "");
  const oauth_query = String(data.get("oauth_query") ?? "");
  const error = "Could not complete the request. Start the connection again from your app.";

  if (
    !session ||
    !isUuid(workspaceId) ||
    !(await verifyOAuthQueryParams(oauth_query, process.env.BETTER_AUTH_SECRET ?? ""))
  )
    return error;

  const { rowCount } = await pool.query(
    `UPDATE sessions SET active_workspace_id=$1
 WHERE id=$2 AND user_id=$3 AND EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$3)`,
    [workspaceId, session.session.id, account.userId],
  );

  if (!rowCount) return error;

  const h = jsonHeaders(await headers());
  let url;

  try {
    const result = await oauthChoice.run(workspaceId, () =>
      authServer.api.oauth2Continue({
        body: { postLogin: true, oauth_query },
        headers: h,
        request: oauthRequest("/oauth2/continue", h),
      }),
    );

    url = await oauthRedirectUrl(result);
  } catch (err) {
    if (isAPIError(err)) return error;

    throw err;
  }

  if (!url) return error;

  redirect(url);
}
