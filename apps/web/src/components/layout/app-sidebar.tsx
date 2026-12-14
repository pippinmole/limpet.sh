"use client";

import * as React from "react";

import type { Organization } from "@/lib/queries-organizations";
import { NavGroup } from "@/components/layout/nav-group";
import { NavSettings } from "@/components/layout/nav-settings";
import { NavUser } from "@/components/layout/nav-user";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/ui/sidebar";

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
  const groups = navGroupsFor(counts);
  const navUrls = groups.flatMap((g) => g.items.map((i) => i.url));

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <OrganizationSwitcher organizations={organizations} canCreate={canCreate} />
      </SidebarHeader>
      <SidebarContent>
        {groups.map((group, i) => (
          <NavGroup key={group.title ?? i} {...group} navUrls={navUrls} />
        ))}
      </SidebarContent>
      <SidebarFooter>
        <NavSettings />
        <NavUser user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
