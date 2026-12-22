# Architecture

## Components

```text
┌──────────────┐   HTTPS push only    ┌──────────────────┐
│    Agent     │ ───────────────────> │   Go ingest API   │
│  (Go binary, │   (no inbound ports)  │  (server/cmd/api) │
│  per host)   │                       └─────────┬─────────┘
└──────────────┘                                  │ writes
                                                   v
┌──────────────┐   direct reads +   ┌──────────────────┐
│   Next.js    │ ─── simple writes ─> │    Postgres       │
│  dashboard   │   (Server Actions)   │                    │
└──────────────┘                       └──────────────────┘
```

- **`agent/`** — single static Go binary, MIT/Apache-licensed, distributed
  as a systemd service on the host (the default; `install/agent.sh`, see
  "Agent on the host" below) or as a Docker image (see
  `agent/docker-compose.example.yml`). As a container it runs with
  `pid: host` + `network_mode: host` (to see the
  real host's processes/sockets, not the container's own) and read-only
  bind mounts for filesystem facts native namespaces don't expose (dpkg
  database, `/etc/os-release`, apt state, systemd units): the host's `/`
  at `/host`, bound non-recursively so no socket on the `/run` tmpfs
  (docker.sock, containerd, D-Bus, systemd) is reachable, plus
  `var/lib/dpkg`, `var/lib/apt` and `run/systemd/system` under
  `/host-extra` (`target.ExtraPaths`, overlaid onto `/host` by the
  agent's `hostFS`). `/run/reboot-required` isn't mounted, so a pending
  reboot is derived from the kernel packages. The agent checks at
  startup that no host socket is reachable under `/host` (a `WARN:` log,
  the `host_mount` collector status, `agent check-mounts`), and CI checks
  the compose example the same way (`.github/workflows/host-mount.yml`). It
  collects facts only — no command execution, no inbound ports. CVE
  matching happens server-side so the agent stays small and auditable.
  Planned ([tasks/phase-1-6-docker-exposure.md](tasks/phase-1-6-docker-exposure.md)): Docker containers, images and Swarm
  services over the Docker socket (opt-in mount in the container; automatic
  on a host install when the `docker` group exists), through Docker's Go SDK
  behind an interface that only exposes a fixed list of read calls, on
  hosts with their own agent only, not remote (SSH) ones
  ([decisions/docker-collection.md](decisions/docker-collection.md)).

- **`server/`** — Go, two binaries from one image:
  - `cmd/api`: agent enrollment (`POST /v1/enroll`) and snapshot ingest
    (`POST /v1/snapshots`). Intentionally not a general CRUD API — see
    "Who owns what" below. Holds an insert-only River client: ingest
    enqueues matcher/findings jobs, it never matches inline.
  - `cmd/worker`: background jobs on [River](https://riverqueue.com)
    (Postgres-backed queue, no Redis; DOMAIN_MODEL.md Q10): OSV
    Debian/Ubuntu advisory sync (hourly incremental, weekly full), CISA
    KEV + FIRST EPSS (daily), the vulnerability matcher and findings
    reconciliation (see "Vulnerability pipeline" below), alerting
    (see "Alerting" below), scheduled estate reports (see "Reports"
    below), and container image package lists from
    registry SBOM attestations (see "Container image SBOMs" below). Planned: host-side port-exposure
    classification ([tasks/phase-1-6-docker-exposure.md](tasks/phase-1-6-docker-exposure.md); no external scanning, see
    [decisions/port-exposure.md](decisions/port-exposure.md)). A
    separate process so multi-minute feed imports (Ubuntu's OSV zip is
    ~800 MB) never compete with ingest. One-shot commands run the same
    code in the foreground: `worker sync osv|kev|epss`, `worker match`
    (sweep + drain), `worker reconcile [host…]`, `worker rerank`,
    `worker image-sbom <image_id> <os> <arch> [variant]`,
    `worker image-scan <image_id> <os> <arch> [variant]`. River
    elects a leader for periodic scheduling, syncs are unique jobs and
    matcher writes take a Postgres advisory lock, so extra replicas are
    safe.

- **`apps/web/`** — Next.js (App Router) on Bun. Marketing page, Better Auth
  email or username and password auth (database sessions,
  bcrypt, own `users` table; server/migrations/0018_better_auth), and the
  dashboard. Deployed as a standalone Docker image (`output: "standalone"`
  in `next.config.ts`). Hosted and self-hosted use the same image.
  Also serves one internal route to the worker: report emails are
  rendered by `POST /api/internal/render/report` (React Email), reached
  at `LIMPET_WEB_INTERNAL_URL` with a shared secret, never through the
  public domain. It is the only runtime call from the worker to `web`
  (see "Web ↔ worker render dependency"). It also sends verification, recovery and invitation emails
  through install-wide SMTP and serves a
  read-only MCP server at `/api/mcp` for AI clients (Claude Code), with
  OAuth sign-in through Better Auth and API tokens, reusing the
  dashboard's queries within each credential's organization ([MCP.md](MCP.md)).

- **`server/migrations/`** — SQL migrations (golang-migrate `.up.sql`/`.down.sql`
  pairs). This is the actual contract between `server/` and `apps/web/`, since
  both read/write the same Postgres schema directly. They are embedded in
  the server image, whose `/migrate` binary applies them (reads
  `DATABASE_URL`, runs every pending up migration, exits 0 when there is
  nothing to do); compose runs it as a one-shot `migrate` service before
  `api` and `worker`, which refuse to start against a schema that is
  behind.

## Who owns what (avoiding split-brain writes)

Two codebases touch the same schema. Ownership is drawn by **who needs to
enforce business logic on a table**, not by "which language talks to the
DB" — see [decisions/direct-postgres-reads.md](decisions/direct-postgres-reads.md)
for the reasoning.

| Table | Written by |
|---|---|
| `snapshots`, `listening_sockets`, `host_services`, `host_listeners`, `host_users`, `host_fact_state` | Go (ingest) |
| `agents`, `agent_credentials` | Go (enrollment creates; ingest updates `last_seen_at` / version / platform) |
| `hosts`, `host_identities`, `agent_hosts` | Go (ingest resolves/creates the host on an agent's push, refreshes hostname + OS summary) |
| `software_versions`, `host_software`, `host_inventory_state` | Go (ingest diff) |
| `distro_releases` | migrations (seed); flip `supported` to import a release |
| `advisories`, `advisory_affected`, `advisory_changes`, `cves`, `feed_sync_state` | Go (worker: OSV/KEV/EPSS sync) |
| `software_vulnerabilities`, `software_versions` matcher columns (`match_*`, `kernel_release`, `matcher_version`, `evaluated_at`, `max_fixed_version`) | Go (worker: matcher) |
| `image_sbom_state` (owner NULL), `image_software` of those lists | Go (worker: `image_sbom`) |
| `river_*` | Go (River job queue; API inserts, worker runs) |
| `findings` (kind `vulnerable_package`) | Go (worker: findings reconciliation, re-rank) |
| `alert_instances`, `alert_events`, `alert_digest_items`, `alert_rules.last_digest_at` | Go (worker: `alert_rules_evaluate` writes instances and events; alerting jobs the rest) |
| `notifications`, `notification_deliveries`, `notification_delivery_attempts` | Go (worker: alerting and reports), except "Send test": Next.js inserts a `test` notification + delivery and its `alert_deliver` River job |
| `users` | Next.js (bootstrap sign-up, Settings → Members; Better Auth) |
| `oauth_clients`, `oauth_resources`, `oauth_client_resources`, `oauth_access_tokens`, `oauth_refresh_tokens`, `oauth_consents`, `oauth_client_assertions`, `jwks` | Next.js (Better Auth's MCP OAuth server and `jwt()` plugin; migration 0026 maps the models) |
| `api_tokens` | Next.js (Better Auth's API key plugin creates, verifies and expires tokens; Settings → Integrations → API tokens revokes them; migration 0027 maps the model) |
| `mcp_calls` | Next.js (`/api/mcp`, one row per tool call); Go deletes rows older than 90 days (worker: `alert_prune`) |
| `workspaces`, `workspace_members`, `workspace_invitations` | Next.js organization and membership actions. Migrations seed the first organization. |
| `enrollment_tokens` | Next.js (dashboard "Add host", admins only) |
| `alert_rules`, `alert_rule_channels`, `notification_channels` | Next.js (Settings → Alert rules; Settings → Channels; admins only). Migration 0024's `workspaces` trigger seeds each workspace's default rules |
| `report_schedules` (except `next_run_at` / `last_run_at`), `report_schedule_channels` | Next.js (Reports: schedules); Next.js inserts a schedule with `next_run_at` NULL and resets it to NULL when the timing changes or a disabled schedule is enabled, so the worker recomputes it |
| `reports`, `report_schedules.next_run_at` / `last_run_at` | Go (worker: `report_due`; `alert_prune` deletes reports after a year), including "Send now": like "Send test", Next.js only inserts the River job and the worker builds, stores and delivers the report |

Both sides **read** any table directly from Postgres. There is no caching
layer in front of these reads today — every dashboard render is a live
query. If caching is added later (e.g. Next.js `"use cache"` +
`cacheTag`), the tables Go writes to must be invalidated by Go calling an
on-demand revalidation endpoint in Next.js after it writes — the standard
pattern for an external writer invalidating Next.js's cache (same shape
as a CMS webhook), not a workaround. See [decisions/direct-postgres-reads.md](decisions/direct-postgres-reads.md) for the full
reasoning trail on this.

## Organization boundaries

The organization slug is the first path segment of the dashboard. Pages and server actions pass it to the
viewer gate, which reads the account and current membership. Queries scope all data to the organization,
including records that inherit their scope through a host or agent. Tenant isolation is enforced in
application code and tested in the two-organization suite. Agent credentials and MCP credentials carry
their own organization scope.

Hosted mode uses the same web, worker and API services as self-hosted. The worker encrypts channel secrets,
limits image scan priority by pending work per organization and prunes old unverified open sign-ups when hosted.
Snapshot writes check the organization's server limit under a database lock and record refusal details separately.
See [HOSTING.md](HOSTING.md).

## Data model

See `server/migrations/` for the authoritative schema. Summary:

- `workspaces` → `agents`, `hosts`, channels, rules, schedules (every
  tenant table has `workspace_id`). A workspace is an organization;
  `workspace_members.role` (owner | admin | member) says who can see it
  and gates writes. See [MEMBERS.md](MEMBERS.md).
- **Agent ≠ host** (migration 0008, DOMAIN_MODEL.md §4): an `agents` row is
  one deployed collector with its own credential (`agent_credentials`,
  1:1, only a secret hash is stored; `agents.revoked_at` refuses it). A
  `hosts` row is one monitored machine; everything below hangs off
  `host_id`. `agent_hosts` assigns hosts to agents with a mode (`local`
  only today; `ssh`/`winrm` reserved), at most one `local` per agent.
  `host_identities` maps stable machine identifiers (`machine_id`) to a
  host, unique per workspace. Enrollment creates only the agent; ingest creates
  or re-attaches the host on the first push (`store.resolveHost`).
  `hosts` also carries the current OS summary (`os_family`, `os_id`,
  `os_version`, `os_codename`, `kernel`) from the newest snapshot, and
  `duplicate_of` for a possible duplicate identity (Q12).
- `hosts` → `snapshots` (1:many, every historical snapshot kept — not
  upserted — so drift and findings history stay auditable).
  `snapshots.agent_id` records which agent collected it.
- `snapshots` → `listening_sockets` (facts for that push). `snapshots.collector_status` records each collector's outcome.
- Package inventory history: `software_versions` (fleet-wide interned
  versions, keyed by `ecosystem`) and `host_software` (per-host validity
  ranges, `removed_at IS NULL` = current). Ingest diffs each push against
  the open ranges per ecosystem, skipping the diff when the set hash in
  `host_inventory_state` is unchanged (DOMAIN_MODEL.md §2.2). The
  legacy per-push copy, `snapshot_packages`, was dropped in migration
  0004 (DOMAIN_MODEL.md Q6).
- Advisories (DOMAIN_MODEL.md §2.4, migration 0005): `advisories` (one
  row per OSV record: DSA/DLA/DEBIAN-CVE, USN/LSN/UBUNTU-CVE, keyed
  downstream by `vuln_key`), `advisory_affected` (per release codename +
  source package + channel: fixed version or NULL = unfixed, distro
  severity; `channel = 'ubuntu-pro'` marks ESM/Pro-only rows), only for
  `distro_releases.supported` releases. `advisory_changes` is the matcher's
  durable dirty set of (distro, release, source package). `cves` holds
  per-CVE KEV/EPSS/CVSS. `feed_sync_state` holds cursors/ETags/stats per
  feed. `software_vulnerabilities` (positive matches per interned version)
  is filled by the matcher.
- River's tables (`river_job`, `river_leader`, `river_queue`, ...) are
  vendored as migration 0006 from `river migrate-get`, so golang-migrate
  owns the whole schema.
- `hosts` → `findings` (kind: `vulnerable_package` | `public_port` |
  `reboot_required`; deduplicated via `dedup_key`, tracked open/resolved).
  `vulnerable_package` findings are one per (host, source package,
  vuln_key), `dedup_key = pkg:<source>:<vuln_key>`, reconciled from
  `software_vulnerabilities` (migration 0007).

## Vulnerability pipeline

Matching is per interned package version, not per host or per push
(DOMAIN_MODEL.md §2.6): `software_vulnerabilities` holds the positive
matches of each `software_versions` row, computed in Go
(`internal/matcher`, dpkg ordering from `internal/debversion`), and
per-host `findings` are reconciled from it.

```text
agent push ──> api: InsertSnapshot tx ──┬─ match_versions{ids}   (new / source-reset versions)
                                         └─ reconcile_host{host}  (ranges changed, or running kernel changed)
                 (River InsertTx: jobs commit iff the snapshot does)

OSV sync ── advisory_affected + advisory_changes (same tx) ──> advisory_rematch
worker start, every 5m ──> matcher_sweep, advisory_rematch     (safety net / initial run / version bump)

matcher queue (serialized by pg_advisory_xact_lock):
  match_versions     evaluate the given versions
  matcher_sweep      evaluate versions with matcher_version NULL or < matcher.Version
  advisory_rematch   drain advisory_changes: re-evaluate versions with that
                     (distro, release, match_source); delete the key iff its
                     changed_at is unchanged
      └─ versions whose match set changed ──> reconcile_host for each host having them

findings queue:
  reconcile_host     host lock; snooze while any installed version is unevaluated;
                     build desired findings (running-kernel policy), open / keep /
                     reopen / resolve
  findings_rerank    after KEV / EPSS / OSV syncs that changed cves rows:
                     recompute severity of open findings for those CVEs
```

- Every evaluation takes the matcher advisory lock *before* reading
  advisories, so evaluations of one version can't commit out of order.
- `reconcile_host` never runs against unevaluated versions (it snoozes),
  so an upgrade never resolves findings the pending match job would
  reopen.
- Kernel CVEs are raised only for the running kernel
  (`snapshots.kernel_release`); other installed kernels are exposed by the
  `host_kernel_packages` view (DOMAIN_MODEL.md Q7).

## Container image SBOMs

[tasks/phase-2a-image-vulns.md](tasks/phase-2a-image-vulns.md), [decisions/container-image-vulnerabilities.md](decisions/container-image-vulnerabilities.md). The
server's shared package list per image key (`owner_workspace_id` NULL)
comes from a trusted registry attestation or from
pulling the image and cataloguing it with Syft on the server
(`server-syft`). Only attestations from Docker Official Images can populate the shared list. Attestations
from other repositories stay in the organizations that reported that repository.

```text
ingest tx: host_images range opened with a repo digest, key has no server
  row (or a failed one not on a timer, and the digest is new) ──> image_sbom{key}   [images]
every 10 min (fetching enabled) ──> image_sbom_sweep: retry-due rows, keys with a
  repo digest but no server row, rows recorded while fetching was disabled
image_sbom: registry.FetchSBOM ─> sbom.Parse ─> purl.Map ─> WriteImageSBOM
  └─ newly interned versions ──> match_versions (same tx)
  └─ no attestation, scanning on: hand-over ──> image_scan{key}       [image_scan]
image_scan: registry.ResolveImage ─> DownloadBlob per layer (temp file)
  ─> extract into <LIMPET_IMAGE_SCAN_DIR>/scan-*/rootfs ─> child `worker syft-catalog`
  ─> sbom.FromEntries ─> purl.Map ─> WriteImageSBOM (source server-syft) ─> rm -r
```

- `image_sbom` is unique per image key while waiting or running, so the
  fleet enqueues each image once; an `ok` list is never refetched.
- **Outbound fetching** is the one place the server contacts hosts named
  by agents (registries from repo digests), so everything goes through
  `netguard`: public addresses only, checked at dial time, including the
  CDN a registry redirects blob GETs to (https and ports 443/8443 for
  redirect targets; the registry token is dropped on a cross-origin
  redirect). Only GETs by digest; every manifest and blob is verified
  against the digest asked for. Caps: 4 MiB per manifest, 64 MiB per SBOM
  (`LIMPET_IMAGE_MANIFEST_MAX_BYTES`, `LIMPET_IMAGE_SBOM_MAX_BYTES`); 30 s per
  request, 2 min per blob, 10 min per job. Concurrency is the `images`
  queue's worker count (`LIMPET_IMAGE_JOB_WORKERS`, default 2). A 429 backs
  that registry off for the whole process (Retry-After respected,
  default 10 min) and the image is recorded as `error` with a retry,
  never failed permanently.
- Registry auth is anonymous (Bearer token flow, pull scope on the one
  repository). `LIMPET_DOCKERHUB_USERNAME` / `LIMPET_DOCKERHUB_TOKEN` are
  optional platform-wide Docker Hub credentials, sent only to
  `auth.docker.io` for Docker Hub images, only to raise the rate limit
  (anonymous: 100 manifest GETs per hour per IP; an image costs 2 to 3).
- **`LIMPET_IMAGE_FETCH_ENABLED=false`** (default true) turns all outbound
  image fetching off for air-gapped installs, image pulls included: jobs
  record `unavailable` "image fetching disabled on this server" and the
  sweep isn't scheduled. Re-enabling it retries those rows.

### Server-side Syft (`image_scan`, `internal/imagescan`)

For public images whose registry has no SBOM attestation (`unavailable`
"registry has no SBOM attestation for this image", the work list).
`LIMPET_IMAGE_SCAN_ENABLED=false` (default true) keeps those rows as they
are.

- **Hand-over.** `image_sbom` finding no attestation records that reason
  without counting an attempt and queues `image_scan{key}` (own queue,
  unique per key). The sweep also queues `image_scan` for work-list rows
  that still have a repo digest (a lost enqueue; rows from before
  scanning was on). A failed scan's retry goes through `image_sbom`
  again, so an attestation published since still wins; an `ok` list
  (either source) is never rescanned and a failure never replaces it.
- **Network.** Syft never touches the network: our registry client
  resolves the platform manifest (same image-id check as attestations)
  and downloads each layer blob by digest through `netguard`, streamed
  to a temp file, digest and size verified, then extracted and deleted.
- **Extraction** (`extract.go`) applies layers in order into one rootfs
  through an `os.Root`: names are cleaned to the rootfs, a path through
  a symlink that leaves it fails (entry skipped), whiteouts and opaque
  directories are applied, device nodes and FIFOs skipped, owners and
  setuid dropped. The decompressed stream is counted against the
  uncompressed cap as it is read (a decompression bomb stops at the
  cap); gzip, zstd and plain tar layers, others (Windows foreign
  layers) are `unavailable`.
- **Catalog** in a child process (the worker binary re-executed with
  the hidden `syft-catalog` subcommand): Syft as a library
  (`github.com/anchore/syft`, Apache-2.0) over the rootfs as a
  directory source with the rootfs as its symlink base, with the
  catalogers Syft uses for images (installed packages, squashed view),
  file cataloging off. The child gets `GOMAXPROCS` and `GOMEMLIMIT`
  (80 % of the memory limit), no `LIMPET_*` or `DATABASE_URL`, and is
  SIGKILLed at the image's deadline; on Linux a watchdog kills it when
  its RSS passes the memory limit and it dies with the worker
  (Pdeathsig). Why a child: Syft has no CPU/memory knobs and a goroutine
  can't be stopped; a cgroup would be stricter but needs privileges the
  container doesn't have, and `RLIMIT_AS` breaks the Go runtime. It
  writes packages (purl + paths, sorted) and the os-release as JSON;
  `sbom.FromEntries` then applies the same purl parsing and path rules
  as SBOM documents, so lists map like attestation lists (Syft writes
  `distro=`, `upstream=` and epochs folded into deb versions).
- **Bounds** (worker env, defaults): `LIMPET_IMAGE_SCAN_WORKERS` (1: scans
  at once per worker), `LIMPET_IMAGE_SCAN_MAX_COMPRESSED_BYTES` (2 GiB of
  layer blobs, checked from the manifest before downloading and while
  streaming), `LIMPET_IMAGE_SCAN_MAX_UNCOMPRESSED_BYTES` (8 GiB extracted;
  disk use is at most that plus one compressed layer per running scan),
  `LIMPET_IMAGE_SCAN_TIMEOUT` (20 min wall clock per image: pull, extract,
  catalog), `LIMPET_IMAGE_SCAN_CPUS` (1), `LIMPET_IMAGE_SCAN_MEMORY_BYTES`
  (2 GiB), `LIMPET_IMAGE_SCAN_DIR` (`$TMPDIR/limpet-image-scan`; one worker
  process per directory).
- **Cleanup.** Each scan's `scan-*` directory is removed when the scan
  returns, whatever happened (the job's panics are recovered by River,
  so the deferred removal still runs); scans a killed worker left
  behind are swept on worker start.
- **Outcomes.** `ok` with source `server-syft`, tool `syft` and Syft's
  module version, `generated_at` = scan time. Over a size cap, an
  unsupported layer format, over the memory limit: `unavailable` with
  the scan's reason, no timer. Timeout or another failure (a crash,
  disk I/O): `error` on the usual backoff. Registry errors as for
  attestations.
- **Cost.** Syft adds ~64 MB to the worker binary (linux/arm64,
  stripped: 13.5 MB before, 77.6 MB after; the server image grows by the
  same; tasks/phase-2a-image-vulns.md).

## Alerting

Migrations 0009 and 0024 ([ALERTING.md](ALERTING.md) is the full design).
Rules decide *what* is alert-worthy, channels *where* it goes; channel types
are plugins behind one interface.

```text
ingest (snapshot tx) ─────────────┐
reconcile_host (findings changed) ├─> alert_rules_evaluate {host}   (InsertTx)
dashboard rule change ────────────┘   alert_rules_evaluate {} every 1m (all hosts)

alerts queue:
  alert_rules_evaluate  advisory-locked; per rule: property evaluator (one SQL
                  query over the rule's hosts) -> alerting.Diff against its
                  firing alert_instances -> fire / refresh / resolve (with a
                  reason); transitions that notify -> alert_events + alert_evaluate
  alert_evaluate  (per trigger + every 1m) each pending event through its
                  rule (still enabled, has a channel, sends that type):
                    immediate: one notification per rule per pass
                    digest:    alert_digest_items
                  notification -> one notification_deliveries row per rule
                  channel -> alert_deliver (InsertTx); events marked processed
  alert_digest    (1m) rules whose digest interval elapsed -> one notification
  alert_deliver   Notifier.Send through the channel type's registry entry;
                  each attempt logged; retryable errors back off (30s .. 6h,
                  8 attempts), notify.Permanent errors fail at once
  alert_prune     (1h) events 30d, delivery log and resolved alerts 90d,
                  reports 1y (see Reports), MCP call log (mcp_calls) 90d
```

- **Conditions** are a typed property + operator + value (+ options), stored
  as JSON; the catalogue is Go (`internal/alerting/catalog.go`), exported to
  the dashboard as `apps/web/src/lib/alert-properties.json` (golden test), and
  validated identically on both sides (shared vectors).
- **Stateful**: one firing `alert_instances` row per (rule, host, subject);
  a notification only on a transition, never per snapshot. Unknown data
  (a failed collector) never resolves an alert.
- **Never slows ingest**: ingest only inserts the host's
  `alert_rules_evaluate` job in its transaction; evaluation and delivery are
  separate jobs.
- **Notifier interface** (`server/internal/notify`): a channel type
  declares a `Spec` (type key, label, fields; which are secret, which the
  server generates), `Validate(config)` and `Send(ctx, config,
  notification)`. `notify/notifiers.Registry` lists the types. The
  `Notification` / `Event` model is channel-agnostic; its JSON is the
  webhook body ([WEBHOOKS.md](WEBHOOKS.md)).
- **Dashboard forms come from the same declaration**: `go test
  ./internal/notify/notifiers -update` writes
  `apps/web/src/lib/notifier-types.json` (a golden test fails when it is stale);
  the channel dialog renders any type from it, with a per-type override map
  in `apps/web/src/app/dashboard/[org]/settings/channels/channel-forms.tsx` for
  forms that need more.
- **Secrets**: fields declared secret live in `notification_channels.secrets`,
  which dashboard queries never select; generated ones (the webhook
  signing secret) are shown once on create/rotate. They are stored in
  plaintext in Postgres (the worker needs them to sign) — see [tasks/phase-1-alerting.md](tasks/phase-1-alerting.md).
- **Outbound requests** go through `server/internal/netguard` (SSRF guard:
  https, ports 443/8443, public addresses only, checked on the dialed IP,
  same-origin redirects; SMTP connections for the email channel have their
  own port policy, same address checks). `LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS=true`
  is a dev-only escape hatch.

### ntfy channel

`server/internal/notify/ntfy` publishes a push notification to a topic on
ntfy.sh or a self-hosted ntfy server. Config: server URL (blank =
`https://ntfy.sh`), topic (ntfy's own rule, `[-_A-Za-z0-9]{1,64}`), an
optional access token (secret field, sent as `Authorization: Bearer …`)
and a priority (Automatic, or a fixed 1–5 that overrides the mapping).

- **Publish**: one JSON `POST` of `{topic, title, message, priority, tags,
  click}` to the server root (a reverse-proxy path prefix is kept), not
  `POST /<topic>` with `X-Title`/`X-Tags` headers: titles and bodies carry
  package, host and agent names verbatim, which JSON encodes safely while
  header values would need RFC 2047 encoding and CR/LF sanitizing.

- **Message**: one event → a title such as `KEV CVE-2024-3094 opened on
  web-1`, `Critical CVE-… reopened on db-1`, `CVE-… resolved on web-1` or
  `Agent "edge" stopped reporting`, and a short plain-text body (package +
  installed version, fix version or "none available yet", severity / KEV /
  EPSS; for agents last seen + hosts), then `Rule: <name>`. Several events
  (a batch or a digest) → the notification's `Summary` as the title and a
  bulleted list of up to 10 events ("…and N more"). Digests are titled
  `Digest: …`. "Send test" sends a fixed test message. A scheduled
  report is titled with its summary line (`Monday patch list: 1 urgent
  action, 2 to patch this week, …`, or `…: all clear`) and its body lists
  the estate size and the headline numbers with their change since the
  previous report (`Open findings: 42 (+12, +40%)`). The body is kept
  under 3500 bytes (ntfy turns messages over 4 KB into attachments).

- **Priority** (Automatic), highest event wins:

  | Event | Priority |
  |---|---|
  | finding opened/reopened, KEV or critical | 5 urgent |
  | finding opened/reopened, high | 4 high |
  | finding opened/reopened, medium | 3 default |
  | finding opened/reopened, low/negligible/unknown | 2 low |
  | finding resolved, agent recovered | 2 low |
  | agent stale | 4 high |
  | "Send test" | 3 default |
  | report with something to patch now (KEV) | 4 high |
  | any other report | 3 default |

  Digests are capped at 4 (the user chose a roundup over being paged);
  a report is never urgent for the same reason. A channel's fixed
  priority overrides all of these.
  Tags: an emoji for the top event (`rotating_light` KEV/critical,
  `warning` high, `mag` other findings, `white_check_mark` resolved /
  recovered, `electric_plug` stale), plus `kev`, the severity and the
  host name. Reports: `clipboard`, plus `kev` when there is something to
  patch now.

- **click**: the event's dashboard link (only when `LIMPET_DASHBOARD_URL` is
  set); for several events, their shared link, else the organization's root
  (`<LIMPET_DASHBOARD_URL>/dashboard/<slug>`). For a report, its page
  (`/dashboard/<slug>/reports/<id>`).

- **Errors**: non-2xx fails the attempt with ntfy's error text (its JSON
  `error`, else the truncated body) in the delivery log. 408/425/429/5xx
  are retried with backoff; other 4xx (bad topic, 401/403 token) and 3xx
  fail at once.

- **Ports**: requests go through `netguard` like the webhook, so the
  server must be **public https on port 443 or 8443**. A self-hosted ntfy
  on its default `:80`/`:2586`, on plain http or on a LAN address is
  refused; put it behind a TLS reverse proxy on 443.
  `LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS=true` lifts this for local development
  only.

### Email (SMTP) channel

`server/internal/notify/email` sends email through the user's **own SMTP
server**: plain text for alerts, digests and tests, HTML with a
plain-text alternative for reports. SMTP settings are **per channel**; there is no
platform-wide SMTP config ([decisions/email-notifier-smtp.md](decisions/email-notifier-smtp.md)).

- **Fields**: To (required; one or more addresses separated by commas,
  at most 20, each a bare ASCII address), From address (required),
  SMTP server host (required), Port (blank = 587, or 465 when security is
  TLS), Security (select, below), Username (optional), Password (secret
  field; required with a username) and **Allow insecure authentication**
  (checkbox, default off).

- **Security modes**:

  | Mode | Behaviour |
  |---|---|
  | `starttls` (default) | connect in plain text, then STARTTLS; if the server doesn't offer it the delivery fails permanently (never falls back to plain text) |
  | `tls` | implicit TLS from the first byte (usually port 465) |
  | `none` | no TLS at all, for a relay on a trusted network |

  Certificates are always verified (system roots, server name = the host);
  there is no "skip verification" option.

- **Insecure authentication rule**: with the setting off, credentials
  (AUTH PLAIN or LOGIN) are only ever sent over a TLS-protected
  connection. `none` + username + setting off is rejected by `Validate`
  (so "Send test" shows the error) and, as defense in depth, the live
  connection is checked for TLS right before AUTH; either way the delivery
  fails permanently with an error saying to pick STARTTLS/TLS or turn the
  setting on. With the setting on, `none` mode logs in over plain text.
  In `starttls` and `tls` modes the connection is always TLS by the time
  AUTH runs, so the setting makes no difference there. (The package uses
  its own PLAIN/LOGIN implementations: stdlib `smtp.PlainAuth` would
  refuse non-TLS, non-localhost servers on its own terms.)

- **Network**: `netguard.Guard.DialSMTP` — the host must be a DNS name or
  IP literal and the port one of **25, 465, 587, 2525**; every resolved
  address must be public and is checked on the dialed IP, like HTTP. The
  https rules (443/8443) are separate and unchanged. The stdlib `net/smtp`
  client runs over the guarded connection with a 30 s deadline.
  `LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS=true` allows any port and private
  addresses for development only. A test SMTP server (Mailpit) and the
  exact channel settings for it are in `dev/smtp/README.md`.

- **Message**: headers `From: "limpet.sh" <from>`, `To`, `Subject`,
  `Date`, `Message-ID` (`<delivery id@from domain>`, stable across
  retries), `MIME-Version`, `Content-Type: text/plain; charset=utf-8`,
  `Content-Transfer-Encoding: quoted-printable`, `Auto-Submitted:
  auto-generated`, `X-Limpet-Kind`, `X-Limpet-Delivery`. Subjects are
  `[limpet.sh]`, a space and the same titles as ntfy (`KEV CVE-2024-3094 opened on
  web-1`, `Agent "edge" stopped reporting`, a digest's `Digest: …`
  summary), RFC 2047 encoded when non-ASCII. The body reuses ntfy's text
  (`internal/notify/render`): event detail lines, or a bulleted list of up
  to 50 events, then `Open in limpet.sh: <link>` (when `LIMPET_DASHBOARD_URL`
  is set) and `Rule: <name>`. "Send test" sends a fixed test message.

- **Report emails** are rendered by `web` ([decisions/report-email-html.md](decisions/report-email-html.md)):
  the worker POSTs `{"snapshot": <stored snapshot>, "report_url": <link
  or null>}` to `{LIMPET_WEB_INTERNAL_URL}/api/internal/render/report` with
  `Authorization: Bearer {LIMPET_INTERNAL_RENDER_SECRET}` and gets back
  `{subject, html, text}` (React Email). That request is plain HTTP to an
  operator-configured internal address (e.g. `http://web:3000`), so it
  does not go through `netguard`; 20 s timeout, 2 MB response cap,
  redirects not followed. The message is then `multipart/alternative`
  (boundary random per message, starting `=_`, which quoted-printable
  output can't contain): a `text/plain` part, then a `text/html` part,
  both UTF-8 quoted-printable; the other headers are as above. The
  subject is web's (`[limpet.sh]`, a space and the summary line, the same text as
  `reports.Title`), sanitized like event text, prefixed if web left the
  prefix off, and must not be empty. **A failed render is retried like a
  failed send, never permanent**, whatever web answered (unreachable,
  timeout, 5xx, and also 400/401/404, which mean a misconfiguration the
  operator can fix; an unusable response: invalid JSON, an empty subject,
  html or text, over 2 MB); nothing is sent to the SMTP server. The
  delivery log shows e.g. `email: render report email: web returned 503:
  …` (response text on one line, cut to 300 bytes). The channel config is
  validated first, so a broken channel still fails permanently without a
  render. **Without `LIMPET_WEB_INTERNAL_URL` and `LIMPET_INTERNAL_RENDER_SECRET`
  on the worker** (both needed; web needs the same secret), report emails
  fall back to plain text: the same text as the ntfy push (subject
  `[limpet.sh]`, a space and the summary line, body the headline numbers and the
  report link), single part as for alerts; the worker logs that once per
  process (and warns at startup if only one of the two is set).

- **Header injection**: addresses, host, username and password with CR/LF
  (or other control characters, for addresses and host) are rejected by
  validation; event text and web's report subject have control
  characters replaced; and the header writer refuses any value containing
  CR/LF.

- **Errors** (the reply text, on one line and cut to 300 bytes, goes into
  the delivery log):

  | Failure | Handling |
  |---|---|
  | 4xx reply (greylisting, 421 busy, 452 mailbox full, 454 temporary auth failure), connection refused/reset, timeout | retried with backoff |
  | 5xx reply (550 unknown recipient, 535 bad credentials, 554 …) | permanent |
  | STARTTLS required but not offered, no AUTH / no PLAIN or LOGIN offered, insecure-auth refusal | permanent |
  | TLS certificate verification failure, server not speaking TLS in `tls` mode | permanent |
  | destination refused by `netguard` | permanent |
  | report render failed (any web error or unusable response) | retried with backoff |

  A rejected recipient aborts the whole message (nobody gets a partial
  send). The SMTP reply code is not stored as the attempt's status code
  (that column is HTTP-only); it is in the error text.

### How to add a notifier (Slack, Discord, …)

1. `server/internal/notify/<type>`: implement `notify.Notifier` (make HTTP
   calls with a `netguard.Guard` client, other protocols through the
   guard's dialers; wrap unfixable errors in `notify.Permanent`).
2. Add it to `notify/notifiers.Registry`.
3. `go test ./internal/notify/notifiers -update` to refresh the dashboard's
   schema file.
4. Only if the generic form can't express it: register a form component in
   `channel-forms.tsx`.

Rules, evaluation, dedup, digests, retries, "Send test" and the delivery
log need no change; `jobs/alerting_integration_test.go` runs the pipeline
with a fake channel type registered next to the webhook to prove it.

## Reports

A weekly or monthly report of the whole estate (every non-archived host
and the images its containers use), organised as a patch list and sent to
existing notification channels
([tasks/phase-1-7-reports.md](tasks/phase-1-7-reports.md);
[decisions/scheduled-reports.md](decisions/scheduled-reports.md) and
[decisions/report-email-html.md](decisions/report-email-html.md)).
Reports describe **state** (everything open when they run), not events,
so they are separate from alert rules. Migration 0017.

```text
Next.js (Reports):
  report_schedules + report_schedule_channels (next_run_at NULL on insert
  and whenever the timing changes or the schedule is enabled)
  "Send now" -> River job report_send_now (plain SQL + pg_notify, like
                "Send test"; apps/web/src/lib/river.ts)

alerts queue (server/internal/jobs/reports.go):
  report_due       (1m) advisory-locked pass over enabled schedules:
                   next_run_at NULL -> computed from now, not run;
                   next_run_at <= now -> run once, next_run_at -> the first
                   occurrence after now (a run missed while the worker was
                   down runs once, not once per missed period)
  report_send_now  args {"schedule_id"}; runs the schedule even when
                   disabled, trigger manual, next_run_at untouched
  both -> runReport:
                   read tx (REPEATABLE READ): store.LatestReport +
                   store.LoadReportInputs -> reports.Build + reports.Compare
                   write tx (store.StoreReport): reports row, last_run_at
                   (+ next_run_at), a 'report' notification (report_id) +
                   one notification_deliveries row per enabled schedule
                   channel + alert_deliver (InsertTx)
  alert_deliver    loads the snapshot through notifications.report_id and
                   builds the links (LIMPET_DASHBOARD_URL + /dashboard/<slug>/reports/<id>,
                   the slug being the organization's now) at send time:
                     webhook  the snapshot JSON (WEBHOOKS.md)
                     ntfy     summary title, headline numbers, click -> link
                     email    POST {LIMPET_WEB_INTERNAL_URL}/api/internal/render/report
                              -> web: React Email -> {subject, html, text}
                              -> SMTP, multipart/alternative
  alert_prune      (1h) reports older than a year, except each schedule's latest
```

- **Ownership**: Next.js writes `report_schedules` (except `next_run_at` /
  `last_run_at`) and `report_schedule_channels`; the worker writes
  `reports`, `next_run_at`, `last_run_at` and the report's notification and
  deliveries. "Send now" is like "Send test": web only inserts the River
  job, and the run is a real report (stored, delivered, and the previous
  report for the next comparison). There is no preview. See "Who owns
  what".
- **Timing**: `reports.NextRun` keeps the local hour in the schedule's
  IANA timezone across DST: a time that doesn't exist (spring forward)
  runs when the clocks go forward, a time that happens twice (fall back)
  runs at the first occurrence. A timezone the worker doesn't know leaves
  the schedule as it is (logged once per worker process). Weekly
  schedules use weekday 0 = Sunday; monthly ones a day of month 1–28, so
  every month has it. The period a report covers (`period_start` ..
  `period_end`) starts at the previous report's `generated_at`, or one
  nominal period back for the first one; `Build`, `period_end` and
  `generated_at` use the same instant.
- **Run once**: the write transaction locks the schedule row and re-checks
  `next_run_at` (scheduled) or looks for a manual report generated since
  the job was created (Send now retried), so overlapping passes or a
  retried job don't send twice; a report stored meanwhile by another run
  (so the comparison would be against the wrong previous report) makes
  the job build it again. A schedule with no enabled channel still gets
  its report stored, for the dashboard.
- **Snapshot contract**: `server/internal/reports/snapshot.go` defines
  the JSON stored in `reports.snapshot` (`SchemaVersion` for its shape,
  `RankingVersion` for the tier definitions), mirrored by hand in
  `apps/web/src/lib/report-snapshot.ts`. Lists are complete (cutting them is
  a rendering concern), optional values are `null` rather than omitted,
  and there are no URLs (channels build links at send time, since the
  dashboard's base URL can change). The one shared fixture,
  `apps/web/src/lib/report-snapshot.example.json`, is round-tripped through
  the Go types by `go test ./internal/reports` and type-checked by
  `bunx tsc --noEmit`, so the two sides can't drift silently: change the
  Go type, the TS type and the fixture together. Readers must handle
  every `schema_version` still within retention.
- **Contents**: host-package actions (open `vulnerable_package` findings
  grouped by package and fixed version, with the hosts and CVEs), image
  actions (re-pull or rebuild), reboots required, no fix available yet,
  coverage gaps (stale agents, hosts without Docker collection, images
  not scored) and per-host counts. Tiers use the `severity` ranking: KEV
  → patch now; critical/high with a fix or high EPSS → patch this week;
  the rest → when convenient.
- **Week-on-week** (`reports.Compare`, against the schedule's latest
  stored report, scheduled or manual): every headline number gets an
  absolute change, and a percentage only when the previous value is at
  least 10. When the previous report has another `ranking_version`, the
  tier-based numbers aren't compared; only total open, opened, resolved
  and stale agents are. Hosts added or archived since the previous
  report are listed with their share of the numbers, so a bigger estate
  isn't reported as a worse one.
- **Summary line**: `"{schedule name}: {summary}"` (`reports.Title`,
  e.g. `Monday patch list: 1 urgent action, 2 to patch this week, 1 image
  to update, 1 host not reporting`, or `…: all clear`), stored as the
  notification's `summary`. It is the ntfy title and, prefixed with
  `[limpet.sh] `, the email subject (`apps/web/src/lib/report-summary.ts` must
  produce the same text).
- **Channels**: [WEBHOOKS.md](WEBHOOKS.md#report-notifications),
  "ntfy channel" and "Email (SMTP) channel" above. Only report emails
  are HTML; alert emails stay plain text rendered in Go.
- **Dashboard**: schedules and recent reports at `/dashboard/[org]/reports` (with
  "Send now"), past reports per schedule at
  `/dashboard/[org]/reports/schedules/<schedule id>`, and one
  report at `/dashboard/[org]/reports/<report id>`. Emails and ntfy link to
  `/dashboard/<slug>/reports/<report id>`; the worker builds the link when it sends,
  from the organization's slug at that moment (see
  [Addresses](MEMBERS.md#addresses)). Deliveries appear in the delivery log.
- **Retention**: `alert_prune` deletes reports generated more than a year
  ago, but always keeps each schedule's latest report, however old (the
  next run compares against it). A pruned report's
  `notifications.report_id` and its successor's `previous_report_id` are
  set NULL by their foreign keys (the delivery log is pruned at 90 days,
  so in practice no notification points at a pruned report). Deleting a
  schedule deletes its reports; a delivery still pending then fails
  permanently ("report was deleted").

### Web ↔ worker render dependency

Report emails are the one place the worker calls `web` at runtime. The
worker POSTs `{"snapshot": …, "report_url": … | null}` with
`Authorization: Bearer <secret>` to
`{LIMPET_WEB_INTERNAL_URL}/api/internal/render/report`
(`apps/web/src/app/api/internal/render/report/route.ts`), which renders the
template in `apps/web/src/emails/` and returns `{subject, html, text}`. The
request is a plain HTTP call to an operator-configured internal URL, not
through `netguard` (which only allows public https), with a 20 s timeout,
a 2 MB response cap and no redirects followed (so the secret can't be
forwarded).

| Variable | Set on | Value |
|---|---|---|
| `LIMPET_WEB_INTERNAL_URL` | worker and web | how the worker reaches web without the public domain: `http://web:3000` on the compose network (the default in `docker-compose.yml`), `http://host.docker.internal:3000` in the dev stack |
| `LIMPET_INTERNAL_RENDER_SECRET` | worker and web | the same random value on both (`openssl rand -base64 32`); required by `docker-compose.yml`, a fixed throwaway in the dev stack |
| `LIMPET_DASHBOARD_URL` | worker | the public dashboard URL, for report links (`PUBLIC_WEB_URL` in `docker-compose.yml`); unset = no links |

The route is not part of the public site: it answers 404 when the secret
is unset on web, and when the request's `Host` (and any
`X-Forwarded-Host`, which the public reverse proxy adds) isn't the host
of `LIMPET_WEB_INTERNAL_URL`. That URL must therefore not name the public
host (`BETTER_AUTH_URL`); if it does, the route accepts
nothing. A wrong secret gets 401 (compared in constant time), a
malformed body 400.

| Failure | Handling |
|---|---|
| web down, connection refused, timeout, 5xx render error | retryable, same backoff as a failed send (30 s .. 6 h, 8 attempts); the webhook and ntfy deliveries of the same report are unaffected |
| 404, 401 or 400 (secret unset on web or different on the two sides, `LIMPET_WEB_INTERNAL_URL` wrong or naming the public host) | a deployment mistake rather than a bad report, but still retryable like any render failure (never permanent), so fixing the config within the retry window delivers it; the delivery log shows web's status and reply |
| `LIMPET_WEB_INTERNAL_URL` or `LIMPET_INTERNAL_RENDER_SECRET` unset on the worker | render is off: report emails go out as plain text (the headline numbers and the report link), with a warning logged once per worker process; the worker also warns at startup when only one of the two is set |
| SMTP errors after rendering | as for any email (see "Email (SMTP) channel") |

Every retry renders the stored snapshot again, so the content is the
same each time.

## Protocol

See [PROTOCOL.md](PROTOCOL.md) for the full agent↔server wire format and
versioning policy.

## Deployment shapes

- **Local dev**: `docker-compose.dev.yml` — hardcoded dev credentials, no
  `.env` needed, zero-setup. The dev worker renders report emails
  through the natively run Next.js dev server at
  `http://host.docker.internal:3000`, with a fixed dev-only secret that
  `apps/web/.env.example` matches.
- **Production (the platform itself)**: `docker-compose.yml`, deployed
  once on your own box via Dokploy, reading a root `.env`
  (`.env.example` is the template). `worker` and `web` share
  `LIMPET_INTERNAL_RENDER_SECRET` (required) and reach each other at
  `LIMPET_WEB_INTERNAL_URL` (default `http://web:3000`, the compose service)
  for report emails; the worker's `LIMPET_DASHBOARD_URL` comes from
  `PUBLIC_WEB_URL`. It builds the images from source.
- **Production from published images**: `deploy/docker-compose.yml` +
  `deploy/.env.example`, the same services on
  `ghcr.io/pippinmole/limpet-server` / `limpet-web` at `LIMPET_VERSION`,
  with `web` and `api` published on host ports for a reverse proxy. No
  checkout: migrations run from the server image's `/migrate`.
- **Platform install script**: `install/platform.sh` sets up the published-images
  stack above in `/opt/limpet` (or `--dir`): it asks for the dashboard and
  API URLs, generates the secrets, writes `.env` and `docker-compose.yml`
  and starts it. Re-running upgrades and keeps `.env`.
- **Monitored hosts**, once per host, pointed at the platform's public API
  URL with a one-time enrollment token from the dashboard:
  - **Agent on the host** (default): `install/agent.sh` installs the
    release binary as a hardened systemd service running as the
    `limpet-agent` user, with `CAP_SYS_PTRACE` and `CAP_DAC_READ_SEARCH`,
    plus the `docker` group when it exists (`--no-docker` opts out).
    Re-running upgrades; `--uninstall` removes it. What it can access:
    the README's agent security model.
  - **Agent container**: `agent/docker-compose.example.yml` or the
    dashboard's `docker run` command, for hosts deployed through a panel
    (Dokploy, Coolify) or without systemd.
