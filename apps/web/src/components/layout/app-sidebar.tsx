"use client";

import * as React from "react";
import { useSelectedLayoutSegment } from "next/navigation";

import type { Organization } from "@/lib/queries-organizations";
import { NavGroup } from "@/components/layout/nav-group";
import { NavSettings, SettingsLink } from "@/components/layout/nav-settings";
import { NavUser } from "@/components/layout/nav-user";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

import { navGroupsFor } from "./nav-config";
import { OrganizationSwitcher } from "./organization-switcher";
import type { NavCounts, User } from "./types";

interface Props extends React.ComponentProps<typeof Sidebar> {
  user: User;
  counts: NavCounts;
  organizations: Organization[];
  canCreate: boolean;
}

export function AppSidebar({ user, counts, organizations, canCreate, ...props }: Props) {
  const inSettings = useSelectedLayoutSegment() === "settings";
  const groups = navGroupsFor(counts);
  const navUrls = groups.flatMap((g) => g.items.map((i) => i.url));

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <OrganizationSwitcher organizations={organizations} canCreate={canCreate} />
      </SidebarHeader>
      <div className="flex min-h-0 flex-1 overflow-clip">
        <div
          className={cn(
            "flex w-full shrink-0 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out",
            inSettings && "-translate-x-full",
          )}
        >
          <nav aria-label="Dashboard" inert={inSettings} className="flex w-full shrink-0 flex-col">
            <SidebarContent>
              {groups.map((group, i) => (
                <NavGroup key={group.title ?? i} {...group} navUrls={navUrls} />
              ))}
            </SidebarContent>
            <div className="px-2 pt-2">
              <SettingsLink />
            </div>
          </nav>
          <nav
            aria-label="Settings sections"
            inert={!inSettings}
            className="flex w-full shrink-0 flex-col"
          >
            <NavSettings />
          </nav>
        </div>
      </div>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
