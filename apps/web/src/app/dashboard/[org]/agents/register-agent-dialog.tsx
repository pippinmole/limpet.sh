"use client";

import { TriangleAlertIcon, CircleCheckIcon } from "@limpet/ui/lib/chatcn-icons";
import { Spinner } from "@limpet/ui/components/chatcn/spinner";
import { useEffect, useState, useTransition } from "react";

import {
  type EnrollmentStatus,
  getEnrollmentStatus,
  issueEnrollmentToken,
} from "@/app/dashboard/[org]/actions";
import { OrgLink } from "@/components/org-link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@limpet/ui/components/chatcn/copy-button";
import {
  DOCKER_SOCKET_MOUNT,
  DockerSocketAlternatives,
  DockerSocketGrant,
} from "@/components/docker-socket-notes";
import { HOST_MOUNTS } from "@/lib/host-mounts";
import { AGENT_ACCESS_URL, agentInstallCommand } from "@/lib/install-commands";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { adminOnly, useViewer } from "@/components/viewer-context";

const POLL_MS = 3000;

// limpet-agent-data is the agent's data directory (a folder): its
// credentials.json and its SSH key for remote hosts. Without a persistent
// volume there, the read-only container can't save its credentials.
// withDocker adds the opt-in Docker socket mount
// (docs/decisions/docker-collection.md), the same line as agent/docker-compose.example.yml.
// image comes from issueEnrollmentToken (lib/agent-image.ts), never
// hard-coded here.
export function dockerRunCommand(
  serverUrl: string,
  token: string,
  withDocker: boolean,
  image: string,
): string {
  const socket = withDocker ? `\n  ${DOCKER_SOCKET_MOUNT} \\` : "";
  const hostMounts = HOST_MOUNTS.map((m) => `  ${m} \\`).join("\n");

  return `docker run -d --restart unless-stopped \\
  --pid host --network host --read-only \\
  --cap-drop ALL --security-opt no-new-privileges:true \\
${hostMounts}
  -v limpet-agent-data:/var/lib/limpet \\${socket}
  -e LIMPET_SERVER_URL=${serverUrl} \\
  -e LIMPET_ENROLLMENT_TOKEN=${token} \\
  ${image}`;
}

// One-time token generation, the agent install command, then live progress
// (polled): waiting for the agent, enrolled and waiting for its first
// report, connected. The panel owns its state, so unmounting it (closing
// the dialog) drops the token: a re-open never shows a stale/reusable
// secret. defaultWithDocker pre-ticks the container's Docker option (opened
// from a host's Containers / Images tab); the host command collects Docker
// on its own.
export function EnrollAgentPanel({
  serverUrl,
  defaultWithDocker = false,
}: {
  serverUrl: string;
  defaultWithDocker?: boolean;
}) {
  const { slug } = useViewer();
  const [issued, setIssued] = useState<{
    token: string;
    issuedAt: string;
    agentImage: string;
  } | null>(null);
  const [agentName, setAgentName] = useState("");
  const [withDocker, setWithDocker] = useState(defaultWithDocker);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function handleGenerate() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await issueEnrollmentToken(slug, agentName);

        if (result.ok) setIssued(result);
        else setError(result.error);
      } catch {
        setError("Could not generate a token. Please try again.");
      }
    });
  }

  if (!issued) {
    return (
      <div className="flex flex-col gap-4">
        {error && (
          <Alert variant="destructive">
            <TriangleAlertIcon className="h-4 w-4" />
            <AlertTitle>Error</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <p className="text-chatcn-fg-muted text-sm">
          The limpet (agent) is a small service that reads the machine and reports read-only facts
          to limpet.sh, outbound only. It enrolls with a one-time token that expires in 1 hour if
          unused.
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="agent-name">Limpet name (optional)</Label>
          <Input
            id="agent-name"
            value={agentName}
            maxLength={100}
            onChange={(e) => setAgentName(e.target.value)}
            placeholder="Defaults to the host's hostname"
          />
        </div>
        <div className="flex justify-end">
          <Button onClick={handleGenerate} disabled={pending}>
            {pending && <Spinner />}
            Generate install command
          </Button>
        </div>
      </div>
    );
  }

  const { token, issuedAt, agentImage } = issued;
  const hostCommand = agentInstallCommand(serverUrl, token);
  const command = dockerRunCommand(serverUrl, token, withDocker, agentImage);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">Run this on the machine you want to monitor</p>
        <div className="relative">
          <pre className="bg-chatcn-fill rounded-md border p-3 pr-12 text-xs wrap-anywhere whitespace-pre-wrap">
            {hostCommand}
          </pre>
          <CopyButton className="absolute top-2 right-2" value={hostCommand} />
        </div>
        <p className="text-chatcn-fg-muted text-xs">
          Runs as a systemd service on Debian and Ubuntu. If Docker is installed, the limpet joins
          the <code>docker</code> group to list containers and images, which is root-equivalent
          access. Add <code>LIMPET_NO_DOCKER=1</code> to opt out. Even without Docker it can read
          any file and other processes&apos; memory (
          <a
            href={AGENT_ACCESS_URL}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4"
          >
            details
          </a>
          ). Run the command again to upgrade.
        </p>
      </div>

      <details className="text-sm">
        <summary className="text-chatcn-fg-muted hover:text-chatcn-fg cursor-pointer">
          Run it as a container instead
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <DockerCollectionOption checked={withDocker} onChange={setWithDocker} />
          <div className="relative">
            <pre className="bg-chatcn-fill overflow-x-auto rounded-md border p-3 pr-12 text-xs">
              {command}
            </pre>
            <CopyButton className="absolute top-2 right-2" value={command} />
          </div>
          <p className="text-chatcn-fg-muted text-xs">
            The <code>limpet-agent-data</code> volume keeps the limpet&apos;s credentials and its
            SSH key for remote hosts. Keep it when upgrading or re-creating the container.
          </p>
        </div>
      </details>

      <div className="border-warning/40 bg-warning/10 flex gap-3 rounded-lg border px-4 py-3 text-sm">
        <TriangleAlertIcon className="text-warning-fg mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="flex flex-col gap-1">
          <p className="text-warning-fg font-medium">Copy this now</p>
          <p className="text-chatcn-fg-muted">
            The token in the command is shown only once. If you lose it, close this dialog and
            generate a new one.
          </p>
        </div>
      </div>

      <details className="text-sm">
        <summary className="text-chatcn-fg-muted hover:text-chatcn-fg cursor-pointer">
          Show token only
        </summary>
        <div className="mt-2 flex flex-col gap-1.5">
          <Label htmlFor="enrollment-token">Enrollment token</Label>
          <div className="relative">
            <Input
              id="enrollment-token"
              readOnly
              value={token}
              className="pr-12 font-mono text-xs"
            />
            <CopyButton className="absolute top-1/2 right-1 -translate-y-1/2" value={token} />
          </div>
        </div>
      </details>

      <EnrollmentProgress token={token} issuedAt={issuedAt} />
    </div>
  );
}

// Polls getEnrollmentStatus until the agent's host is reporting or the
// token expires.
function EnrollmentProgress({ token, issuedAt }: { token: string; issuedAt: string }) {
  const { slug } = useViewer();
  const [status, setStatus] = useState<EnrollmentStatus>({ state: "waiting" });
  const done = status.state === "reporting" || status.state === "expired";

  useEffect(() => {
    if (done) return;

    let cancelled = false;

    const load = async () => {
      const s = await getEnrollmentStatus(slug, token, issuedAt).catch(() => undefined);

      if (!cancelled && s !== undefined) setStatus(s);
    };

    const id = setInterval(load, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [slug, token, issuedAt, done]);

  if (status.state === "reporting") {
    return (
      <div
        role="status"
        className="border-success/40 bg-success/10 flex flex-col gap-3 rounded-lg border px-4 py-3 text-sm"
      >
        <p className="flex items-center gap-2 font-medium">
          <CircleCheckIcon className="text-success-fg size-4 shrink-0" aria-hidden />
          Connected: {status.hostname} is reporting
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm">
            <OrgLink href={`/hosts/${status.hostId}`}>Open host</OrgLink>
          </Button>
          <Button asChild size="sm" variant="outline">
            <OrgLink href="/settings/alert-rules">Next: set up alerts</OrgLink>
          </Button>
        </div>
      </div>
    );
  }

  if (status.state === "expired") {
    return (
      <p role="status" className="text-chatcn-fg-muted text-sm">
        This token expired before a limpet used it. Close this dialog and generate a new one.
      </p>
    );
  }

  return (
    <div
      role="status"
      className="text-chatcn-fg-muted flex items-center gap-2 rounded-lg border px-4 py-3 text-sm"
    >
      <Spinner className="size-4 shrink-0" />
      {status.state === "enrolled" ? (
        <span>
          Limpet <span className="text-chatcn-fg font-medium">{status.agentName}</span> enrolled,
          waiting for its first report…
        </span>
      ) : (
        <span>Waiting for the limpet to connect…</span>
      )}
    </div>
  );
}

// Opt-in Docker collection: adds the socket mount to the command. Off by
// default because socket access is root on the host; the copy says so
// plainly (docs/decisions/docker-collection.md).
function DockerCollectionOption({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-md border p-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          className="accent-chatcn-primary size-4"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        Collect Docker containers and images
      </label>
      <p className="text-chatcn-fg-muted text-xs">
        <DockerSocketGrant />
      </p>
      {checked && <DockerSocketAlternatives />}
    </div>
  );
}

// "Install a limpet" on the Limpets page. The Hosts page's "Add host" offers
// the same panel as its "install the agent on this machine" option, and a
// remote host's Containers / Images tabs open it to install an agent there.
function RegisterAgentDialogControl({
  serverUrl,
  limitMessage,
  triggerLabel = "Install a limpet",
  triggerVariant = "default",
  defaultWithDocker = false,
}: {
  serverUrl: string;
  limitMessage?: string | null;
  triggerLabel?: string;
  triggerVariant?: "default" | "outline";
  defaultWithDocker?: boolean;
}) {
  if (limitMessage)
    return (
      <p role="status" className="text-chatcn-fg-muted max-w-sm text-sm">
        {limitMessage}
      </p>
    );

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant={triggerVariant}>{triggerLabel}</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Install the limpet</DialogTitle>
          <DialogDescription>Run the limpet on the machine you want to monitor.</DialogDescription>
        </DialogHeader>
        <EnrollAgentPanel serverUrl={serverUrl} defaultWithDocker={defaultWithDocker} />
      </DialogContent>
    </Dialog>
  );
}

// Write controls: admins only (docs/MEMBERS.md); the server re-checks.
export const RegisterAgentDialog = adminOnly(RegisterAgentDialogControl);
