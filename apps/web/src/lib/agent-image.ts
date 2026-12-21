// The agent image shown in the dashboard's install dialog. The one place
// the web app pins it: bump it (and agent/docker-compose.example.yml's
// `image:` line) with `scripts/check-version-pins.sh --set X.Y.Z`, and
// release.yml refuses a `vX.Y.Z` tag that doesn't match both
// (docs/RELEASING.md). Always an exact version, never `:latest`, so a bad
// release doesn't reach hosts that didn't choose it.
export const DEFAULT_AGENT_IMAGE = "ghcr.io/pippinmole/limpet-agent:0.3.2";

// The release this dashboard belongs to; the host install command pins it.
export const AGENT_VERSION = DEFAULT_AGENT_IMAGE.slice(DEFAULT_AGENT_IMAGE.lastIndexOf(":") + 1);

// LIMPET_AGENT_IMAGE overrides it for self-hosters who mirror images into
// their own registry. Read on the server at request time (the install
// command comes from the issueEnrollmentToken server action), so it's a
// runtime setting of the web container, not baked into the bundle.
export function resolveAgentImage(env: Record<string, string | undefined> = process.env): string {
  return env.LIMPET_AGENT_IMAGE?.trim() || DEFAULT_AGENT_IMAGE;
}
