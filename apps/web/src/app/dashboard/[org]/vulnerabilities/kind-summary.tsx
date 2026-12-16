import { PackageIcon } from "@limpet/ui/lib/chatcn-icons";
import { Container } from "lucide-react";

import { OrgLink } from "@/components/org-link";
import { plural } from "@/components/overview/cards";
import { KevBadge } from "@/components/vuln/badges";
import type { FleetVulnCounts } from "@/lib/queries-vuln-list";
import type { VulnKind } from "@/lib/vuln-tables";

// Open vulnerabilities per kind above the fleet list, side by side and
// never summed (DOMAIN_MODEL.md §3.6): a host package is fixed by
// upgrading the host, an image by rebuilding or re-pulling it. Each links
// to the list narrowed to that kind.
export function KindSummary({ counts, basePath }: { counts: FleetVulnCounts; basePath: string }) {
  const items: { kind: VulnKind; title: string; fix: string; where: string }[] = [
    {
      kind: "package",
      title: "Host packages",
      fix: "fixed by upgrading the host",
      where: `on ${plural(counts.package.hosts, "host", "hosts")}`,
    },
    {
      kind: "image",
      title: "Container images",
      fix: "fixed by rebuilding or re-pulling the image",
      where: `in ${plural(counts.image.images, "image", "images")} on ${plural(counts.image.hosts, "host", "hosts")}`,
    },
  ];

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {items.map((it) => {
        const c = counts[it.kind];
        const Icon = it.kind === "image" ? Container : PackageIcon;

        return (
          <div
            key={it.kind}
            className="bg-chatcn-card flex flex-col gap-1 rounded-lg border px-4 py-3"
          >
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Icon className="text-chatcn-fg-muted size-4" aria-hidden />
              <OrgLink href={`${basePath}?kind=${it.kind}`} className="font-medium hover:underline">
                {it.title}
              </OrgLink>
              {c.kev > 0 && (
                <OrgLink
                  href={`${basePath}?kind=${it.kind}&kev=1`}
                  title={`Known-exploited findings on ${plural(c.kevHosts, "host", "hosts")}`}
                >
                  <KevBadge count={c.kev} />
                </OrgLink>
              )}
            </div>
            <p className="text-sm">
              {c.vulns === 0 ? (
                <span className="text-chatcn-fg-muted">No open vulnerabilities</span>
              ) : (
                <>
                  <span className="font-semibold tabular-nums">
                    {c.vulns.toLocaleString("en-US")}
                  </span>{" "}
                  {c.vulns === 1 ? "vulnerability" : "vulnerabilities"}{" "}
                  <span className="text-chatcn-fg-muted">{it.where}</span>
                </>
              )}
            </p>
            <p className="text-chatcn-fg-muted text-xs">{it.fix}</p>
          </div>
        );
      })}
    </div>
  );
}
