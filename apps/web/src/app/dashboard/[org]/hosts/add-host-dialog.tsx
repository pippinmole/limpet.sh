"use client";

import { ArrowLeftIcon, MinusIcon, NetworkIcon, ServerIcon } from "@limpet/ui/lib/chatcn-icons";
import { Spinner } from "@limpet/ui/components/chatcn/spinner";
import { useSearchParams } from "next/navigation";
import { useId, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CollectorAgent } from "@/lib/queries-remote";
import { adminOnly, useViewer } from "@/components/viewer-context";

import { EnrollAgentPanel } from "../agents/register-agent-dialog";
import { addRemoteHost } from "../manage-actions";
import { RemoteTargetPanel } from "./remote-target-panel";

type Step =
  | { kind: "choose" }
  | { kind: "local" }
  | { kind: "remote" }
  | { kind: "setup"; agentId: string; hostId: string };

const TITLES: Record<Step["kind"], [string, string]> = {
  choose: ["Add a host", "How should limpet reach the machine?"],
  local: ["Install the limpet", "Run the limpet on the machine you want to monitor."],
  remote: [
    "Reach it from a limpet",
    "A limpet on the same network reads the host over SSH (read-only SFTP).",
  ],
  setup: ["Connect the host", "Authorize the limpet and confirm the host's identity."],
};

// "Add host" on the Hosts page (DOMAIN_MODEL.md §4.2): either install an
// agent on the machine itself, or have an existing agent reach it over
// SSH. State lives in the content, which unmounts on close, so every open
// starts at the choice.
function AddHostDialogControl({
  serverUrl,
  limitMessage,
  agents,
}: {
  serverUrl: string;
  limitMessage?: string | null;
  agents: CollectorAgent[];
}) {
  const fromSidebar = useSearchParams().get("addHost") === "1";
  const [open, setOpen] = useState(false);

  function handleOpenChange(next: boolean) {
    setOpen(next);

    if (!next && fromSidebar) {
      const url = new URL(window.location.href);

      url.searchParams.delete("addHost");
      window.history.replaceState(null, "", url);
    }
  }

  if (limitMessage)
    return (
      <p role="status" className="text-chatcn-fg-muted max-w-sm text-sm">
        {limitMessage}
      </p>
    );

  return (
    <Dialog open={open || fromSidebar} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button>Add host</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <AddHostFlow serverUrl={serverUrl} agents={agents} />
      </DialogContent>
    </Dialog>
  );
}

function AddHostFlow({ serverUrl, agents }: { serverUrl: string; agents: CollectorAgent[] }) {
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [title, description] = TITLES[step.kind];
  // No way back from "setup": the host already exists by then.
  const canGoBack = step.kind === "local" || step.kind === "remote";

  return (
    <>
      <DialogHeader>
        <div className="flex items-center justify-center gap-1 sm:justify-start">
          {canGoBack && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="-ml-1"
              aria-label="Back"
              title="Back"
              onClick={() => setStep({ kind: "choose" })}
            >
              <ArrowLeftIcon />
            </Button>
          )}
          <DialogTitle>{title}</DialogTitle>
        </div>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>

      {step.kind === "choose" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <ChoiceCard
            icon={<ServerIcon className="size-5" />}
            title="Install the limpet on it"
            body="Run the limpet on the machine. It reports everything, including live ports, processes and (optionally) Docker."
            onClick={() => setStep({ kind: "local" })}
          />
          <ChoiceCard
            icon={<NetworkIcon className="size-5" />}
            title="Reach it from an existing limpet"
            body="For machines you'd rather not install on. A limpet on the same network reads it over SSH."
            onClick={() => setStep({ kind: "remote" })}
            disabledNote={
              agents.length === 0 ? "Needs a limpet on the same network first." : undefined
            }
          >
            <RemoteLimits />
          </ChoiceCard>
        </div>
      )}

      {step.kind === "local" && <EnrollAgentPanel serverUrl={serverUrl} />}

      {step.kind === "remote" && (
        <RemoteHostForm
          agents={agents}
          onAdded={(agentId, hostId) => setStep({ kind: "setup", agentId, hostId })}
        />
      )}

      {step.kind === "setup" && <RemoteTargetPanel agentId={step.agentId} hostId={step.hostId} />}
    </>
  );
}

function ChoiceCard({
  icon,
  title,
  body,
  onClick,
  disabledNote,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  onClick: () => void;
  // Set = the option can't be used yet; says what it needs.
  disabledNote?: string;
  children?: React.ReactNode;
}) {
  const disabled = disabledNote !== undefined;
  const noteId = useId();

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-describedby={disabled ? noteId : undefined}
      className="hover:bg-chatcn-fill-hover focus-visible:ring-chatcn-fg-subtle flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
    >
      <span className="text-chatcn-fg-muted">{icon}</span>
      <span className="font-medium">{title}</span>
      <span className="text-chatcn-fg-muted text-sm">{body}</span>
      {disabledNote && (
        <span id={noteId} className="text-warning-fg text-sm font-medium">
          {disabledNote}
        </span>
      )}
      {children}
    </button>
  );
}

// What a remote (SSH) target doesn't report, so the trade-off is visible
// before choosing. The agent reads it over read-only SFTP: no Docker socket
// (Docker collectors are skipped with "remote host"), and no live procfs
// walk (target.LiveProc), so no TCP/UDP listeners, deleted-library
// processes or service running state; the public IP lookup only describes
// the agent's own network. Port exposure is built from listeners + Docker.
const REMOTE_NOT_COLLECTED = [
  "Docker containers and images",
  "Listening ports and port exposure",
  "Processes that need a restart after upgrades",
  "Whether services are running",
  "Public IP address",
];

function RemoteLimits() {
  return (
    <span className="text-chatcn-fg-muted flex flex-col gap-1 text-xs">
      <span>Not collected over SSH:</span>
      <span className="flex flex-col gap-0.5">
        {REMOTE_NOT_COLLECTED.map((item) => (
          <span key={item} className="flex items-start gap-1.5">
            <MinusIcon className="mt-0.5 size-3 shrink-0" />
            {item}
          </span>
        ))}
      </span>
    </span>
  );
}

function RemoteHostForm({
  agents,
  onAdded,
}: {
  agents: CollectorAgent[];
  onAdded: (agentId: string, hostId: string) => void;
}) {
  const { slug } = useViewer();
  const online = agents.find((a) => a.status === "online");
  const [agentId, setAgentId] = useState(online?.id ?? agents[0]?.id ?? "");
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("limpet");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (agents.length === 0) {
    return (
      <p className="text-chatcn-fg-muted text-sm">
        You don&apos;t have a limpet yet. Install one on a machine on the same network as the host
        (&quot;Install the limpet on it&quot;), then come back here.
      </p>
    );
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = await addRemoteHost(slug, {
        agentId,
        address: address.trim(),
        port: Number(port),
        username: username.trim(),
        label: label.trim(),
      });

      if (res.ok) onAdded(agentId, res.hostId);
      else setError(res.error);
    });
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="remote-agent">Limpet</Label>
        <Select value={agentId} onValueChange={setAgentId}>
          <SelectTrigger id="remote-agent">
            <SelectValue placeholder="Choose a limpet" />
          </SelectTrigger>
          <SelectContent>
            {agents.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
                {a.status !== "online" && (
                  <span className="text-chatcn-fg-muted"> ({a.status})</span>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-chatcn-fg-muted text-xs">
          It must be able to reach the host&apos;s SSH port.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-[1fr_6rem]">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="remote-address">IP address or DNS name</Label>
          <Input
            id="remote-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="10.0.0.12 or db-1.internal"
            maxLength={253}
            required
            autoComplete="off"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="remote-port">SSH port</Label>
          <Input
            id="remote-port"
            type="number"
            min={1}
            max={65535}
            value={port}
            onChange={(e) => setPort(e.target.value)}
            required
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="remote-user">Username</Label>
          <Input
            id="remote-user"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            maxLength={32}
            required
            autoComplete="off"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="remote-label">Display name (optional)</Label>
          <Input
            id="remote-label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={100}
            placeholder="Defaults to its hostname"
          />
        </div>
      </div>

      {error && <p className="text-chatcn-red text-sm">{error}</p>}

      <div className="flex justify-end">
        <Button type="submit" disabled={pending || !agentId || !address.trim()}>
          {pending && <Spinner />}
          Add host
        </Button>
      </div>
    </form>
  );
}

// Write controls: admins only (docs/MEMBERS.md); the server re-checks.
export const AddHostDialog = adminOnly(AddHostDialogControl);
