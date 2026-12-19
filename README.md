<div align="center">

<img alt="" src="apps/web/public/brand/limpet-animated.gif" width="192">

# limpet.sh

**Lightweight, self-hosted security monitoring for the servers you actually run.**

Know which packages to patch, which ports are really exposed, and which
container images are carrying known CVEs — ranked by what attackers are
exploiting, not by raw CVSS.

[![CI](https://github.com/pippinmole/limpet.sh/actions/workflows/ci.yml/badge.svg)](https://github.com/pippinmole/limpet.sh/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pippinmole/limpet.sh?sort=semver)](https://github.com/pippinmole/limpet.sh/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Getting started](#getting-started) ·
[How it works](#how-it-works) ·
[Limpet security](#limpet-security-model) ·
[Docs](#documentation) ·
[Roadmap](#roadmap)

</div>

<br>

<p align="center">
  <img alt="limpet.sh host vulnerabilities page, light and dark themes: host package and container image findings ranked by CISA KEV and EPSS" src="docs/assets/screenshot.png" width="100%">
</p>

---

## Why limpet.sh

Wazuh and Qualys are built for security teams. If you're a small developer
running a handful of VPSes on Hetzner, OVH or DigitalOcean, perhaps through
Dokploy or Coolify, you mostly need answers to a few questions:

- **What do I need to patch, and how urgently?** Installed packages are
  matched against OSV advisories using real dpkg version comparison, then
  ranked by [CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog)
  (actively exploited) and [FIRST EPSS](https://www.first.org/epss/)
  (predicted exploitation), with CVSS only as a tiebreaker.
- **What is actually exposed?** Listening sockets and the ports Docker
  publishes. ufw rules don't apply to those, so a database on port 5432 can
  be open even with a firewall on. limpet.sh doesn't read your ufw rules.
- **Did the patch actually take?** Pending reboots, and services still
  running old library versions after an upgrade.
- **What's in my containers?** Containers, images, networks and Swarm
  services per host, plus known vulnerabilities in the packages inside
  those images.
- **What's still open?** Alerts tell you when something changes. Weekly or
  monthly estate reports give you a patch list for every host, showing what
  changed since the last one, sent by email, webhook or
  [ntfy](https://ntfy.sh).

limpet.sh does **not** patch anything for you, run remote commands,
produce compliance reports (SOC 2/CIS) or act as a SIEM. It reads, ranks
and tells you.

## Getting started

You run two things: the **platform** (dashboard, API, worker and Postgres),
once, and a **limpet** (a small agent) on every host you want to monitor. The limpet
runs as a systemd service on the host, or as a container if you prefer.
The images are published to GitHub Container Registry, signed, and ship
with an SBOM and build provenance, and the limpet binaries on each GitHub
release are signed too ([verification instructions](docs/RELEASE-REFERENCE.md#verifying-an-agent-binary)).

| Image | What it is |
|---|---|
| `ghcr.io/pippinmole/limpet-web` | Next.js dashboard and auth |
| `ghcr.io/pippinmole/limpet-server` | Go API, background worker and database migrations |
| `ghcr.io/pippinmole/limpet-agent` | The limpet as a container: a read-only host fact collector, a single static binary |

### 1. Run the platform

Run this on the box that will host the dashboard. It needs Docker with the Compose plugin (Ubuntu's own package:
`docker-compose-v2`), `curl`, `openssl`, and sudo or root. The worker syncs vulnerability feeds (OSV, CISA KEV, EPSS)
and scans container images: while it scans one, it can use up to 2 GB of RAM and 8 GB of disk.

```sh
curl -fsSL https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install/platform.sh | sudo sh
```

The script asks for the dashboard URL and the API URL limpets report to, generates the secrets, writes `.env` and
`docker-compose.yml` into `/opt/limpet` and starts the stack. To skip the questions:

```sh
curl -fsSL https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install/platform.sh \
  | sudo LIMPET_URL=https://limpet.example.com LIMPET_API_URL=https://api.limpet.example.com sh
```

Re-run the same command to upgrade: it keeps your `.env` and moves to the release the script was written for. Also
`LIMPET_DIR` (install elsewhere, for a non-root user who can run Docker) and `LIMPET_VERSION`. Every setting is a flag
too (`--url`, `--api-url`, `--dir`, `--version`; `--help` lists them).

Then put a TLS-terminating reverse proxy in front of ports 3000 and 8080. Ports published by Docker bypass ufw, so if
the proxy runs on the same box (not in a container), keep them off the network: add `LIMPET_WEB_PORT=127.0.0.1:3000` and
`LIMPET_API_PORT=127.0.0.1:8080` to `/opt/limpet/.env` and run the command again.

<details>
<summary>Prefer not to pipe a script into a shell?</summary>

On the box that will host the dashboard, grab
[`deploy/docker-compose.yml`](deploy/docker-compose.yml) and
[`deploy/.env.example`](deploy/.env.example):

```sh
mkdir limpet && cd limpet
curl -fsSLO https://raw.githubusercontent.com/pippinmole/limpet.sh/main/deploy/docker-compose.yml
curl -fsSL  https://raw.githubusercontent.com/pippinmole/limpet.sh/main/deploy/.env.example -o .env
```

Fill in `.env`. Each required value says how to generate it:

| Variable | Value |
|---|---|
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` |
| `LIMPET_INTERNAL_RENDER_SECRET` | `openssl rand -base64 32` |
| `PUBLIC_WEB_URL` | Public HTTPS URL of the dashboard, e.g. `https://limpet.example.com` |
| `PUBLIC_API_URL` | Public HTTPS URL limpets report to, e.g. `https://api.limpet.example.com` |

Then start it:

```sh
docker compose up -d
```

This starts Postgres, runs a one-shot `migrate` service, then `api`
(port 8080), `worker` and `web` (port 3000). Put a TLS-terminating reverse
proxy (Caddy, Traefik, or your Dokploy/Coolify domains) in front of those
two ports at `PUBLIC_WEB_URL` and `PUBLIC_API_URL`. To upgrade, set
`LIMPET_VERSION` in `.env` and run `docker compose up -d` again.

</details>

### 2. Create your account

Open `PUBLIC_WEB_URL` and sign up. Your account gets a workspace, and you
can invite teammates later from **Members**.

### 3. Add a host

In **Limpets → Install a limpet**, click **Generate enrollment token**.
On a CLI-capable release, copy the dashboard command. It includes your API URL
and release in place of the examples below.

```sh
curl -fsSL https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install/agent.sh \
  | sudo sh -s -- --install-only --server https://api.limpet.example.com --version X.Y.Z \
  && sudo limpet up
```

Wait for the hidden enrollment prompt, then paste the one-time token and press Enter.
The token expires after one hour. To retry enrollment, run `sudo limpet up`.

This needs Linux with systemd on amd64 or arm64. Debian and Ubuntu are what
the collectors understand; the script warns on anything else. It downloads
the limpet binary from the GitHub release, checks it against the release's
`SHA256SUMS` (and the cosign signature too, if cosign v3 or later is
installed), then installs it as a hardened systemd service that runs as its
own `limpet-agent` user. [What that user can access](#on-the-host) is
spelled out below: read it before you run the command.

If the `docker` group exists, the limpet joins it to inventory containers
and images. That is root-equivalent access to the host
([details](#docker-collection)). Add `--no-docker` after `--install-only` to skip it.
Upgrades keep that choice.

To upgrade an enrolled host, run the installer without `--install-only`.
It keeps the host's credentials and uses the script's pinned release by default.

```sh
curl -fsSL https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install/agent.sh | sudo sh
```

To remove the limpet:

```sh
curl -fsSL https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install/agent.sh | sudo sh -s -- --uninstall
```

That keeps the limpet's credentials in `/var/lib/limpet`, so a reinstall
doesn't need a new token.

The dialog shows the host connecting live. After its first report, the
limpet reports every 15 minutes (`LIMPET_INTERVAL`).

<details>
<summary><strong>Run the limpet as a container</strong></summary>

<br>

Use this on hosts you deploy through Dokploy or Coolify, or where there's
no systemd. Follow the [Docker instructions](https://docs.limpet.sh/docs/core/install-agent#run-in-docker)
with the API URL and image shown in the dashboard. This release uses
`ghcr.io/pippinmole/limpet-agent:0.3.1`.

To also inventory the host's Docker containers and images, add
`-v /var/run/docker.sock:/var/run/docker.sock` (read
[what that grants](#docker-collection) first).

For Compose, Dokploy or Coolify, use
[`agent/docker-compose.example.yml`](agent/docker-compose.example.yml).
Paste it into a Dokploy/Coolify compose app (or run it with
`docker compose up -d`), then set `LIMPET_SERVER_URL` and `LIMPET_ENROLLMENT_TOKEN`.
The limpet needs no inbound ports.

**Docker CLI older than 25?** The docker 24 CLI rejects
`bind-recursive=disabled` ("unexpected key") and spells it
`bind-nonrecursive=true` instead. Docker CLI 25 and later reject that
spelling in turn. The engine has honoured non-recursive binds since 19.03.
Compose needs a version that supports `bind: recursive: disabled`
(tested with Compose v5.5.1).

</details>

<details>
<summary><strong>Hosts without their own limpet</strong></summary>

<br>

An existing limpet can also read other hosts over SSH: choose **Add host →
Reach it from an existing limpet**. Those hosts are read over SFTP, so they
report packages and vulnerabilities, but no Docker inventory, listening
ports, port exposure, restart-needed processes or public IP.

</details>

## How it works

```text
 your hosts                                  your platform box
┌───────────────────────┐   HTTPS, outbound   ┌───────────────────────────────┐
│ limpet-agent          │ ──────────────────▶ │ api     enroll + ingest       │
│  packages (dpkg)      │    facts only       │ worker  OSV / KEV / EPSS sync │
│  listening sockets    │                     │         matching, alerts,     │
│  Docker ports         │                     │         image scans, reports  │
│  reboot / restarts    │                     │ web     dashboard (Next.js)   │
│  containers, images   │                     │ postgres                      │
└───────────────────────┘                     └───────────────────────────────┘
```

- **agent/** (Go): a single static binary that collects read-only facts and
  pushes them outbound. It opens no ports and has no remote command
  execution. It runs as a systemd service on the host, or as a container.
- **server/** (Go): limpet enrollment and ingest (`api`); feed sync,
  vulnerability matching, exposure analysis, image scanning, alerting and
  reports (`worker`); and the SQL migrations (`migrate`).
- **apps/web/** (Next.js, Bun, Better Auth): the dashboard. It reads Postgres
  directly ([why](docs/decisions/direct-postgres-reads.md)).
- **apps/docs/** (Next.js, Fumadocs): the documentation site, written in MDX
  ([how to add a page](apps/docs/README.md)).

Currently supported: Debian and Ubuntu hosts (x86-64 and arm64), with Docker
for container inventory (Podman with the container limpet). RHEL and Alpine collectors are on the
roadmap. Windows and macOS are not planned for now.

## Limpet security model

The limpet is the part of limpet.sh that runs on machines you care about, so
it's deliberately boring. How much it can reach depends on how you run it.

### On the host

The default install is a systemd service that runs as its own user,
`limpet-agent`, not as root. It still has a lot of power:

- **Two capabilities on every host.** `CAP_DAC_READ_SEARCH` ignores read
  permissions on files and directories. `CAP_SYS_PTRACE` allows inspecting
  other users' processes. The limpet needs them to tell which process owns a
  listening port and which processes still run old libraries.
- **The `docker` group, where it exists.** This is root-equivalent: anything
  that can talk to the Docker socket can start a privileged container and
  take over the host. Set `LIMPET_NO_DOCKER=1` to skip it.

So treat a compromised limpet as follows. **With Docker collection on, it is
root on the host.** Without Docker access, it can still read any file,
including `/etc/shadow` and private keys, **and other processes' memory**,
where passwords and tokens live. What it finds there may be enough to take
over the host. Either way it holds the SSH key your remote hosts trust, and
can use it to read them.

The systemd unit narrows this but doesn't prevent it: it can't write to other processes' memory or `ptrace()` them, but
it can still read them, and reads `/root` through `/proc/1/root` despite `ProtectHome`. What limits the limpet day to day
is its own code: it only reads, only makes a fixed list of Docker calls, listens on no port, and never runs anything the
server sends.

The other protections are the same as for the container:

- **Outbound only.** No inbound ports, and it never executes commands sent
  by the server.
- **Pinned, verified releases.** Binaries and images are built only in CI
  from a `vX.Y.Z` tag on `main`, then signed. The script checks the binary's
  checksum always, and the cosign signature when cosign v3 or later is
  installed. The checksum catches a damaged download, not a tampered
  release; only the signature does. Neither covers the install script
  itself: download and read it first if you want to be sure what runs as
  root. Nothing updates by itself. The dashboard's command pins the
  dashboard's release.
- **A short-lived token.** Paste it at the hidden prompt. The token works
  once and expires after an hour. Passing a token directly on a command
  line can expose it in shell history, process listings and sudo logs.

### In a container

This holds as long as the Docker socket isn't mounted:

- **Outbound only, read only.** It runs with no inbound ports, a read-only
  root filesystem, `cap_drop: ALL` and `no-new-privileges`, and it never
  executes commands sent by the server.
- **No host sockets.** The host's `/` is bound at `/host`
  *non-recursively*. A plain `-v /:/host:ro` would also carry the `/run`
  tmpfs with `docker.sock`, containerd, D-Bus and systemd's socket, and
  `:ro` doesn't stop `connect()`, so that mount alone would be root on the
  host. The few directories it needs from other mounts are bound one by
  one under `/host-extra`. Please don't "simplify" the mounts.
- **It checks itself.** If any host socket is reachable under `/host`, the
  limpet logs a `WARN:` at startup and reports the `host_mount` collector as
  an error on the host page. To check by hand (exit code 1 if a socket is
  reachable):

  ```sh
  docker compose run --rm limpet-agent check-mounts
  ```

  CI runs the same check against the compose example.
- **Pinned, signed releases.** Images are built only in CI from a `vX.Y.Z`
  tag on `main`, then signed and attested. Install commands pin an exact
  version, never `:latest`, so a bad release can't reach your hosts on its
  own.

### Docker collection

On the host, this is automatic when the `docker` group exists (opt out with
`LIMPET_NO_DOCKER=1`). In a container it is opt-in. With Docker access, the limpet inventories containers, images,
networks and Swarm services, and the server scans those images for
vulnerable packages. **Access to the Docker socket is root-equivalent on
the host.** A socket has no read-only mode, and `:ro` doesn't limit it.

The limpet only makes read calls: ping, version, info, container
list/inspect, image list/inspect, network list, and on Swarm managers
service/task/node list. It never calls logs, exec, file export, secrets or
configs, never changes state, and never sends environment variables. See
[docs/decisions/docker-collection.md](docs/decisions/docker-collection.md).

The host install doesn't detect rootless Docker or Podman: use the container
limpet for those. In a container, mount the socket your engine uses at
`/var/run/docker.sock` (or set `LIMPET_DOCKER_SOCKET`):

| Engine | Host socket |
|---|---|
| Docker | `/var/run/docker.sock` |
| Rootless Docker | `$XDG_RUNTIME_DIR/docker.sock`, e.g. `/run/user/1000/docker.sock` |
| Podman (rootful) | `/run/podman/podman.sock` after `systemctl enable --now podman.socket` |
| Podman (rootless) | `$XDG_RUNTIME_DIR/podman/podman.sock` after `systemctl --user enable --now podman.socket` |

If the socket belongs to another user (for example, a rootless socket
while the limpet runs under a rootful engine), add its group id
(`stat -c %g <socket>`) with `--group-add` or Compose's `group_add`.

## Manage the host agent

On a CLI-capable release, the systemd installer adds `limpet` alongside `limpet-agent`. If another program
already uses that name, use `limpet-agent` directly. On releases with interactive API setup, you can install
without a server or token. Run `sudo limpet up` to enter the API URL and a one-time enrollment token
from the dashboard. If the installer already supplied the URL, only the hidden token prompt appears.
Use `limpet config show` to check the active API URL. Logout keeps it. To change servers, log out
first, then run `sudo limpet config set server https://api.example.com` or pass `--server` to `up`.

```sh
limpet --version
limpet status --json
limpet config show
sudo limpet sync
sudo limpet config set interval 30m
sudo limpet down
sudo limpet up
```

Run `limpet` to list commands. For automated enrollment, pass `--server URL --token-file /run/secrets/limpet-token`
to `up` or use `--token-file -` to read the token from stdin. JSON mode requires an explicit token source
for first enrollment. If the first upload fails after enrollment, the
credentials are already saved. Inspect `limpet status` and retry with `sudo limpet sync`. Sync collects this host
immediately and respects API backoff. The agent rotates its secret automatically.

Run `sudo limpet logout` to revoke this registration and clear its local credentials. Generate a new token
in the dashboard and run `sudo limpet up` to log back in. To do both in one command, use
`sudo limpet up --force-reauth`. If the server rejects the new token, the agent stays logged out.

`down` pauses local and remote reporting across reboots and upgrades. The daemon remains available for
inspection. Run `up` without a token to resume. Read-only status and active configuration are available to
all local users. Run `limpet --plain status` for plain text. The container keeps its existing entrypoint and
environment-based configuration.

## Configuration

- **Platform:** every setting is documented inline in
  [`deploy/.env.example`](deploy/.env.example) and
  [`deploy/docker-compose.yml`](deploy/docker-compose.yml).
- **Limpet:** `LIMPET_SERVER_URL`, `LIMPET_ENROLLMENT_TOKEN` (first run only),
  `LIMPET_INTERVAL` (default `15m`), `LIMPET_DOCKER_SOCKET` and `LIMPET_SSH_KEY_FILE`.
  On the host, edit `/etc/limpet-agent/agent.env`, then run
  `systemctl restart limpet-agent`. A key set through `LIMPET_SSH_KEY_FILE`
  can't live under `/home`, which the service can't see. The limpet's
  credentials and SSH key are in `/var/lib/limpet`; in a container, the
  `limpet-agent-data` volume holds them. Keep them across upgrades, or the
  limpet will need to enroll again.
- **Mirroring images:** set `LIMPET_AGENT_IMAGE` on the `web` container, and
  the dashboard shows your registry image under **Host permissions and options**.
- **Alerts and reports:** channels (email over SMTP, webhooks, ntfy) are set
  up in the dashboard. See [docs/ALERTING.md](docs/ALERTING.md) and
  [docs/WEBHOOKS.md](docs/WEBHOOKS.md).

## Development

```sh
git clone https://github.com/pippinmole/limpet.sh
cd limpet.sh
docker compose -f docker-compose.dev.yml up --build
```

This starts Postgres, runs the migrations, then the Go API on `:8080` and
the Next.js app on `:3000`. You don't need to set anything up: the dev
credentials are hardcoded in that file on purpose. To run `bun dev` outside
Docker, copy `apps/web/.env.example` to `apps/web/.env.local`.

To build the production stack from source instead of pulling images, use the
root [`docker-compose.yml`](docker-compose.yml) with `.env.example`.

```text
agent/     Go host agent (collectors, enrollment, check-mounts)
install/   Install scripts for the platform and the host agent
server/    Go api, worker and migrate; server/migrations/ is the schema contract
apps/web/  Next.js dashboard (App Router, Bun, Better Auth, shadcn/ui)
apps/docs/ Documentation site (Next.js, Fumadocs, MDX pages)
packages/  shared JS packages (Bun workspaces + Turborepo; see turbo.json)
deploy/    Compose + env for running the published images
docs/      Architecture, protocol, decision log, task tracker
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md): components, data flow and
  deployment shapes.
- [Protocol](docs/PROTOCOL.md): the limpet↔server wire format, auth and
  versioning.
- [Domain model](docs/DOMAIN_MODEL.md): limpets, hosts, snapshots and
  findings.
- [Decisions](docs/decisions/README.md): why things are built the way they
  are.
- [Releasing](docs/RELEASING.md) covers Claude Code, Bash and manual releases.
- [Release reference](docs/RELEASE-REFERENCE.md) covers signing, verification, version pins and rollback.

## Roadmap

limpet.sh is **early and pre-1.0**. It works end to end and runs on real
servers, but expect rough edges and schema changes between minor versions.
[docs/tasks/](docs/tasks/README.md) is the detailed, always-current
tracker.

- [x] Limpet collectors, enrollment, ingest
- [x] OSV Debian/Ubuntu matching with dpkg version semantics, KEV + EPSS
      ranking
- [x] Findings dashboard, CSV export
- [x] Alerts over email, webhook and ntfy, with dedup and digests
- [x] Scheduled weekly/monthly estate reports
- [x] Workspaces, members and roles
- [ ] Docker inventory and host-side port exposure (in progress)
- [ ] Container image vulnerabilities (in progress)
- [ ] RHEL and Alpine collectors
- [ ] Slack and Discord notifiers
- [ ] External port-exposure scanning

## Contributing

Issues and pull requests are welcome. Before you start on something
non-trivial, check [docs/tasks/](docs/tasks/README.md) to see whether it's
planned, and read [docs/decisions/](docs/decisions/README.md) before
reopening a settled design choice. It's often faster to open an issue
first.

## Security

If you've found a vulnerability in limpet.sh, especially in the limpet,
please **don't open a public issue**. Report it privately through
[GitHub security advisories](https://github.com/pippinmole/limpet.sh/security/advisories/new).

## License

[MIT](LICENSE) © Jonathan Ruffles

The chatcn-derived files in [`packages/ui`](packages/ui) are excluded from the MIT grant: they are
under the [chatcn License](https://chatcn.dev/docs/license). See
[`packages/ui/LICENSE.md`](packages/ui/LICENSE.md).
