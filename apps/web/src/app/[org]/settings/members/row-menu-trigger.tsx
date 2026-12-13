"use client";

import { MenuTrigger } from "@upkeep/ui/components/chatcn/menu";
import { EllipsisIcon } from "@upkeep/ui/lib/chatcn-icons";

import { Button } from "@/components/ui/button";

// The button that opens a row's menu, in both tables on this page.
export function RowMenuTrigger({ label }: { label: string }) {
  return (
    <MenuTrigger
      render={<Button variant="ghost" size="icon" className="size-8" aria-label={label} />}
    >
      <EllipsisIcon className="size-4" />
    </MenuTrigger>
  );
}

// For a menu's last items, the ones that take something away.
export const DESTRUCTIVE_ITEM =
  "text-chatcn-red data-[highlighted]:text-chatcn-red [&>svg]:text-chatcn-red!";
