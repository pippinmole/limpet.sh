import { orgPath } from "@/lib/organizations/path";
import type { McpViewer } from "@/lib/viewer";

import {
  gapsByHost,
  listGaps,
  type DataSource,
  type GapReason,
  type GetDataStatus,
  type GetHostDataStatus,
} from "./data-status";
import type { McpCallRecord } from "./log";
import { createRateLimiter } from "./rate-limit";
import { resolveHost, resolveImage, type ResolvedHost, type ResolvedImage } from "./resolve";
import type { ToolContext, ToolDeps } from "./tool";

// Shared fixtures for the MCP tool tests: a member viewer, a tool context
// with a fixed dashboard base, and deps that record log rows.

export const WORKSPACE = "22222222-2222-4222-8222-222222222222";

export const testViewer: McpViewer = {
  userId: "11111111-1111-4111-8111-111111111111",
  workspaceId: WORKSPACE,
  slug: "acme",
  organizationName: "Acme",
  role: "member",
  isAdmin: false,
  isOwner: false,
  email: "m@example.com",
  name: "M",
  username: "m",
  mustChangePassword: false,
  credential: {
    kind: "oauth",
    clientId: "https://claude.ai/oauth/claude-code-client-metadata",
    oauthClientId: "client-row-id",
    clientName: "Claude Code",
    scopes: ["mcp:read"],
  },
};

export const BASE = "https://limpet.example.com";

export const testCtx: ToolContext = {
  viewer: testViewer,
  dashboardUrl: (p) => `${BASE}${orgPath(testViewer.slug, p)}`,
};

export function testDeps() {
  const logged: McpCallRecord[] = [];
  const deps: ToolDeps = {
    log: async (call) => {
      logged.push(call);
    },
    limiter: createRateLimiter({ limit: 1000, windowMs: 60_000, now: () => 0 }),
    now: () => 0,
  };

  return { deps, logged };
}

export const resultText = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;

// Host lookup for the host tools' tests, through the real resolveHost:
// "web-01" (or its id) is one host, "dup" names two, anything else none.
export const HOST: ResolvedHost = {
  id: "33333333-3333-4333-8333-333333333333",
  hostname: "web-01",
  label: null,
};

const DUPLICATES: ResolvedHost[] = [
  { id: "44444444-4444-4444-8444-444444444444", hostname: "dup", label: "eu" },
  { id: "55555555-5555-4555-8555-555555555555", hostname: "dup", label: null },
];

export const fakeResolveHost = (workspaceId: string, ref: string) =>
  resolveHost(workspaceId, ref, async (ws) => {
    if (ws !== WORKSPACE) return [];

    if (ref === HOST.hostname || ref === HOST.id) return [HOST];

    return ref === "dup" ? DUPLICATES : [];
  });

// Each host tool's host argument: one host resolves, an unknown or
// ambiguous one is a tool error.
export async function expectHostErrors(
  call: (host: string) => Promise<{ isError?: boolean; content: unknown }>,
) {
  const unknown = await call("nope");

  if (!unknown.isError || !resultText(unknown).includes('No host with the id or hostname "nope"'))
    throw new Error(`unknown host: ${resultText(unknown)}`);

  const dup = await call("dup");

  if (
    !dup.isError ||
    !resultText(dup).includes(`dup (eu): ${DUPLICATES[0].id}; dup: ${DUPLICATES[1].id}`)
  )
    throw new Error(`ambiguous host: ${resultText(dup)}`);
}

// Image lookup for the image tools' tests, through the real resolveImage:
// "nginx:1.27" (or its id) is one image, "multi" has two platforms,
// anything else none.
export const IMAGE: ResolvedImage = {
  key: {
    imageId: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    os: "linux",
    arch: "amd64",
    variant: "",
  },
  refs: ["nginx:1.27", "nginx@sha256:bbbb"],
};

const MULTI: ResolvedImage[] = [
  { key: { imageId: "sha256:cccc", os: "linux", arch: "amd64", variant: "" }, refs: ["multi:1"] },
  { key: { imageId: "sha256:cccc", os: "linux", arch: "arm64", variant: "v8" }, refs: ["multi:1"] },
];

export const fakeResolveImage = (workspaceId: string, ref: string, platform: string | null) =>
  resolveImage(workspaceId, ref, platform, {
    lookup: async (ws, r, p) => {
      if (ws !== WORKSPACE) return [];

      if (r === "nginx:1.27" || r === IMAGE.key.imageId) return [IMAGE];

      if (r !== "multi") return [];

      return MULTI.filter((m) => !p || (m.key.arch === p.arch && m.key.variant === p.variant));
    },
    whyMissing: async () => null,
    uninspected: async () => [],
  });

// Each image tool's image argument: one image resolves, an unknown or
// ambiguous one is a tool error naming the candidates' platforms.
export async function expectImageErrors(
  call: (image: string) => Promise<{ isError?: boolean; content: unknown }>,
) {
  const unknown = await call("nope:1");

  if (!unknown.isError || !resultText(unknown).includes('reference "nope:1"'))
    throw new Error(`unknown image: ${resultText(unknown)}`);

  const multi = await call("multi");

  if (
    !multi.isError ||
    !resultText(multi).includes(
      "multi:1 (linux/amd64): sha256:cccc platform linux/amd64; multi:1 (linux/arm64/v8): sha256:cccc platform linux/arm64/v8",
    )
  )
    throw new Error(`ambiguous image: ${resultText(multi)}`);
}

// data_status for the tool tests: every source current, or with `reason` a
// gap on "unread-01" in each. Records the sources and hosts asked for.
export function fakeDataStatus(
  reason?: GapReason,
  hostId = "unread",
  confirmedAt: string | null = null,
) {
  const asked: [readonly string[], string[] | null][] = [];

  const factsOf = (sources: readonly DataSource[]) =>
    sources.map((source) => ({
      source,
      current: 1,
      notApplicable: 0,
      gaps: reason
        ? [
            {
              host: {
                id: hostId,
                hostname: "unread-01",
                label: null,
                reports: [],
                latest: null,
                releaseAssessed: null,
                stored: {},
              },
              clusterId: null,
              reason,
              confirmedAt,
              detail: null,
            },
          ]
        : [],
    }));

  const getDataStatus: GetDataStatus = async (ctx, sources, hostIds = null) => {
    asked.push([sources, hostIds]);

    return factsOf(sources).map((s) => listGaps(s, ctx));
  };

  const getHostDataStatus: GetHostDataStatus = async (ctx, sources, hostIds = null) => ({
    status: await getDataStatus(ctx, sources, hostIds),
    missing: gapsByHost(factsOf(sources)),
  });

  return { getDataStatus, getHostDataStatus, asked };
}
