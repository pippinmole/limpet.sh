import {
  BellRingIcon,
  BugIcon,
  ClockIcon,
  CopyIcon,
  type LucideIcon,
  MegaphoneIcon,
  RotateCwIcon,
  ShieldAlertIcon,
} from "@upkeep/ui/lib/chatcn-icons";
import { BellOff, CalendarX, Container, Flame, PlugZap, ScanSearch, WifiOff } from "lucide-react";

import type { AttentionIcon as IconKey, AttentionTone } from "@/lib/attention/types";
import { cn } from "@/lib/utils";

const ICONS: Record<IconKey, LucideIcon> = {
  kev: Flame,
  vuln: BugIcon,
  socket: ShieldAlertIcon,
  image: Container,
  alert: BellRingIcon,
  stale: WifiOff,
  eol: CalendarX,
  reboot: RotateCwIcon,
  collector: ScanSearch,
  delivery: BellOff,
  duplicate: CopyIcon,
  agent: PlugZap,
  channel: MegaphoneIcon,
  waiting: ClockIcon,
};

const TONE_CLASS: Record<AttentionTone, string> = {
  kev: "bg-kev/10 text-kev",
  danger: "bg-sev-critical/10 text-sev-critical-fg",
  warning: "bg-warning/10 text-warning-fg",
  info: "bg-info/10 text-info-fg",
  neutral: "bg-chatcn-fill text-chatcn-fg-muted",
};

// The coloured icon chip in front of a "Needs attention" row.
export function AttentionIcon({ icon, tone }: { icon: IconKey; tone: AttentionTone }) {
  const Icon = ICONS[icon];

  return (
    <span
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-md",
        TONE_CLASS[tone],
      )}
    >
      <Icon className="size-4" aria-hidden />
    </span>
  );
}
