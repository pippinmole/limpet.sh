"use client";

import { SettingsIcon } from "@upkeep/ui/lib/chatcn-icons";
import { usePathname } from "next/navigation";

import { OrgLink, useOrgPath } from "@/components/org-link";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";

import { checkIsActive } from "./nav-group";
import { SETTINGS_URL, settingsSections } from "./settings-sections";

// Settings sits in the sidebar footer, just above the user menu, rather
// than in the main nav list. It opens the first section directly.
export function NavSettings() {
  const { setOpenMobile } = useSidebar();
  const pathname = usePathname();
  const settings = useOrgPath()(SETTINGS_URL);
  const active = checkIsActive(pathname, { url: settings }, [settings]);

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton asChild isActive={active} tooltip="Settings">
          <OrgLink href={settingsSections[0].url} onClick={() => setOpenMobile(false)}>
            <SettingsIcon />
            <span>Settings</span>
          </OrgLink>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
