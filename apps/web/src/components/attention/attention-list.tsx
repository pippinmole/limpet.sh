import { CircleCheckIcon, ChevronRightIcon } from "@limpet/ui/lib/chatcn-icons";

import { OrgLink } from "@/components/org-link";
import type { AttentionItem } from "@/lib/attention/types";

import { AttentionIcon } from "./attention-icon";

// Rows of "Needs attention" items, each linking to where it's fixed: the
// Overview card shows the top few, /attention all of them.
export function AttentionList({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) return <AllClear />;

  return (
    <ul className="flex flex-col">
      {items.map((it) => (
        <li key={it.key}>
          <AttentionRow item={it} />
        </li>
      ))}
    </ul>
  );
}

function AttentionRow({ item: it }: { item: AttentionItem }) {
  return (
    <OrgLink
      href={it.href}
      className="hover:bg-chatcn-fill-hover/50 focus-visible:ring-chatcn-fg-subtle flex items-center gap-3 rounded-md px-3 py-2.5 transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
    >
      <AttentionIcon icon={it.icon} tone={it.tone} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium">{it.title}</span>
        {it.subject && (
          <span className="truncate text-sm" title={it.subject}>
            {it.subject}
          </span>
        )}
        <span className="text-chatcn-fg-muted text-xs">{it.why}</span>
      </span>
      {it.count !== null && (
        <span className="text-lg font-semibold tabular-nums">
          {it.count.toLocaleString("en-US")}
        </span>
      )}
      <ChevronRightIcon className="text-chatcn-fg-muted size-4 shrink-0" aria-hidden />
    </OrgLink>
  );
}

function AllClear() {
  return (
    <div className="flex items-center gap-3 rounded-md px-3 py-2.5">
      <span className="bg-success/10 text-success-fg flex size-8 shrink-0 items-center justify-center rounded-md">
        <CircleCheckIcon className="size-4" aria-hidden />
      </span>
      <div>
        <p className="text-sm font-medium">All clear</p>
        <p className="text-chatcn-fg-muted text-sm">
          No exploited or fixable critical vulnerabilities, silent hosts, pending reboots, failing
          collectors or end-of-life releases.
        </p>
      </div>
    </div>
  );
}
