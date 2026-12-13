import { Activity } from "lucide-react";
import type { Metadata } from "next";

import { tableStateFromParams } from "@/components/data-table/url-params";
import { EmptyState } from "@/components/empty-state";
import { SectionDescription } from "@/components/layout/page-header";
import { OrgLink } from "@/components/org-link";
import { Button } from "@/components/ui/button";
import { MCP_ACTIVITY_TABLE, MCP_CALL_RETENTION_DAYS } from "@/lib/mcp-activity-table";
import {
  getMcpActivity,
  getMcpActivityFacets,
  mcpActivityFilters,
} from "@/lib/queries-mcp-activity";
import type { SearchParams } from "@/lib/search-params";
import { requireViewer } from "@/lib/viewer";

import { INTEGRATIONS_URL } from "../links";
import { ActivityTable } from "./activity-table";

export const metadata: Metadata = { title: "MCP activity" };

// The MCP call log (docs/MCP.md#activity-log): every tool call an app made,
// newest first. Admins see everyone's, members their own
// (queries-mcp-activity.ts enforces it).
export default async function ActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const viewer = await requireViewer((await params).org);
  const state = tableStateFromParams(await searchParams, MCP_ACTIVITY_TABLE);
  const [{ rows, total }, facets] = await Promise.all([
    getMcpActivity(viewer, mcpActivityFilters(state)),
    getMcpActivityFacets(viewer),
  ]);

  if (facets.tools.length === 0) {
    return (
      <EmptyState
        icon={Activity}
        size="section"
        title="No calls yet"
        description={
          viewer.isAdmin
            ? "Each tool call a connected app makes shows up here, with its arguments and result."
            : "Each tool call your connected apps make shows up here, with its arguments and result."
        }
        action={
          <Button asChild variant="outline">
            <OrgLink href={INTEGRATIONS_URL}>How to connect</OrgLink>
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionDescription>
        {viewer.isAdmin
          ? "Every tool call apps made on this install."
          : "Every tool call your apps made."}{" "}
        Calls are kept for {MCP_CALL_RETENTION_DAYS} days.
      </SectionDescription>
      <ActivityTable
        rows={rows}
        total={total}
        state={state}
        facets={facets}
        isAdmin={viewer.isAdmin}
        currentUserId={viewer.userId}
      />
    </div>
  );
}
