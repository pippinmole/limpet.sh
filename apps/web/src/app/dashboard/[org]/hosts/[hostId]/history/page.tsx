import { HistoryIcon } from "@limpet/ui/lib/chatcn-icons";
import type { Metadata } from "next";

import { EmptyState } from "@/components/empty-state";
import { OrgLink } from "@/components/org-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { compareDebVersions } from "@/lib/debversion";
import { hostTitle, requireHost } from "@/lib/host-page";
import { getHostDockerHistory } from "@/lib/queries-docker";
import { getHostHistory, type RangeEvent } from "@/lib/queries-inventory";
import { type ChangeEffect, getChangeEffects } from "@/lib/queries-vulns";
import { param, parseAt, type SearchParams } from "@/lib/search-params";
import { formatDate, formatDateTime } from "@/lib/time";

import { DockerChangesTable, dockerSummary, pairDockerChanges } from "./docker-changes";

const BOUNDARIES_PER_PAGE = 20;

type Params = Promise<{ org: string; hostId: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { org, hostId } = await params;
  const { host } = await requireHost(org, hostId);

  return { title: `History · ${hostTitle(host)}` };
}

type Change =
  | { kind: "installed"; e: RangeEvent }
  | { kind: "removed"; e: RangeEvent }
  // A range close + open of the same (ecosystem, name, arch) at the same
  // boundary. Direction needs ecosystem version semantics: deb uses the
  // dpkg ordering port in lib/debversion.ts (checked against the Go
  // debversion package's dpkg vectors); other ecosystems, and versions
  // dpkg rejects, stay "changed".
  | {
      kind: "upgraded" | "downgraded" | "changed";
      from: RangeEvent;
      to: RangeEvent;
    };

type PairKind = "upgraded" | "downgraded" | "changed";

function direction(from: RangeEvent, to: RangeEvent): PairKind {
  if (from.ecosystem !== "deb") return "changed";

  const c = compareDebVersions(from.version, to.version);

  return c === -1 ? "upgraded" : c === 1 ? "downgraded" : "changed";
}

const isPair = (c: Change): c is Extract<Change, { from: RangeEvent }> => "from" in c;
const pairKey = (from: RangeEvent, to: RangeEvent) => `${from.softwareId}>${to.softwareId}`;

function pairChanges(events: RangeEvent[]): Change[] {
  const groups = new Map<string, { opens: RangeEvent[]; closes: RangeEvent[] }>();

  for (const e of events) {
    const k = `${e.ecosystem}\0${e.name}\0${e.arch}`;
    let g = groups.get(k);

    if (!g) groups.set(k, (g = { opens: [], closes: [] }));

    (e.kind === "open" ? g.opens : g.closes).push(e);
  }

  const out: Change[] = [];

  for (const g of groups.values()) {
    // Only an unambiguous 1:1 pair is a change. Anything else (an
    // ecosystem allowing several versions of one name side by side) is
    // shown as the raw installs/removals.
    if (g.opens.length === 1 && g.closes.length === 1) {
      const from = g.closes[0];
      const to = g.opens[0];

      out.push({ kind: direction(from, to), from, to });
    } else {
      for (const e of g.closes) out.push({ kind: "removed", e });

      for (const e of g.opens) out.push({ kind: "installed", e });
    }
  }

  const name = (c: Change) => (isPair(c) ? c.to : c.e);

  return out.sort(
    (a, b) => name(a).name.localeCompare(name(b).name) || name(a).arch.localeCompare(name(b).arch),
  );
}

const KIND_BADGE = {
  installed: { label: "Installed", variant: "success" },
  removed: { label: "Removed", variant: "danger" },
  upgraded: { label: "Upgraded", variant: "info" },
  downgraded: { label: "Downgraded", variant: "warning" },
  changed: { label: "Changed", variant: "info" },
} as const satisfies Record<Change["kind"], { label: string; variant: string }>;

// "Fixed 3 CVEs (1 KEV)" / "Introduced 1": set difference of today's
// matches (software_vulnerabilities) between the two versions.
function EffectCell({ effect }: { effect: ChangeEffect | undefined }) {
  if (!effect || (effect.fixed === 0 && effect.introduced === 0)) {
    return <span className="text-chatcn-fg-muted">—</span>;
  }

  return (
    <div className="flex flex-col text-xs">
      {effect.fixed > 0 && (
        <span className="text-success-fg">
          Fixed {effect.fixed} {effect.fixed === 1 ? "vulnerability" : "vulnerabilities"}
          {effect.fixedKev > 0 && <strong> ({effect.fixedKev} KEV)</strong>}
        </span>
      )}
      {effect.introduced > 0 && (
        <span className="text-danger-fg">
          Introduced {effect.introduced}{" "}
          {effect.introduced === 1 ? "vulnerability" : "vulnerabilities"}
        </span>
      )}
    </div>
  );
}

function PackageCell({ e }: { e: RangeEvent }) {
  return (
    <div className="flex flex-col">
      <OrgLink
        href={`/packages/${encodeURIComponent(e.name)}`}
        className="font-medium hover:underline"
      >
        {e.name}
      </OrgLink>
      {e.sourceName && e.sourceName !== e.name && (
        <span className="text-chatcn-fg-muted font-mono text-xs">src: {e.sourceName}</span>
      )}
    </div>
  );
}

export default async function HostHistoryPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Promise<SearchParams>;
}) {
  const { org, hostId } = await params;
  const sp = await searchParams;
  const { workspaceId, host } = await requireHost(org, hostId);
  const before = parseAt(param(sp, "before"));

  // Two timelines, packages and Docker (containers / images), each paged
  // the same way; the page is the newest BOUNDARIES_PER_PAGE boundaries of
  // their union, so each side's first page covers it.
  const [pkg, docker] = await Promise.all([
    getHostHistory(workspaceId, host.id, { before, limit: BOUNDARIES_PER_PAGE }),
    getHostDockerHistory(workspaceId, host.id, { before, limit: BOUNDARIES_PER_PAGE }),
  ]);
  // at strings are fixed-width UTC, so string order == time order.
  const allAts = [
    ...new Set([...pkg.boundaries.map((b) => b.at), ...docker.boundaries.map((b) => b.at)]),
  ].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const ats = allAts.slice(0, BOUNDARIES_PER_PAGE);
  const nextBefore =
    ats.length > 0 && (allAts.length > ats.length || pkg.nextBefore !== null || docker.more)
      ? ats[ats.length - 1]
      : null;
  const pkgByAt = new Map(pkg.boundaries.map((b) => [b.at, b]));
  const dockerByAt = new Map(docker.boundaries.map((b) => [b.at, b]));
  const base = `/hosts/${host.id}`;

  if (ats.length === 0) {
    return (
      <EmptyState
        icon={HistoryIcon}
        title={before ? "No older changes" : "No changes yet"}
        description={
          before
            ? "Everything recorded for this host is on the newer pages."
            : "Package, container and image changes appear here once a snapshot differs from the one before."
        }
        action={
          before && (
            <Button asChild variant="outline" size="sm">
              <OrgLink href={`/hosts/${host.id}/history`}>Newest changes</OrgLink>
            </Button>
          )
        }
      />
    );
  }

  // Pair every boundary's changes up front so the security effect of all
  // version changes on this page is one query.
  const perBoundary = ats.map((at) => {
    const b = pkgByAt.get(at);
    const baseline = new Set(b?.baselineEcosystems ?? []);
    const baselineCount = new Map<string, number>();
    const rest: RangeEvent[] = [];

    for (const e of b?.events ?? []) {
      if (e.kind === "open" && baseline.has(e.ecosystem)) {
        baselineCount.set(e.ecosystem, (baselineCount.get(e.ecosystem) ?? 0) + 1);
      } else {
        rest.push(e);
      }
    }

    // Docker: the first list of a kind is a baseline too (a count, not
    // every container / image).
    const d = dockerByAt.get(at);
    const dockerBaseline = new Set(d?.baselineKinds ?? []);
    const dockerBaselineCount = { containers: 0, images: 0 };
    const dockerRest = (d?.events ?? []).filter((e) => {
      if (e.kind !== "open" || !dockerBaseline.has(e.factKind)) return true;

      dockerBaselineCount[e.factKind === "containers:docker" ? "containers" : "images"]++;

      return false;
    });

    return {
      at,
      hasPackages: b !== undefined,
      baselineCount,
      changes: pairChanges(rest),
      dockerBaselineCount,
      dockerChanges: pairDockerChanges(dockerRest),
    };
  });
  const pairs = perBoundary.flatMap((x) =>
    x.changes.filter(isPair).map((c) => ({ from: c.from.softwareId, to: c.to.softwareId })),
  );
  const effects = await getChangeEffects(workspaceId, host.id, pairs);

  const days = ats.map((at) => formatDate(at));

  return (
    <div className="flex flex-col gap-4">
      <p className="text-chatcn-fg-muted text-sm">
        Package, container and image changes per applied snapshot, newest first. Times are the
        snapshot&apos;s collection time. Security effect compares the two package versions against
        today&apos;s advisory data, not what was known at the time.
      </p>
      {perBoundary.map((pb, i) => {
        const { at, baselineCount, changes, dockerBaselineCount, dockerChanges } = pb;
        const counts = {
          installed: 0,
          removed: 0,
          upgraded: 0,
          downgraded: 0,
          changed: 0,
        };

        for (const c of changes) counts[c.kind]++;

        const day = days[i];
        const showDay = i === 0 || day !== days[i - 1];

        return (
          <section key={at} className="flex flex-col gap-2">
            {showDay && <h2 className="mt-2 text-sm font-semibold">{day}</h2>}
            <div className="bg-chatcn-card rounded-lg border">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="font-medium">{formatDateTime(at)}</span>
                  <span className="text-chatcn-fg-muted">
                    {[
                      ...[...baselineCount].map(
                        ([eco, n]) => `initial ${eco} inventory: ${n} packages`,
                      ),
                      counts.installed && `${counts.installed} installed`,
                      counts.upgraded && `${counts.upgraded} upgraded`,
                      counts.downgraded && `${counts.downgraded} downgraded`,
                      counts.changed && `${counts.changed} changed`,
                      counts.removed && `${counts.removed} removed`,
                      dockerBaselineCount.containers > 0 &&
                        `initial container list: ${dockerBaselineCount.containers} containers`,
                      dockerBaselineCount.images > 0 &&
                        `initial image list: ${dockerBaselineCount.images} images`,
                      ...dockerSummary(dockerChanges),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                {pb.hasPackages && (
                  <OrgLink
                    href={`${base}/packages?at=${encodeURIComponent(at)}`}
                    className="text-chatcn-fg-muted hover:text-chatcn-fg text-xs hover:underline"
                  >
                    Inventory after this change
                  </OrgLink>
                )}
              </div>
              {changes.length > 0 && (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-28">Change</TableHead>
                      <TableHead>Package</TableHead>
                      <TableHead>Version</TableHead>
                      <TableHead>Arch</TableHead>
                      <TableHead>Security effect</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {changes.map((c) => {
                      const e = isPair(c) ? c.to : c.e;
                      const badge = KIND_BADGE[c.kind];

                      return (
                        <TableRow key={`${c.kind}:${e.ecosystem}:${e.name}:${e.arch}:${e.version}`}>
                          <TableCell>
                            <Badge variant={badge.variant}>{badge.label}</Badge>
                          </TableCell>
                          <TableCell>
                            <PackageCell e={e} />
                          </TableCell>
                          <TableCell className="font-mono text-xs">
                            {isPair(c) ? (
                              <>
                                <span className="text-chatcn-fg-muted">{c.from.version}</span>
                                {" → "}
                                {c.to.version}
                              </>
                            ) : c.kind === "removed" ? (
                              <span className="text-chatcn-fg-muted line-through">
                                {c.e.version}
                              </span>
                            ) : (
                              c.e.version
                            )}
                          </TableCell>
                          <TableCell className="text-chatcn-fg-muted">{e.arch || "—"}</TableCell>
                          <TableCell>
                            {isPair(c) ? (
                              <EffectCell effect={effects.get(pairKey(c.from, c.to))} />
                            ) : (
                              <span className="text-chatcn-fg-muted">—</span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
              {dockerChanges.length > 0 && (
                <div className={changes.length > 0 ? "border-t" : undefined}>
                  <DockerChangesTable changes={dockerChanges} />
                </div>
              )}
            </div>
          </section>
        );
      })}
      <div className="flex gap-2 py-2">
        {before && (
          <Button asChild variant="outline" size="sm">
            <OrgLink href={`${base}/history`}>Newest</OrgLink>
          </Button>
        )}
        {nextBefore && (
          <Button asChild variant="outline" size="sm">
            <OrgLink href={`${base}/history?before=${encodeURIComponent(nextBefore)}`}>
              Older changes
            </OrgLink>
          </Button>
        )}
      </div>
    </div>
  );
}
