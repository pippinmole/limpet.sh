import { ExternalLinkIcon } from "@limpet/ui/lib/chatcn-icons";

import { OrgLink } from "@/components/org-link";
import { advisoryUrl } from "@/lib/severity";
import { cn } from "@/lib/utils";

export function vulnHref(vulnKey: string): string {
  return `/vulnerabilities/${encodeURIComponent(vulnKey)}`;
}

// Advisory ids as external links to the Debian / Ubuntu trackers.
export function AdvisoryLinks({ ids, className }: { ids: string[]; className?: string }) {
  if (ids.length === 0) return null;

  return (
    <span className={cn("inline-flex flex-wrap gap-x-2 gap-y-0.5 text-xs", className)}>
      {ids.map((id) => {
        const url = advisoryUrl(id);

        return url ? (
          <a
            key={id}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-chatcn-fg-muted hover:text-chatcn-fg inline-flex items-center gap-0.5 underline-offset-4 hover:underline"
          >
            {id}
            <ExternalLinkIcon className="size-3" />
          </a>
        ) : (
          <span key={id} className="text-chatcn-fg-muted">
            {id}
          </span>
        );
      })}
    </span>
  );
}

// Segmented link control (Open / Resolved etc.), styled like HostTabs.
export function SegmentedLinks({
  items,
  label,
}: {
  label: string;
  items: { href: string; label: React.ReactNode; active: boolean }[];
}) {
  return (
    <nav
      aria-label={label}
      className="bg-chatcn-fill text-chatcn-fg-muted inline-flex h-9 w-fit items-center rounded-lg p-[3px]"
    >
      {items.map((it) => (
        <OrgLink
          key={it.href}
          href={it.href}
          aria-current={it.active ? "page" : undefined}
          className={cn(
            "inline-flex h-full items-center rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors",
            it.active ? "bg-chatcn-bg text-chatcn-fg shadow-chatcn-sm" : "hover:text-chatcn-fg",
          )}
        >
          {it.label}
        </OrgLink>
      ))}
    </nav>
  );
}
