import {
  BellRingIcon,
  LayoutGridIcon,
  type LucideIcon,
  PackageIcon,
  ServerIcon,
  ShieldAlertIcon,
} from "@limpet/ui/lib/chatcn-icons";
import { Boxes, Container, FileChartColumn, RadioTower } from "lucide-react";

import type { NavBadgeKey, NavBadgeTone, NavCounts, NavGroup } from "./types";

// The one nav tree, read by the sidebar and the command menu. Urls are
// inside the organization. Badges mean "needs action", never totals (docs/design/ux-overhaul.md).
export interface NavConfigItem {
  title: string;
  url: string;
  icon: LucideIcon;
  // Extra words the command menu matches on.
  keywords?: string[];
  badge?: { key: NavBadgeKey; tone: NavBadgeTone };
  // Shown only when a host is in a Swarm.
  swarmOnly?: boolean;
}

export interface NavConfigGroup {
  title?: string;
  items: NavConfigItem[];
}

export const navConfig: NavConfigGroup[] = [
  {
    items: [{ title: "Overview", url: "/", icon: LayoutGridIcon }],
  },
  {
    title: "Security",
    items: [
      {
        title: "Vulnerabilities",
        url: "/vulnerabilities",
        icon: ShieldAlertIcon,
        keywords: ["cve", "kev", "advisories", "findings"],
        badge: { key: "vulnsUrgent", tone: "critical" },
      },
    ],
  },
  {
    title: "Estate",
    items: [
      // Hosts are the machines, Agents the collectors (DOMAIN_MODEL.md
      // §3.1, §4, Q15).
      {
        title: "Hosts",
        url: "/hosts",
        icon: ServerIcon,
        keywords: ["servers", "machines", "vps"],
        badge: { key: "staleHosts", tone: "warning" },
      },
      {
        title: "Images",
        url: "/images",
        icon: Container,
        keywords: ["docker", "containers", "registry"],
      },
      { title: "Packages", url: "/packages", icon: PackageIcon },
      // Last, so nothing jumps when it appears.
      {
        title: "Swarm",
        url: "/swarm",
        icon: Boxes,
        keywords: ["docker", "services", "cluster"],
        swarmOnly: true,
      },
    ],
  },
  {
    title: "Operations",
    items: [
      {
        title: "Alerts",
        url: "/alerts",
        icon: BellRingIcon,
        keywords: ["firing", "notifications", "delivery log"],
        badge: { key: "firingAlerts", tone: "warning" },
      },
      {
        title: "Reports",
        url: "/reports",
        icon: FileChartColumn,
        keywords: ["schedules", "patch list"],
      },
      {
        title: "Limpets",
        url: "/agents",
        icon: RadioTower,
        keywords: ["collectors", "enroll", "install"],
        badge: { key: "staleAgents", tone: "warning" },
      },
    ],
  },
];

// The groups as shown: Swarm dropped when there is none.
export function visibleNavConfig(hasSwarm: boolean): NavConfigGroup[] {
  return navConfig.map((g) => ({
    ...g,
    items: g.items.filter((i) => hasSwarm || !i.swarmOnly),
  }));
}

// The sidebar's groups, with badge counts filled in (0 = no badge).
export function navGroupsFor(counts: NavCounts): NavGroup[] {
  return visibleNavConfig(counts.hasSwarm).map((g) => ({
    title: g.title,
    items: g.items.map(({ title, url, icon, badge }) => ({
      title,
      url,
      icon,
      badge:
        badge && counts[badge.key] > 0 ? { count: counts[badge.key], tone: badge.tone } : undefined,
    })),
  }));
}
