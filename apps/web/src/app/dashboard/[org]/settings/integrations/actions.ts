"use server";

import { isAPIError } from "better-auth/api";

import { authServer } from "@/lib/auth";
import { pool } from "@/lib/db";
import { refreshOrganization } from "@/lib/organizations/refresh";
import { orRefusal, requireActionViewer } from "@/lib/viewer";

import { revokeConsent, type RevokeResult } from "./revoke";
import { createToken, type CreateTokenResult, revokeToken } from "./tokens";

// Settings > Integrations server actions. Members and admins both get
// here; each action checks what the viewer may do itself (revoke.ts,
// tokens.ts), whatever the UI offers.

// Connected apps: Revoke. revokeConsent loads the consent and lets a member
// revoke only their own.
export async function revokeConnectedApp(org: string, consentId: string): Promise<RevokeResult> {
  const viewer = await orRefusal(requireActionViewer(org));

  if ("ok" in viewer) return viewer;

  const client = await pool.connect();
  let res: RevokeResult;

  try {
    res = await revokeConsent(client, viewer, consentId);
  } finally {
    client.release();
  }

  if (res.ok) refreshOrganization();

  return res;
}

// API tokens: Create, for the viewer. The token comes back once, for the
// dialog to show; only its hash is stored.
export async function createApiToken(org: string, input: unknown): Promise<CreateTokenResult> {
  const viewer = await orRefusal(requireActionViewer(org));

  if ("ok" in viewer) return viewer;

  let res: CreateTokenResult;

  try {
    res = await createToken((body) => authServer.api.createApiKey({ body }), pool, viewer, input);
  } catch (err) {
    if (isAPIError(err)) return { ok: false, error: err.message || "Couldn't create the token." };

    throw err;
  }

  if (res.ok) refreshOrganization();

  return res;
}

// API tokens: Revoke. Members revoke their own, admins anyone's.
export async function revokeApiToken(org: string, tokenId: string): Promise<RevokeResult> {
  const viewer = await orRefusal(requireActionViewer(org));

  if ("ok" in viewer) return viewer;

  const res = await revokeToken(pool, viewer, tokenId);

  if (res.ok) refreshOrganization();

  return res;
}
