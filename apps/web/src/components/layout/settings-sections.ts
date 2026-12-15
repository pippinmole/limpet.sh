import { BellRingIcon, PlugIcon, SendIcon, UsersIcon } from "@upkeep/ui/lib/chatcn-icons";

import { INTEGRATIONS_URL } from "@/app/dashboard/[org]/settings/integrations/links";
import { ALERT_RULES_URL, NOTIFICATION_SETTINGS_URL } from "@/components/notifications/links";

export const SETTINGS_URL = "/settings";

// Settings sections, shared by the sidebar's Settings button, the settings
// sub-nav and the command menu. Add an entry (and a route under
// app/dashboard/[org]/settings/) for each new section.
export const settingsSections = [
  {
    title: "Alert rules",
    url: ALERT_RULES_URL,
    icon: BellRingIcon,
    keywords: ["alerts", "rules", "ports", "ssh", "conditions"],
  },
  {
    title: "Channels",
    url: NOTIFICATION_SETTINGS_URL,
    icon: SendIcon,
    keywords: ["notifications", "email", "slack", "discord", "ntfy", "webhook"],
  },
  {
    title: "Members",
    url: `${SETTINGS_URL}/members`,
    icon: UsersIcon,
    keywords: ["users", "team", "roles", "administrator", "invite", "accounts", "password"],
  },
  {
    title: "Integrations",
    url: INTEGRATIONS_URL,
    icon: PlugIcon,
    keywords: ["mcp", "claude", "ai", "oauth", "tokens", "api"],
  },
];
