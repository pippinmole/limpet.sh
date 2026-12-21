"use client";

import {
  ChevronRightIcon,
  ExternalLinkIcon,
  ShieldAlertIcon,
  TriangleAlertIcon,
  CircleCheckIcon,
} from "@limpet/ui/lib/chatcn-icons";
import { Spinner } from "@limpet/ui/components/chatcn/spinner";
import { Eye, EyeOff } from "lucide-react";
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

const dockerDocs = "https://docs.limpet.sh/docs/core/install-agent#run-in-docker";

// Closing the dialog discards the one-time token and stops polling.
export function EnrollAgentPanel({ serverUrl }: { serverUrl: string }) {
  const { slug } = useViewer();
  const [issued, setIssued] = useState<{
    token: string;
    issuedAt: string;
    agentVersion: string | null;
    agentImage: string;
  } | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [agentName, setAgentName] = useState("");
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
          Generate a one-time token to connect this machine. It expires in one hour.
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
            Generate enrollment token
          </Button>
        </div>
      </div>
    );
  }

  const { token, issuedAt, agentVersion, agentImage } = issued;
  const hostCommand = agentInstallCommand(serverUrl, agentVersion);

  const visibilityLabel = showToken ? "Hide token" : "Show token";

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <section className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <span className="bg-chatcn-fill grid size-5 place-items-center rounded-full text-xs">
              1
            </span>
            Run on the host
          </h3>
          <span className="text-chatcn-fg-muted text-xs">Debian / Ubuntu</span>
        </div>
        <div className="bg-chatcn-fill flex items-start gap-2 rounded-lg border p-2">
          <pre className="min-w-0 flex-1 p-1 font-mono text-xs leading-5 wrap-anywhere whitespace-pre-wrap">
            {hostCommand}
          </pre>
          <CopyButton
            variant="ghost"
            label="Copy install command"
            title="Copy install command"
            value={hostCommand}
          />
        </div>
        <details className="group text-chatcn-fg-muted text-xs">
          <summary className="hover:text-chatcn-fg flex w-fit cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden">
            <ShieldAlertIcon className="size-3.5" />
            Host permissions and options
            <ChevronRightIcon className="size-3 transition-transform group-open:rotate-90" />
          </summary>
          <div className="mt-2 grid gap-2 pl-5 leading-relaxed">
            <p>
              The systemd service can read all files and process memory. The Docker group grants
              root-equivalent access. Add <code>--no-docker</code> after <code>--install-only</code>{" "}
              to skip it.{" "}
              <a
                href={AGENT_ACCESS_URL}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                Review permissions
              </a>
            </p>
            <p>
              Already installed? Run <code>sudo limpet up</code> to enroll or{" "}
              <a
                href="https://docs.limpet.sh/docs/core/upgrade#upgrade-a-limpet"
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                upgrade an enrolled limpet
              </a>
              .
            </p>
            <p className="wrap-anywhere">
              Container image <code>{agentImage}</code>
            </p>
          </div>
        </details>
      </section>
      <section className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <span className="bg-chatcn-fill grid size-5 place-items-center rounded-full text-xs">
              2
            </span>
            Paste the token when prompted
          </h3>
          <span className="text-chatcn-fg-muted shrink-0 text-xs">Valid for 1 hour</span>
        </div>
        <div className="flex items-center rounded-lg border p-1">
          <code className="min-w-0 flex-1 px-2 text-xs wrap-anywhere select-all">
            {showToken ? (
              token
            ) : (
              <span
                aria-label="Token hidden"
                className="text-chatcn-fg-muted tracking-widest select-none"
              >
                ••••••••••••
              </span>
            )}
          </code>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={visibilityLabel}
            title={visibilityLabel}
            onClick={() => setShowToken(!showToken)}
          >
            {showToken ? <EyeOff /> : <Eye />}
          </Button>
          <CopyButton
            variant="ghost"
            label="Copy enrollment token"
            title="Copy enrollment token"
            value={token}
          />
        </div>
        <p className="text-chatcn-fg-muted text-xs">
          The terminal hides your input. Press Enter to connect.
        </p>
      </section>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <EnrollmentProgress token={token} issuedAt={issuedAt} />
        <Button variant="outline" size="sm" asChild>
          <a href={dockerDocs} target="_blank" rel="noreferrer">
            Docker guide <ExternalLinkIcon className="size-3.5" />
          </a>
        </Button>
      </div>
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
    <div role="status" className="text-chatcn-fg-muted flex items-center gap-2 text-xs">
      <Spinner className="size-4 shrink-0" />
      {status.state === "enrolled" ? (
        <span>
          Limpet <span className="text-chatcn-fg font-medium">{status.agentName}</span> enrolled,
          waiting for its first report…
        </span>
      ) : (
        <span>Waiting for connection…</span>
      )}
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
}: {
  serverUrl: string;
  limitMessage?: string | null;
  triggerLabel?: string;
  triggerVariant?: "default" | "outline";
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
        <EnrollAgentPanel serverUrl={serverUrl} />
      </DialogContent>
    </Dialog>
  );
}

// Write controls: admins only (docs/MEMBERS.md); the server re-checks.
export const RegisterAgentDialog = adminOnly(RegisterAgentDialogControl);
