"use client";

import { usePathname } from "next/navigation";

import { settingsSections } from "@/components/layout/settings-sections";
import { OrgLink, useOrgPath } from "@/components/org-link";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

function isActive(pathname: string, url: string) {
  return pathname === url || pathname.startsWith(`${url}/`);
}

// From md up: a column of links beside the content, with the app sidebar's
// buttons but no panel of its own, sticky under the header. Below md: a row
// of links above it.
export function SettingsNav() {
  const pathname = usePathname();
  const orgPath = useOrgPath();

  return (
    <>
      <nav
        aria-label="Settings sections"
        className="flex max-w-full gap-1 overflow-x-auto md:hidden"
      >
        {settingsSections.map((s) => {
          const active = isActive(pathname, orgPath(s.url));

          return (
            <OrgLink
              key={s.url}
              href={s.url}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
                active
                  ? "bg-chatcn-fill text-chatcn-fg"
                  : "text-chatcn-fg-muted hover:bg-chatcn-fill/60 hover:text-chatcn-fg",
              )}
            >
              <s.icon />
              {s.title}
            </OrgLink>
          );
        })}
      </nav>

      <aside className="hidden w-48 shrink-0 md:block">
        <nav aria-label="Settings sections" className="sticky top-20 pt-0.5">
          <SidebarGroup className="p-0">
            <SidebarMenu className="-ml-2">
              {settingsSections.map((s) => {
                const active = isActive(pathname, orgPath(s.url));

                return (
                  <SidebarMenuItem key={s.url}>
                    <SidebarMenuButton asChild isActive={active}>
                      <OrgLink href={s.url} aria-current={active ? "page" : undefined}>
                        <s.icon />
                        <span>{s.title}</span>
                      </OrgLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        </nav>
      </aside>
    </>
  );
}
