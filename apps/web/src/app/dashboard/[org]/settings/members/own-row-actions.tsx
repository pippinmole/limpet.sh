"use client";

import { Menu, MenuContent, MenuItem } from "@limpet/ui/components/chatcn/menu";
import Link from "next/link";

import { RowMenuTrigger } from "./row-menu-trigger";

// Your own row: the server refuses changes to your own account here, so
// the only thing on offer is changing your password (as in the user menu).
export function OwnRowActions() {
  return (
    <Menu>
      <RowMenuTrigger label="Actions for your account" />
      <MenuContent align="end">
        <MenuItem render={<Link href="/change-password" />}>Change your password</MenuItem>
      </MenuContent>
    </Menu>
  );
}
