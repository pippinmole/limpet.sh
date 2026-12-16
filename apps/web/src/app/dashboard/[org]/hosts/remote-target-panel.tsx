"use client";

import { Spinner } from "@limpet/ui/components/chatcn/spinner";

import { TriangleAlertIcon, CircleCheckIcon, KeyRoundIcon } from "@limpet/ui/lib/chatcn-icons";
import { useEffect, useState, useTransition } from "react";

import { CopyButton } from "@limpet/ui/components/chatcn/copy-button";
import { OrgLink } from "@/components/org-link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useViewer } from "@/components/viewer-context";
import type { RemoteTarget } from "@/lib/queries-remote";
import { relativeTime } from "@/lib/time";

import { confirmHostKey, fetchRemoteTarget } from "../manage-actions";

const POLL_MS = 3000;

// The agent's key, locked down to read-only SFTP on the remote side: no
// shell, no forwarding, and sftp-server refuses every write (-R).
function authorizedKeysLine(publicKey: string): string {
  return `restrict,command="/usr/lib/openssh/sftp-server -R" ${publicKey}`;
}

// Safe to re-run: the user is only created when missing and the key line
// only appended when it isn't there yet.
function setupCommands(username: string, publicKey: string): string {
  const home = `/home/${username}`;
  const keys = `${home}/.ssh/authorized_keys`;
  const line = authorizedKeysLine(publicKey);

  return [
    `id -u ${username} >/dev/null 2>&1 || sudo useradd --system --create-home --home-dir ${home} --shell /bin/sh ${username}`,
    `sudo install -d -m 700 -o ${username} -g ${username} ${home}/.ssh`,
    `sudo grep -qxF '${line}' ${keys} 2>/dev/null || echo '${line}' | sudo tee -a ${keys} >/dev/null`,
    `sudo chown ${username}:${username} ${keys}`,
    `sudo chmod 600 ${keys}`,
  ].join("\n");
}

const HOST_KEY_FILE: Record<string, string> = {
  "ssh-ed25519": "ssh_host_ed25519_key.pub",
  "ssh-rsa": "ssh_host_rsa_key.pub",
  "ecdsa-sha2-nistp256": "ssh_host_ecdsa_key.pub",
  "ecdsa-sha2-nistp384": "ssh_host_ecdsa_key.pub",
  "ecdsa-sha2-nistp521": "ssh_host_ecdsa_key.pub",
};

const ERROR_TITLE: Record<string, string> = {
  auth_failed: "The host refused the limpet's key",
  unreachable: "The limpet can't reach the host",
  sftp_failed: "Connected, but SFTP isn't available",
  push_failed: "Collected, but the push to the server failed",
};

function CodeBlock({ text }: { text: string }) {
  return (
    <div className="relative">
      <pre className="bg-chatcn-fill overflow-x-auto rounded-md border p-3 pr-12 text-xs whitespace-pre">
        {text}
      </pre>
      <CopyButton className="absolute top-2 right-2" value={text} />
    </div>
  );
}

// Setup and connection state of one remote host, refreshed every few
// seconds: authorize the agent's key on the host, confirm the host key
// the agent reported, then wait for the first snapshot.
export function RemoteTargetPanel({
  agentId,
  hostId,
  initial = null,
}: {
  agentId: string;
  hostId: string;
  initial?: RemoteTarget | null;
}) {
  const { slug } = useViewer();
  const [target, setTarget] = useState<RemoteTarget | null>(initial);
  const [loaded, setLoaded] = useState(initial !== null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const t = await fetchRemoteTarget(slug, agentId, hostId).catch(() => undefined);

      if (cancelled || t === undefined) return;

      setTarget(t);
      setLoaded(true);
    };

    void load();
    const id = setInterval(load, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [slug, agentId, hostId]);

  if (!loaded) {
    return (
      <div className="text-chatcn-fg-muted flex items-center gap-2 text-sm">
        <Spinner className="size-4" /> Loading…
      </div>
    );
  }

  if (!target) {
    return <p className="text-chatcn-fg-muted text-sm">This remote host no longer exists.</p>;
  }

  const t = target;
  const connected = t.lastCollectedAt !== null && t.errorCode === null;
  const mismatch = t.errorCode === "host_key_mismatch";
  const needsKey = t.pendingKey !== null;
  // Once the agent has collected the host its key is in; only an auth
  // failure brings the instructions back.
  const showAuthorize = !connected && (t.lastCollectedAt === null || t.errorCode === "auth_failed");

  function handleConfirm(key: string) {
    setConfirmError(null);
    startTransition(async () => {
      const res = await confirmHostKey(slug, agentId, hostId, key);

      if (!res.ok) setConfirmError(res.error);

      const next = await fetchRemoteTarget(slug, agentId, hostId).catch(() => undefined);

      if (next !== undefined) setTarget(next);
    });
  }

  return (
    <div className="flex flex-col gap-5 text-sm">
      <p className="text-chatcn-fg-muted">
        <span className="text-chatcn-fg font-medium">{t.agentName}</span> reads{" "}
        <span className="text-chatcn-fg font-mono">
          {t.username}@{t.address}:{t.port}
        </span>{" "}
        over read-only SFTP.
        {t.agentStatus !== "online" && (
          <span className="text-warning-fg">
            {" "}
            The limpet is {t.agentStatus === "never" ? "not connected yet" : t.agentStatus}, so
            nothing will happen until it reports in.
          </span>
        )}
      </p>

      {connected && (
        <Alert>
          <CircleCheckIcon className="h-4 w-4" />
          <AlertTitle>Connected</AlertTitle>
          <AlertDescription>
            Last snapshot {relativeTime(t.lastCollectedAt)}.{" "}
            <OrgLink href={`/hosts/${t.hostId}`} className="underline">
              Open {t.label ?? t.hostname}
            </OrgLink>
          </AlertDescription>
        </Alert>
      )}

      {showAuthorize && (
        <section className="flex flex-col gap-2">
          <h3 className="font-medium">1. Authorize the limpet on the host</h3>
          {t.agentPublicKey ? (
            <>
              <p className="text-chatcn-fg-muted">
                Run this on <span className="font-mono">{t.address}</span>. It creates a{" "}
                <span className="font-mono">{t.username}</span> user if there isn&apos;t one (for an
                existing user, adjust the home directory) and lets the limpet&apos;s key in, limited
                to reading files. It&apos;s safe to run again. The limpet never runs commands on the
                host.
              </p>
              <CodeBlock text={setupCommands(t.username, t.agentPublicKey)} />
              <p className="text-chatcn-fg-muted text-xs">
                On RHEL, Fedora and derivatives the SFTP server is{" "}
                <span className="font-mono">/usr/libexec/openssh/sftp-server</span>.
              </p>
            </>
          ) : (
            <p className="text-chatcn-fg-muted">Waiting for the limpet to report its SSH key…</p>
          )}
        </section>
      )}

      {needsKey && t.pendingKey && (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 font-medium">
            <KeyRoundIcon className="size-4" />
            {mismatch ? "The host key changed" : "2. Confirm the host key"}
          </h3>
          {mismatch && (
            <Alert variant="destructive">
              <TriangleAlertIcon className="h-4 w-4" />
              <AlertTitle>Collection is paused</AlertTitle>
              <AlertDescription>
                The host presented a different key than the one you confirmed
                {t.hostKeyFingerprint && (
                  <>
                    {" "}
                    (<span className="font-mono break-all">{t.hostKeyFingerprint}</span>)
                  </>
                )}
                . That is expected after reinstalling the host or regenerating its keys; otherwise
                something may be intercepting the connection.
              </AlertDescription>
            </Alert>
          )}
          <p className="text-chatcn-fg-muted">
            The limpet reached the host, which presented this key. Check it on the host before
            confirming:
          </p>
          <CodeBlock
            text={`ssh-keygen -lf /etc/ssh/${HOST_KEY_FILE[t.pendingKeyType ?? ""] ?? "ssh_host_ed25519_key.pub"}`}
          />
          <div className="bg-chatcn-fill/50 rounded-md border p-3 font-mono text-xs break-all">
            {t.pendingFingerprint}
          </div>
          {confirmError && <p className="text-chatcn-red">{confirmError}</p>}
          <div>
            <Button onClick={() => handleConfirm(t.pendingKey!)} disabled={pending}>
              {pending && <Spinner />}
              {mismatch ? "Accept the new key" : "The fingerprint matches"}
            </Button>
          </div>
        </section>
      )}

      {!connected && !needsKey && <StatusLine target={t} />}
    </div>
  );
}

function StatusLine({ target: t }: { target: RemoteTarget }) {
  if (t.errorCode && ERROR_TITLE[t.errorCode]) {
    return (
      <Alert variant="destructive">
        <TriangleAlertIcon className="h-4 w-4" />
        <AlertTitle>{ERROR_TITLE[t.errorCode]}</AlertTitle>
        <AlertDescription>
          {t.error && <span className="font-mono text-xs break-all">{t.error}</span>}
          <span className="block">
            Tried {relativeTime(t.lastAttemptAt)}. The limpet retries on its own, sooner right after
            you change something here.
          </span>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="text-chatcn-fg-muted flex items-center gap-2">
      <Spinner className="size-4" />
      {t.hostKey
        ? "Host key confirmed. Waiting for the limpet to connect and send the first snapshot…"
        : "Waiting for the limpet to pick up the new host (it checks about once a minute)…"}
    </div>
  );
}
