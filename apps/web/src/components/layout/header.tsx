"use client";

import { Tooltip } from "@limpet/ui/components/chatcn/tooltip";

import { Search, Shortcut } from "@/components/search";
import { ThemeSwitch } from "@/components/theme-switch";
import { SidebarTrigger } from "@/components/ui/sidebar";

// No title: each page renders its own h1 through PageHeader.
export function Header() {
  return (
    <header className="bg-chatcn-bg/95 sticky top-0 z-10 flex w-full min-w-0 items-center gap-2 border-b px-4 py-3 backdrop-blur sm:gap-3 sm:px-6">
      <Tooltip
        content="Toggle sidebar"
        side="bottom"
        align="start"
        shortcut={<Shortcut keyName="B" className="text-inherit bg-transparent shadow-none" />}
      >
        <SidebarTrigger className="size-8 shrink-0" />
      </Tooltip>
      <div className="ml-auto flex items-center gap-2">
        <Search />
        <ThemeSwitch />
      </div>
    </header>
  );
}
