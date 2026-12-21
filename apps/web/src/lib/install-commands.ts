// GitHub raw on main until the domain is registered; install/ in the repo
// holds the scripts these commands download.
export const INSTALL_BASE_URL =
  "https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install";

// What the agent can reach on a host, with and without Docker.
export const AGENT_ACCESS_URL = "https://docs.limpet.sh/docs/core/agent-security#what-it-can-reach";

const PIPE_AGENT = `curl -fsSL ${INSTALL_BASE_URL}/agent.sh | sudo`;

export const PLATFORM_INSTALL_COMMAND = `curl -fsSL ${INSTALL_BASE_URL}/platform.sh | sudo sh`;

export const AGENT_INSTALL_EXAMPLE = `${PIPE_AGENT} sh -s -- --install-only --server URL && sudo limpet up`;

// shellQuote leaves plain values as they are and single-quotes anything else,
// so a pasted command can't run more than the installer.
export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

// version is this dashboard's release (releaseVersion in agent-image.ts), so
// the host gets the agent version the server runs, not whatever the latest
// release is by then. null leaves it out, and the script picks the latest.
export function agentInstallCommand(serverUrl: string, version: string | null): string {
  return [
    `${PIPE_AGENT} sh -s -- --install-only`,
    `  --server ${shellQuote(serverUrl)}${version ? ` --version ${shellQuote(version)}` : ""}`,
    "  && sudo limpet up",
  ].join(" \\\n");
}
