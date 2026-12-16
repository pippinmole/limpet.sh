"use client";

import { ChevronsUpDownIcon, KeyRoundIcon, LogOutIcon } from "@limpet/ui/lib/chatcn-icons";
import { UserRound } from "lucide-react";
import Link from "next/link";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from "@limpet/ui/components/chatcn/menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";

import { ROLE_LABELS } from "@/lib/roles";

import { logOut } from "./actions";
import type { User } from "./types";

function initialsFor(user: User): string {
  const source = user.name || user.email;

  return source.slice(0, 2).toUpperCase();
}

export function NavUser({ user }: { user: User }) {
  const { isMobile } = useSidebar();

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Menu>
          <MenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                className="data-[popup-open]:bg-chatcn-fill-hover data-[popup-open]:text-chatcn-fg"
              />
            }
          >
            <Avatar className="h-8 w-8 rounded-lg">
              <AvatarFallback className="rounded-lg">{initialsFor(user)}</AvatarFallback>
            </Avatar>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-semibold">{user.name}</span>
              <span className="truncate text-xs">{user.email}</span>
            </div>
            <ChevronsUpDownIcon className="ml-auto size-4" />
          </MenuTrigger>
          <MenuContent
            className="w-(--anchor-width) min-w-56"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <MenuGroup>
              <MenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                  <Avatar className="h-8 w-8 rounded-lg">
                    <AvatarFallback className="rounded-lg">{initialsFor(user)}</AvatarFallback>
                  </Avatar>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-semibold">{user.name}</span>
                    <span className="truncate text-xs">{user.email}</span>
                    <span className="text-chatcn-fg-muted truncate text-xs">
                      {ROLE_LABELS[user.role]}
                    </span>
                  </div>
                </div>
              </MenuLabel>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem render={<Link href="/account" />}>
              <UserRound />
              Account
            </MenuItem>
            <MenuItem render={<Link href="/change-password" />}>
              <KeyRoundIcon />
              Change password
            </MenuItem>
            <form action={logOut}>
              <MenuItem nativeButton render={<button type="submit" />}>
                <LogOutIcon />
                Log out
              </MenuItem>
            </form>
          </MenuContent>
        </Menu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
