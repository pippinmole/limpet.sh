"use client";

import { Button, buttonVariants } from "@limpet/ui/components/chatcn/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@limpet/ui/components/chatcn/menu";
import { GithubIcon, MenuIcon } from "@limpet/ui/lib/chatcn-icons";
import Link from "next/link";

import { FrameNodes, FrameRails } from "./frame";
import { Logo } from "./logo";

const links = [
  { href: "#explore", label: "Explore" },
  { href: "#pricing", label: "Pricing" },
];

export function Navbar({ canSignUp }: { canSignUp: boolean }) {
  return (
    <header className="sticky top-0 z-40 border-b border-chatcn-border bg-chatcn-bg/80 backdrop-blur-md">
      <nav
        aria-label="Main"
        className="mx-auto grid h-14 max-w-6xl grid-cols-[1fr_auto_1fr] items-center px-4 sm:px-6"
      >
        <a
          href="#top"
          aria-label="limpet.sh home"
          className="justify-self-start rounded-chatcn-sm chatcn-focus"
        >
          <Logo animated />
        </a>

        <ul className="hidden items-center gap-1 md:flex">
          {links.map((link) => (
            <li key={link.href}>
              <a href={link.href} className={buttonVariants({ variant: "ghost", size: "md" })}>
                {link.label}
              </a>
            </li>
          ))}
        </ul>

        <div className="col-start-3 flex items-center gap-1.5 justify-self-end">
          <a
            href="https://github.com/pippinmole/limpet.sh"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="limpet.sh on GitHub (opens in a new tab)"
            className={`${buttonVariants({ variant: "ghost", size: "icon-md" })} hidden sm:inline-flex`}
          >
            <GithubIcon aria-hidden="true" />
          </a>
          <Link
            href="/login"
            className={buttonVariants({
              variant: canSignUp ? "ghost" : "solid",
              size: "md",
            })}
          >
            Log in
          </Link>
          {canSignUp ? (
            <Link href="/signup" className={buttonVariants({ variant: "solid", size: "md" })}>
              Sign up
            </Link>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-md"
                  aria-label="Open navigation"
                  className="md:hidden"
                />
              }
            >
              <MenuIcon />
            </MenuTrigger>
            <MenuContent align="end">
              {links.map((link) => (
                <MenuItem key={link.href} render={<a href={link.href} />}>
                  {link.label}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        </div>
      </nav>
      <FrameRails />
      <FrameNodes edge="bottom" />
    </header>
  );
}
