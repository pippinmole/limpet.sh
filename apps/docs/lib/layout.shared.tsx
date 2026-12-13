import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

import { Logo } from "@/components/logo";
import { NavLinks } from "@/components/nav-links";
import { site } from "@/lib/site";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <div className="flex items-center gap-2">
          <Logo className="size-6" />
          <span>{site.name}</span>
        </div>
      ),
      children: <NavLinks />,
    },
    githubUrl: site.githubUrl,
  };
}
