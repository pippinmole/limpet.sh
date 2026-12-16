"use client";

import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from "@limpet/ui/components/chatcn/menu";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from "@limpet/ui/lib/chatcn-icons";
import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { useViewer } from "@/components/viewer-context";
import { switchPath } from "@/lib/organizations/switch-path";
import type { Organization } from "@/lib/queries-organizations";
import { ROLE_LABELS } from "@/lib/roles";

function Initial({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="bg-chatcn-fill text-chatcn-fg grid size-8 shrink-0 place-items-center rounded-lg text-sm font-semibold"
    >
      {Array.from(name.trim())[0]?.toUpperCase()}
    </span>
  );
}

export function OrganizationSwitcher({
  organizations,
  canCreate,
}: {
  organizations: Organization[];
  canCreate: boolean;
}) {
  const { slug } = useViewer();
  const pathname = usePathname();
  const { state, isMobile, setOpenMobile } = useSidebar();
  const current = organizations.find((o) => o.slug === slug);

  if (!current) return null;

  const label = (
    <>
      <Initial name={current.name} />
      <span className="text-chatcn-fg truncate font-semibold group-data-[collapsible=icon]:hidden">
        {current.name}
      </span>
    </>
  );

  if (organizations.length === 1 && !canCreate) {
    return (
      <div
        title={current.name}
        className="flex items-center gap-2 p-2 text-sm group-data-[collapsible=icon]:p-0"
      >
        {label}
      </div>
    );
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Menu>
          <MenuTrigger
            aria-label={"Switch organization, current organization " + current.name}
            render={
              <SidebarMenuButton size="lg" className="data-[popup-open]:bg-chatcn-fill-hover" />
            }
          >
            {label}
            <ChevronsUpDownIcon className="ml-auto group-data-[collapsible=icon]:hidden" />
          </MenuTrigger>
          <MenuContent
            className="w-64 max-w-[calc(100vw-1rem)]"
            side={!isMobile && state === "collapsed" ? "right" : "bottom"}
            align="start"
          >
            <MenuGroup>
              <MenuLabel>Organizations</MenuLabel>
              {organizations.map((o) => (
                <MenuItem
                  key={o.slug}
                  render={
                    <Link
                      href={switchPath(pathname, slug, o.slug)}
                      prefetch={false}
                      aria-current={o.slug === slug ? "true" : undefined}
                      onClick={() => setOpenMobile(false)}
                    />
                  }
                >
                  <Initial name={o.name} />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate font-medium">{o.name}</span>
                    <span className="text-chatcn-fg-muted truncate text-xs">/{o.slug}</span>
                  </span>
                  <span className="text-chatcn-fg-muted text-xs">{ROLE_LABELS[o.role]}</span>
                  <span className="size-4 shrink-0">
                    {o.slug === slug && <CheckIcon aria-hidden />}
                  </span>
                </MenuItem>
              ))}
            </MenuGroup>
            {canCreate && (
              <>
                <MenuSeparator />
                <MenuItem
                  render={
                    <Link href="/new" prefetch={false} onClick={() => setOpenMobile(false)} />
                  }
                >
                  <span className="grid size-8 place-items-center">
                    <PlusIcon />
                  </span>
                  New organization
                </MenuItem>
              </>
            )}
          </MenuContent>
        </Menu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
