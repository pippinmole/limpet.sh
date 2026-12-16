"use client";

import { Kbd } from "@limpet/ui/components/chatcn/kbd";
import { SearchIcon } from "@limpet/ui/lib/chatcn-icons";
import { useSyncExternalStore } from "react";

import { cn } from "@/lib/utils";

import { useSearch } from "./search-provider";
import { Button } from "./ui/button";

const noSubscribe = () => () => {};

function isApplePlatform(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };

  return /mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || "");
}

// The modifier for keyboard shortcuts: "⌘" on Apple platforms, else
// "Ctrl". Renders "Ctrl" on the server and during hydration, then the
// platform's own, so the markup matches.
export function useModKey(): "⌘" | "Ctrl" {
  const apple = useSyncExternalStore(noSubscribe, isApplePlatform, () => false);

  return apple ? "⌘" : "Ctrl";
}

// A shortcut in a <kbd>: "Ctrl K" or "⌘K".
export function Shortcut({ keyName, className }: { keyName: string; className?: string }) {
  const mod = useModKey();

  return (
    <Kbd className={cn("pointer-events-none gap-1 px-1.5 select-none", className)}>
      {mod === "⌘" ? `⌘${keyName}` : `Ctrl ${keyName}`}
    </Kbd>
  );
}

interface Props {
  className?: string;
  placeholder?: string;
}

// Full search field on sm and up, an icon button below.
export function Search({ className = "", placeholder = "Search CVEs, hosts, packages…" }: Props) {
  const { setOpen } = useSearch();

  return (
    <>
      <Button
        variant="outline"
        className={cn(
          "bg-chatcn-fill/25 text-chatcn-fg-muted hover:bg-chatcn-fill/50 relative hidden h-8 w-full justify-start rounded-md text-sm font-normal shadow-none sm:flex sm:pr-14 md:w-40 lg:w-56 xl:w-64",
          className,
        )}
        onClick={() => setOpen(true)}
      >
        <SearchIcon
          aria-hidden="true"
          className="absolute top-1/2 left-1.5 size-4 -translate-y-1/2"
        />
        <span className="ml-3 truncate">{placeholder}</span>
        <Shortcut keyName="K" className="absolute top-[0.3rem] right-[0.3rem]" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Search"
        className="size-8 sm:hidden"
        onClick={() => setOpen(true)}
      >
        <SearchIcon aria-hidden="true" className="size-4" />
      </Button>
    </>
  );
}
