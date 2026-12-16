import { AGENT_VERSION } from "./agent-image";

// GitHub raw on main until the domain is registered; install/ in the repo
// holds the scripts these commands download.
export const INSTALL_BASE_URL =
  "https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install";

// What the agent can reach on a host, with and without Docker.
export const AGENT_ACCESS_URL = "https://github.com/pippinmole/limpet.sh#on-the-host";

const PIPE_AGENT = `curl -fsSL ${INSTALL_BASE_URL}/agent.sh | sudo`;

export const PLATFORM_INSTALL_COMMAND = `curl -fsSL ${INSTALL_BASE_URL}/platform.sh | sudo sh`;

export const AGENT_INSTALL_EXAMPLE = `${PIPE_AGENT} LIMPET_SERVER=URL LIMPET_TOKEN=… sh`;

// shellQuote leaves plain values as they are and single-quotes anything else,
// so a pasted command can't run more than the installer.
export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

// Pins this dashboard's release, so the host gets the agent version the
// server runs, not whatever main has moved on to.
export function agentInstallCommand(
  serverUrl: string,
  token: string,
  version: string = AGENT_VERSION,
): string {
  return [
    PIPE_AGENT,
    `  LIMPET_SERVER=${shellQuote(serverUrl)}`,
    `  LIMPET_TOKEN=${shellQuote(token)}`,
    `  LIMPET_VERSION=${shellQuote(version)}`,
    "  sh",
  ].join(" \\\n");
}
