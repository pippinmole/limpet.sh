const AGENT_IMAGE = "ghcr.io/pippinmole/limpet-agent";

// The release this dashboard belongs to, or null when it was built from
// source: main can be ahead of what is published. release.yml passes the
// version to apps/web/Dockerfile, which sets LIMPET_BUILD_VERSION.
export function releaseVersion(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const version = env.LIMPET_BUILD_VERSION ?? "";

  return /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}

// The agent image shown in the dashboard's install dialog: this dashboard's
// own release, so a bad newer one doesn't reach hosts that didn't choose it.
// Only a build from source shows :latest, which is always a published release.
//
// LIMPET_AGENT_IMAGE overrides it for self-hosters who mirror images into
// their own registry. Read on the server at request time (the install
// command comes from the issueEnrollmentToken server action), so it's a
// runtime setting of the web container, not baked into the bundle.
export function resolveAgentImage(env: Record<string, string | undefined> = process.env): string {
  return env.LIMPET_AGENT_IMAGE?.trim() || `${AGENT_IMAGE}:${releaseVersion(env) ?? "latest"}`;
}
