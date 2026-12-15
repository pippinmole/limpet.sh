import { orgPath } from "./path";

// Only these section paths are portable. A detail page can contain
// private IDs, repository names or other organization-specific data.
const sections = new Set([
  "/agents",
  "/alerts",
  "/alerts/log",
  "/attention",
  "/hosts",
  "/images",
  "/packages",
  "/reports",
  "/settings",
  "/settings/alert-rules",
  "/settings/channels",
  "/settings/general",
  "/settings/integrations",
  "/settings/integrations/activity",
  "/settings/integrations/api-tokens",
  "/settings/integrations/connected-apps",
  "/settings/members",
  "/swarm",
  "/vulnerabilities",
]);

export function switchPath(pathname: string, from: string, to: string): string {
  const root = orgPath(from);
  const section = pathname.startsWith(root + "/") ? pathname.slice(root.length) : "";

  return orgPath(to, sections.has(section) ? section : "");
}
