import { type LucideIcon } from "@limpet/ui/lib/chatcn-icons";

import type { Role } from "@/lib/roles";

interface User {
  name: string;
  email: string;
  role: Role;
}

// "Needs action" counts behind the nav badges (lib/queries-nav.ts), and
// visibility of the Swarm item and first-limpet prompt.
interface NavCounts {
  vulnsUrgent: number;
  staleHosts: number;
  staleAgents: number;
  firingAlerts: number;
  hasSwarm: boolean;
  hasAgents: boolean;
}

type NavBadgeKey = Exclude<keyof NavCounts, "hasSwarm" | "hasAgents">;
type NavBadgeTone = "critical" | "warning";

interface NavItem {
  title: string;
  url: string;
  icon: LucideIcon;
  badge?: { count: number; tone: NavBadgeTone };
}

interface NavGroup {
  // Omitted for the top group (Overview), which has no label.
  title?: string;
  items: NavItem[];
}

export type { NavBadgeKey, NavBadgeTone, NavCounts, NavGroup, NavItem, User };
