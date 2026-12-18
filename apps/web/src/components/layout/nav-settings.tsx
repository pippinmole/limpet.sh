"use client";

import { SettingsIcon } from "@limpet/ui/lib/chatcn-icons";
import { ArrowLeft, ChevronRight } from "lucide-react";

import { OrgLink } from "@/components/org-link";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

import { NavGroup } from "./nav-group";
import { settingsSections } from "./settings-sections";

// Leave the mobile drawer open when switching levels. NavGroup closes it
// when the user chooses a destination.
export function SettingsLink() {
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton asChild tooltip="Settings">
          <OrgLink href={settingsSections[0].url}>
            <SettingsIcon />
            <span>Settings</span>
            <ChevronRight className="ml-auto group-data-[collapsible=icon]:hidden" />
          </OrgLink>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function NavSettings() {
  return (
    <SidebarContent>
      <SidebarGroup>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip="Back to dashboard">
              <OrgLink href="/">
                <ArrowLeft />
                <span>Back to dashboard</span>
              </OrgLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      <NavGroup
        title="Settings"
        items={settingsSections}
        navUrls={settingsSections.map((section) => section.url)}
      />
    </SidebarContent>
  );
}
