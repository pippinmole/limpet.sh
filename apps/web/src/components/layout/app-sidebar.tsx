"use client";

import * as React from "react";
import { useSelectedLayoutSegment } from "next/navigation";
import { ExternalLinkIcon, ServerIcon } from "@limpet/ui/lib/chatcn-icons";

import type { Organization } from "@/lib/queries-organizations";
import { NavGroup } from "@/components/layout/nav-group";
import { NavSettings, SettingsLink } from "@/components/layout/nav-settings";
import { NavUser } from "@/components/layout/nav-user";
import { OrgLink } from "@/components/org-link";
import { Button } from "@/components/ui/button";
import { AdminOnly } from "@/components/viewer-context";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
  useSidebar,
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

function FirstLimpetCard() {
  const { setOpenMobile } = useSidebar();

  return (
    <div className="bg-chatcn-surface rounded-chatcn-xl mx-3 mt-auto mb-1 border p-3 shadow-sm group-data-[collapsible=icon]:hidden">
      <p className="flex items-center gap-2 text-sm font-medium">
        <ServerIcon className="size-4" aria-hidden />
        Connect your first server
      </p>
      <p className="text-chatcn-fg-muted mt-1.5 text-xs leading-5">
        Install a limpet to see vulnerabilities and open ports.{" "}
        <a
          href="https://docs.limpet.sh/docs/core/install-agent"
          target="_blank"
          rel="noopener noreferrer"
          className="text-chatcn-fg inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline"
        >
          Learn more
          <ExternalLinkIcon className="size-3" aria-hidden />
          <span className="sr-only"> about installing a limpet (opens in a new tab)</span>
        </a>
      </p>
      <Button asChild size="sm" className="mt-3 w-full">
        <OrgLink href="?addHost=1" onClick={() => setOpenMobile(false)}>
          Add host
        </OrgLink>
      </Button>
    </div>
  );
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
              {!counts.hasAgents && (
                <AdminOnly>
                  <FirstLimpetCard />
                </AdminOnly>
              )}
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
