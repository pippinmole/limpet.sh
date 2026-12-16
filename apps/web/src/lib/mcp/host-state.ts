import type { HostHealthState } from "@/lib/queries-overview";

import { hostVulnsUnknown, type MissingData } from "./data-status";

// A host's health as the MCP tools give it: the Overview's state
// (getEstateHealth), except that the dashboard's "ok" also covers hosts
// limpet.sh doesn't know enough about. Here those are "unknown". For tools
// that asked for HOST_VULN_SOURCES and reboot:host.

// Worst first.
export const HOST_STATES = [
  "kev",
  "critical",
  "reboot",
  "stale",
  "waiting",
  "unknown",
  "ok",
] as const satisfies readonly (HostHealthState | "unknown")[];

export type HostState = (typeof HOST_STATES)[number];

export const hostStateOf = (state: HostHealthState, missing: MissingData): HostState =>
  state === "ok" && missing.length ? "unknown" : state;

export const stateRank = (s: HostState) => HOST_STATES.indexOf(s);

// A count of 0 vulnerabilities only means that when they could be known.
// Ones that are known stay, next to what is missing.
export const vulnCount = (n: number, missing: MissingData): number | null =>
  n === 0 && hostVulnsUnknown(missing) ? null : n;
