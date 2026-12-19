import { FileTextIcon } from "@limpet/ui/lib/chatcn-icons";
import { FileChartColumn } from "lucide-react";
import type { Metadata } from "next";

import { EmptyState } from "@/components/empty-state";
import { PageHeader, SectionHeading } from "@/components/layout/page-header";
import { CHANNELS_URL } from "@/components/notifications/links";
import { OrgLink } from "@/components/org-link";
import { Button } from "@/components/ui/button";
import { requireViewer } from "@/lib/viewer";
import { getChannels } from "@/lib/queries-notifications";
import { getRecentReports, getReportSchedules } from "@/lib/queries-reports";
import { formatRunAt, NEXT_RUN_PENDING } from "@/lib/report-schedules";
import { formatDateTime, relativeTime } from "@/lib/time";

import { RecentReports } from "./recent-reports";
import { AddScheduleButton, ReportsTable } from "./reports-table";

export const metadata: Metadata = { title: "Reports" };

const RECENT = 10;

// Report schedules and the newest reports across them. A schedule's full
// history is /reports/schedules/[scheduleId]; one report is
// /reports/[id] (the link in emails and ntfy).
export default async function ReportsPage({ params }: { params: Promise<{ org: string }> }) {
  const { workspaceId } = await requireViewer((await params).org);
  const [channels, schedules, recent] = await Promise.all([
    getChannels(workspaceId),
    getReportSchedules(workspaceId),
    getRecentReports(workspaceId, RECENT),
  ]);
  // Format once for both SSR and hydration. Intl short zone names can
  // differ across runtimes, and relative times can cross a minute boundary.
  const rows = schedules.map((s) => ({
    ...s,
    nextLabel: formatRunAt(s.nextRunAt, s.timezone, NEXT_RUN_PENDING),
    nextTitle: s.nextRunAt
      ? formatDateTime(s.nextRunAt)
      : "The worker works it out within a minute",
    lastLabel: relativeTime(s.lastRunAt),
    lastTitle: formatRunAt(s.lastRunAt, s.timezone),
  }));
  const noChannels = channels.length === 0;

  return (
    <main className="flex min-h-0 flex-1 flex-col gap-6 p-4 sm:p-6">
      <PageHeader
        title="Reports"
        description="Scheduled patch lists for your whole estate, delivered to your channels."
        // The empty state carries the action when there are no schedules.
        actions={schedules.length > 0 && <AddScheduleButton channels={channels} />}
      />

      {schedules.length === 0 ? (
        <EmptyState
          icon={FileChartColumn}
          size="page"
          title="No report schedules yet"
          description="Alerts tell you when something changes; a report tells you where things stand: what to patch now, this week and when convenient, images to update, reboots, and limpets that stopped reporting, compared with the previous report."
          steps={[
            {
              label: noChannels ? (
                <OrgLink href={CHANNELS_URL} className="underline-offset-4 hover:underline">
                  Add a channel
                </OrgLink>
              ) : (
                "Add a channel"
              ),
              done: !noChannels,
            },
            { label: "Create a schedule, for example every Monday morning", done: false },
          ]}
          action={
            noChannels ? (
              <Button asChild>
                <OrgLink href={CHANNELS_URL}>Add a channel</OrgLink>
              </Button>
            ) : (
              <AddScheduleButton channels={channels} />
            )
          }
        />
      ) : (
        <>
          <section aria-labelledby="schedules-heading" className="flex flex-col gap-3">
            <SectionHeading
              description={
                <>
                  &ldquo;Send now&rdquo; on a schedule sends a report straight away; its past
                  reports are one click away in the menu.
                </>
              }
            >
              <span id="schedules-heading">Schedules</span>
            </SectionHeading>
            <ReportsTable schedules={rows} channels={channels} />
          </section>

          <section aria-labelledby="recent-heading" className="flex flex-col gap-3">
            <SectionHeading description={`The newest ${RECENT} across all schedules.`}>
              <span id="recent-heading">Recent reports</span>
            </SectionHeading>
            {recent.length === 0 ? (
              <EmptyState
                icon={FileTextIcon}
                size="inline"
                title="No reports yet"
                description="The first one is generated at the next scheduled time, or use &ldquo;Send now&rdquo; to get one straight away."
              />
            ) : (
              <RecentReports reports={recent} />
            )}
          </section>
        </>
      )}
    </main>
  );
}
