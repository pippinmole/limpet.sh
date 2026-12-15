import { ThemeSwitch } from "@/components/theme-switch";

import { Logo } from "./logo";

export function Footer() {
  return (
    <footer>
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-4 py-10 sm:flex-row sm:items-center sm:px-6">
        <Logo />
        <nav aria-label="Footer">
          <ul className="flex gap-5 chatcn-text-13 text-chatcn-fg-muted">
            <li>
              <a
                href="https://github.com/pippinmole/upkeep.sh/tree/main/docs"
                className="rounded-chatcn-xs chatcn-focus hover:text-chatcn-fg"
              >
                Docs
              </a>
            </li>
            <li>
              <a
                href="https://github.com/pippinmole/upkeep.sh"
                className="rounded-chatcn-xs chatcn-focus hover:text-chatcn-fg"
              >
                GitHub
              </a>
            </li>
            <li>
              <a
                href="https://github.com/pippinmole/upkeep.sh/security/advisories/new"
                className="rounded-chatcn-xs chatcn-focus hover:text-chatcn-fg"
              >
                Report a vulnerability
              </a>
            </li>
          </ul>
        </nav>
        <div className="flex items-center gap-2">
          <p className="chatcn-text-13 text-chatcn-fg-subtle">
            MIT licensed © 2026 Jonathan Ruffles
          </p>
          <ThemeSwitch />
        </div>
      </div>
    </footer>
  );
}
