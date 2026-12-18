import * as z from "zod";

import { pool } from "@/lib/db";
import {
  imageHref,
  type ImageKey,
  parsePlatform,
  platformLabel,
  platformParam,
  shortImageId,
} from "@/lib/image-key";
import { isUuid } from "@/lib/queries-inventory";

import { ToolError, type ToolContext } from "./tool";

// Hosts are addressed by id or hostname (docs/MCP.md#tools). A hostname
// several hosts share is an error listing the candidates, never a guess.
// An archived host has to be named: its id always works, its hostname when
// no active host has it. A host merged into another has no data of its own.

export type ResolvedHost = { id: string; hostname: string; label: string | null };

export type HostLookup = (workspaceId: string, ref: string) => Promise<ResolvedHost[]>;

const CANDIDATES_LISTED = 10;

const lookupHosts: HostLookup = async (workspaceId, ref) => {
  const { rows } = await pool.query<ResolvedHost>(
    isUuid(ref)
      ? `SELECT id, hostname, label FROM hosts
         WHERE workspace_id = $1 AND merged_into IS NULL AND id = $2::uuid`
      : `WITH named AS (
           SELECT id, hostname, label, archived_at IS NULL AS active FROM hosts
           WHERE workspace_id = $1 AND merged_into IS NULL AND lower(hostname) = lower($2)
         )
         SELECT id, hostname, label FROM named
         WHERE active OR NOT EXISTS (SELECT 1 FROM named WHERE active)
         ORDER BY hostname, id
         LIMIT ${CANDIDATES_LISTED + 1}`,
    [workspaceId, ref],
  );

  return rows;
};

export async function resolveHost(
  workspaceId: string,
  ref: string,
  lookup: HostLookup = lookupHosts,
): Promise<ResolvedHost> {
  const hosts = await lookup(workspaceId, ref);

  if (hosts.length === 1) return hosts[0];

  if (hosts.length === 0) {
    throw new ToolError(
      `No host with the id or hostname ${JSON.stringify(ref)} in this workspace. Check the ` +
        "hostname, or pass the host's id.",
    );
  }

  const shown = hosts
    .slice(0, CANDIDATES_LISTED)
    .map((h) => `${h.hostname}${h.label ? ` (${h.label})` : ""}: ${h.id}`);
  const more = hosts.length > CANDIDATES_LISTED ? "; and more" : "";

  throw new ToolError(
    `Several hosts are named ${JSON.stringify(ref)}; pass one of their ids instead: ` +
      `${shown.join("; ")}${more}.`,
  );
}

// The host a host tool answered for, as every host tool returns it.
export const hostRef = z.object({
  id: z.string(),
  hostname: z.string(),
  label: z.string().nullable(),
  dashboard_url: z.string(),
});

export function hostRefOf(
  host: { id: string; hostname: string; label: string | null },
  ctx: ToolContext,
): z.input<typeof hostRef> {
  return {
    id: host.id,
    hostname: host.hostname,
    label: host.label,
    dashboard_url: ctx.dashboardUrl(`/hosts/${host.id}`),
  };
}

// "web-01 (eu)" for the text renderings.
export function hostName(host: { hostname: string; label: string | null }): string {
  return host.label ? `${host.hostname} (${host.label})` : host.hostname;
}

// Images are addressed by id ("sha256:…", or the 12+ character short id
// `docker images` shows), by digest ("sha256:…" of a repo digest), or by
// reference: "repo:tag", "repo@sha256:…", or a bare "repo" for any of its
// tags. Docker Hub names match with or without "docker.io/" and
// "library/". Only inspected images (platform known) on the workspace's
// non-archived hosts are addressable, as on the image pages; one id can
// have several platforms, which `platform` ("linux/arm64") picks between.

export type ResolvedImage = {
  key: ImageKey;
  // Tags and repo digests across the workspace's hosts, sorted.
  refs: string[];
};

export type ImageLookup = (
  workspaceId: string,
  ref: string,
  platform: Omit<ImageKey, "imageId"> | null,
) => Promise<ResolvedImage[]>;

const SHORT_ID_RE = /^(sha256:)?[0-9a-f]{12,64}$/;

// The forms a repository name is stored under: Docker keeps Hub images as
// "nginx" or "org/app", other registries with their host.
export function repoForms(repo: string): string[] {
  const short = repo.replace(/^(docker\.io|index\.docker\.io|registry-1\.docker\.io)\//, "");
  const bare = short.replace(/^library\/(?=[^/]+$)/, "");
  const forms = new Set([repo, short, bare]);

  if (!bare.includes("/")) forms.add(`library/${bare}`);

  if (!/^[^/]+[.:][^/]*\//.test(bare) && !bare.startsWith("localhost/")) {
    forms.add(`docker.io/${bare}`);

    if (!bare.includes("/")) forms.add(`docker.io/library/${bare}`);
  }

  return [...forms];
}

// A reference split into what the lookup matches: full tags
// ("repo:tag"), repo digests ("repo@sha256:…"), or a bare repository.
export function parseImageRef(ref: string): { tags: string[]; digests: string[]; repos: string[] } {
  const at = ref.indexOf("@");

  if (at > 0) {
    const digest = ref.slice(at + 1);

    return {
      tags: [],
      digests: repoForms(ref.slice(0, at)).map((r) => `${r}@${digest}`),
      repos: [],
    };
  }

  const tag = /:([^:/]+)$/.exec(ref);

  if (tag) {
    const repo = ref.slice(0, tag.index);

    return { tags: repoForms(repo).map((r) => `${r}:${tag[1]}`), digests: [], repos: [] };
  }

  return { tags: [], digests: [], repos: repoForms(ref) };
}

// Whether a row of hk is the image: $2 to $6 are matchParams(ref).
const IMAGE_MATCH = `(image_id = $2
              OR ($3::text IS NOT NULL AND starts_with(image_id, 'sha256:' || $3))
              OR EXISTS (SELECT 1 FROM unnest(repo_digests) d
                         WHERE d = ANY($5) OR split_part(d, '@', 2) = $2)
              OR EXISTS (SELECT 1 FROM unnest(repo_tags) t
                         WHERE t = ANY($4) OR regexp_replace(t, ':[^:/]+$', '') = ANY($6)))`;

function matchParams(ref: string) {
  const { tags, digests, repos } = parseImageRef(ref);
  const shortId = SHORT_ID_RE.test(ref) ? ref.replace(/^sha256:/, "") : null;

  return [ref, shortId, tags, digests, repos];
}

// An image that matches a reference, on a host where it wasn't inspected.
export type UninspectedImage = ResolvedHost & { imageId: string };

// The hosts with the image where it was never inspected, so its platform
// isn't known and lookupImages doesn't find it.
export async function lookupUninspected(
  workspaceId: string,
  ref: string,
): Promise<UninspectedImage[]> {
  const { rows } = await pool.query<UninspectedImage>(
    `SELECT host_id AS id, hostname, label, image_id AS "imageId"
     FROM (SELECT h.id AS host_id, h.hostname, h.label, hi.image_id, hi.repo_tags, hi.repo_digests
           FROM hosts h
           JOIN host_images hi ON hi.host_id = h.id AND hi.removed_at IS NULL
           WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND hi.os IS NULL) hk
     WHERE ${IMAGE_MATCH}
     GROUP BY host_id, hostname, label, image_id
     ORDER BY lower(coalesce(label, hostname)), host_id, image_id`,
    [workspaceId, ...matchParams(ref)],
  );

  return rows;
}

export const lookupImages: ImageLookup = async (workspaceId, ref, platform) => {
  const { rows } = await pool.query<{
    image_id: string;
    os: string;
    arch: string;
    variant: string;
    refs: string[] | null;
  }>(
    `WITH hk AS (
       SELECT hi.image_id, hi.os, hi.arch, hi.variant, hi.repo_tags, hi.repo_digests
       FROM hosts h
       JOIN host_images hi ON hi.host_id = h.id AND hi.removed_at IS NULL
       WHERE h.workspace_id = $1 AND h.archived_at IS NULL AND hi.os IS NOT NULL
     ),
     m AS (
       SELECT DISTINCT image_id, os, arch, variant FROM hk
       WHERE ${IMAGE_MATCH}
         AND ($7::text IS NULL OR (os = $7 AND arch = $8 AND variant = $9))
     )
     SELECT m.image_id, m.os, m.arch, m.variant,
            (SELECT array_agg(DISTINCT r ORDER BY r)
             FROM hk, unnest(hk.repo_tags || hk.repo_digests) r
             WHERE hk.image_id = m.image_id AND hk.os = m.os AND hk.arch = m.arch
               AND hk.variant = m.variant AND r NOT IN ('<none>:<none>', '<none>@<none>')) AS refs
     FROM m
     ORDER BY m.image_id, m.os, m.arch, m.variant
     LIMIT ${CANDIDATES_LISTED + 1}`,
    [
      workspaceId,
      ...matchParams(ref),
      platform?.os ?? null,
      platform?.arch ?? null,
      platform?.variant ?? null,
    ],
  );

  return rows.map((r) => ({
    key: { imageId: r.image_id, os: r.os, arch: r.arch, variant: r.variant },
    refs: r.refs ?? [],
  }));
};

export type ImageDeps = {
  lookup: ImageLookup;
  // Why the image can be on the workspace's hosts all the same; onHosts
  // when it is known to be. whyImageMissing in resolve-image.ts.
  whyMissing: (
    workspaceId: string,
    ref: string,
  ) => Promise<{ onHosts: boolean; text: string } | null>;
  // lookupUninspected: a reference can be another image on each host.
  uninspected: (workspaceId: string, ref: string) => Promise<UninspectedImage[]>;
};

export type FoundImage = ResolvedImage & {
  // Hosts where the reference is a different image that wasn't inspected, so
  // an answer about this one doesn't hold there.
  notInspectedOn: ResolvedHost[];
};

// The hosts of the images, each once.
export const hostsOf = (images: UninspectedImage[]): ResolvedHost[] => [
  ...new Map(
    images.map(({ id, hostname, label }) => [id, { id, hostname, label }] as const),
  ).values(),
];

const HOSTS_NAMED = 10;

// "web-01, db-01 (eu) and 3 more"
export const namedHosts = (hosts: { hostname: string; label: string | null }[], more = 0) => {
  const rest = Math.max(0, hosts.length - HOSTS_NAMED) + more;

  return hosts.slice(0, HOSTS_NAMED).map(hostName).join(", ") + (rest ? ` and ${rest} more` : "");
};

// Tools call findImage (resolve-image.ts), which brings the dependencies.
export async function resolveImage(
  workspaceId: string,
  ref: string,
  platform: string | null,
  { lookup, whyMissing, uninspected }: ImageDeps,
): Promise<FoundImage> {
  const p = platform === null ? null : parsePlatform(platform);

  if (platform !== null && !p) {
    throw new ToolError(
      `${JSON.stringify(platform)} isn't a platform; pass it as os/arch[/variant], e.g. "linux/arm64".`,
    );
  }

  const images = await lookup(workspaceId, ref, p);

  if (images.length === 1) {
    const [image] = images;
    const others = await uninspected(workspaceId, ref);

    return {
      ...image,
      notInspectedOn: hostsOf(others.filter((o) => o.imageId !== image.key.imageId)),
    };
  }

  const on = platform === null ? "" : ` for ${platform}`;

  if (images.length === 0) {
    const why = await whyMissing(workspaceId, ref);

    if (why?.onHosts) throw new ToolError(why.text);

    throw new ToolError(
      `No image with the id, digest or reference ${JSON.stringify(ref)}${on} on this ` +
        `workspace's hosts${why ? " in the data limpet.sh has" : ""}. ` +
        `${why ? `${why.text} ` : ""}list_images shows the images and their ids.`,
    );
  }

  const shown = images
    .slice(0, CANDIDATES_LISTED)
    .map((im) => `${imageName(im)}: ${im.key.imageId} platform ${platformParam(im.key)}`);
  const more = images.length > CANDIDATES_LISTED ? "; and more" : "";
  const known = new Set(images.map((im) => im.key.imageId));
  const unknown = hostsOf(
    (await uninspected(workspaceId, ref)).filter((o) => !known.has(o.imageId)),
  );

  throw new ToolError(
    `Several images match ${JSON.stringify(ref)}${on}; pass one of their ids, with platform when ` +
      `an id has several: ${shown.join("; ")}${more}.` +
      (unknown.length
        ? ` It also matches an image that hasn't been inspected on ${namedHosts(unknown)}.`
        : ""),
  );
}

const REFS_LISTED = 5;

// The image an image tool answered for, as every image tool returns it.
export const imageRef = z.object({
  id: z.string().describe("Pass it (with platform) to the image tools"),
  platform: z.string().describe('os/arch[/variant], e.g. "linux/amd64"'),
  refs: z.array(z.string()).describe("Tags and repo digests on the workspace's hosts"),
  more_refs: z.number(),
  dashboard_url: z.string(),
});

export function imageRefOf(
  im: ResolvedImage,
  ctx: ToolContext,
  tab: "packages" | "vulnerabilities" = "packages",
): z.input<typeof imageRef> {
  return {
    id: im.key.imageId,
    platform: platformLabel(im.key),
    refs: im.refs.slice(0, REFS_LISTED),
    more_refs: Math.max(0, im.refs.length - REFS_LISTED),
    dashboard_url: ctx.dashboardUrl(imageHref(im.key.imageId, { platform: im.key, tab })),
  };
}

// For a tool that answers for one image (findImage): the hosts that its
// answer doesn't cover.
export const notInspectedField = z
  .object({
    hosts: z.array(hostRef).describe(`At most ${HOSTS_NAMED}`),
    more_hosts: z.number(),
  })
  .nullable()
  .describe(
    "Hosts where the same reference is a different image that hasn't been inspected, so its " +
      "packages and vulnerabilities aren't known: this answer isn't about that one. Null when " +
      "there are none",
  );

export function notInspectedOf(
  im: FoundImage,
  ctx: ToolContext,
): z.input<typeof notInspectedField> {
  const hosts = im.notInspectedOn;

  if (!hosts.length) return null;

  return {
    hosts: hosts.slice(0, HOSTS_NAMED).map((h) => hostRefOf(h, ctx)),
    more_hosts: Math.max(0, hosts.length - HOSTS_NAMED),
  };
}

export const renderNotInspected = (r: z.output<typeof notInspectedField>): string[] =>
  r
    ? [
        `The same reference is a different, not inspected image on ${namedHosts(r.hosts, r.more_hosts)}.`,
      ]
    : [];

// The caveat of the field, for a tool's notes.
export function notInspectedNote(r: z.output<typeof notInspectedField>) {
  if (!r) return null;

  const n = r.hosts.length + r.more_hosts;

  return (
    `On ${n === 1 ? "1 host" : `${n} hosts`} the same reference is a different image whose packages ` +
    "and vulnerabilities aren't known (image_not_inspected_on): this answer isn't about it."
  );
}

// "nginx:1.27 (linux/amd64)", or the short id for an untagged image, for
// the text renderings.
export function imageName(im: { key: ImageKey; refs: string[] }): string {
  return `${refLabel(im.refs, im.key.imageId)} (${platformLabel(im.key)})`;
}

// An image's first tag, else its first digest, else its short id.
export function refLabel(refs: string[], imageId: string): string {
  return refs.find((r) => !r.includes("@")) ?? refs[0] ?? shortImageId(imageId);
}
