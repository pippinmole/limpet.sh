/// <reference types="bun" />

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";

import { startApp, type AppServer } from "./app-server";
import { addMember, cleanup, createUser, createWorkspace, signIn, testPool } from "./harness";

let app: AppServer;
const redirectUri = "http://127.0.0.1:9876/callback";
const resource = process.env.BETTER_AUTH_URL + "/api/mcp";
beforeAll(async () => {app = await startApp();}, 35000);
afterAll(async () => {await app?.stop(); await cleanup();});

async function setup() {
  const user = await createUser();
  const cookie = await signIn(user);
  const clientId = randomUUID();
  await testPool.query(
    `INSERT INTO oauth_clients (client_id, user_id, name, redirect_uris, token_endpoint_auth_method,
        grant_types, response_types, scopes, require_pkce)
     VALUES ($1,$2,'Test client',$3,'none','["authorization_code","refresh_token"]','["code"]','["mcp:read","offline_access"]',true)`,
    [clientId,user.id,JSON.stringify([redirectUri])]);
  const alpha = await createWorkspace("Alpha team");
  await addMember(alpha.id,user.id,"owner");

  async function begin() {
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      client_id:clientId, redirect_uri:redirectUri, response_type:"code",scope:"mcp:read offline_access",resource,
      code_challenge:createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method:"S256",state:randomUUID()
    });
    const response = await app.get("/api/auth/oauth2/authorize?"+query,cookie);
    return {url: await locationOf(response), verifier};
  }
  return {user,cookie,clientId,alpha,begin};
}

async function locationOf(response:Response) {
  const location=response.headers.get("location");
  if(!location) throw new Error(response.status+" "+(await response.text()).slice(0,500));
  return new URL(location,app.origin);
}

test("one organization skips selection and the consent names it",async()=>{
  const {begin,cookie}=await setup();
  const {url}=await begin();
  console.log(url.search);
  expect(url.pathname).toBe("/oauth/consent");
  expect(await (await app.get(url.pathname+url.search,cookie)).text()).toContain("Alpha team");
});
