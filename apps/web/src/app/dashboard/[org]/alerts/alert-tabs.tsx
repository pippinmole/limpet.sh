"use client";

import { usePathname } from "next/navigation";

import { OrgLink, useOrgPath } from "@/components/org-link";
import { cn } from "@/lib/utils";

const BASE = "/alerts";
const TABS = [
  { href: BASE, label: "Alerts" },
  { href: `${BASE}/log`, label: "Delivery log" },
];

// Link tabs, same pattern as the host tabs.
export function AlertTabs() {
  const pathname = usePathname();
  const orgPath = useOrgPath();

  return (
    <nav
      aria-label="Alert sections"
      className="bg-chatcn-fill text-chatcn-fg-muted inline-flex h-9 w-fit max-w-full items-center overflow-x-auto rounded-lg p-[3px]"
    >
      {TABS.map((t) => {
        const active = pathname === orgPath(t.href);

        return (
          <OrgLink
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex h-full items-center rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors",
              active ? "bg-chatcn-bg text-chatcn-fg shadow-chatcn-sm" : "hover:text-chatcn-fg",
            )}
          >
            {t.label}
          </OrgLink>
        );
      })}
    </nav>
  );
}
