import { TriangleAlertIcon } from "@limpet/ui/lib/chatcn-icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { Refusal } from "@/lib/queries-limits";
import { formatDateTime } from "@/lib/time";

const advice = {
  host_limit: "Server limit reached. Archive or delete a server to make room for this one.",
  host_archived: "This server is archived. Unarchive it to collect reports again.",
  too_large:
    "The snapshot exceeded 16 MiB. Check the limpet logs and upgrade the limpet if needed.",
};

export function RefusalNotice({ refusals }: { refusals: Refusal[] }) {
  if (!refusals.length) return null;

  return (
    <Alert>
      <TriangleAlertIcon className="text-warning-fg size-4" aria-hidden />
      <AlertTitle>{refusals.length === 1 ? "Snapshot refused" : "Snapshots refused"}</AlertTitle>
      <AlertDescription>
        <ul className="space-y-2">
          {refusals.map(({ agentName, hostname, reason, refusedAt }) => (
            <li key={JSON.stringify([agentName, hostname, refusedAt])} className="wrap-anywhere">
              <strong>{hostname ?? agentName}</strong> · {formatDateTime(refusedAt.toISOString())}
              <p>{advice[reason]}</p>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
