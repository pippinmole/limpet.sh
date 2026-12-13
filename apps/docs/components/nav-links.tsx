import { CircleDot, Globe, Menu, Tag } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { site } from "@/lib/site";

// The repository itself is linked from the layout's GitHub button (lib/layout.shared.tsx).
const links = [
  { text: "Website", url: site.websiteUrl, icon: Globe },
  { text: "Releases", url: `${site.githubUrl}/releases`, icon: Tag },
  { text: "Issues", url: `${site.githubUrl}/issues`, icon: CircleDot },
];

export function NavLinks() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center justify-center rounded-md p-2 transition-colors hover:bg-fd-accent hover:text-fd-accent-foreground"
          aria-label="Quick links menu"
        >
          <Menu className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {links.map(({ text, url, icon: Icon }) => (
          <DropdownMenuItem key={text} asChild>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex cursor-pointer items-center gap-3"
            >
              <Icon className="size-4 text-fd-muted-foreground" />
              <span>{text}</span>
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
