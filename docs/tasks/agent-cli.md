# Agent CLI implementation plan

[Issue #135](https://github.com/pippinmole/limpet.sh/issues/135) covers local management on Linux systemd hosts.
[Issue #66](https://github.com/pippinmole/limpet.sh/issues/66) adds browser approval later. The first release uses
the existing [enrollment and rotation API](../PROTOCOL.md). No server migration or dashboard change is needed.

## What an operator should be able to do

After upgrading an enrolled host, run `limpet --version` and `limpet status` immediately. Keep the same
agent ID, SSH key, configuration and reporting interval. On a fresh host, the proposed two-step workflow is

```sh
sudo sh install/agent.sh --install-only --server https://api.example.com
sudo limpet up --token-file /run/secrets/limpet-token
limpet status --json
limpet config show
sudo limpet config set interval 30m
sudo limpet sync
sudo limpet rotate
sudo limpet down
sudo limpet up
```

Keep the existing one-command install for automation. Enrollment spends a one-time token. Rotation replaces the
secret for the same agent. Stopping reporting retains both the local identity and the dashboard registration.

## Required terminal experience

Use the [homepage terminal script](../../apps/web/src/components/home/hero.tsx) as the visual reference.
Ship a shared Go renderer with the first commands. Evaluate [Lip Gloss](https://github.com/charmbracelet/lipgloss)
for layout and color and [Bubbles](https://github.com/charmbracelet/bubbles) for spinners. Check binary size and
static Linux builds before selecting dependencies. Keep rendering out of daemon logs.

- Use aligned labels, dim arrows and secondary details, green checks, amber warnings, red failures and bold
  summaries. Use cyan for real links when available. Always include a text label. Escape control characters in
  external values, wrap on narrow terminals and provide ASCII fallbacks.
- Show a live spinner and current step during slow operations. Replace it with a stable result on success,
  failure or timeout. Restore the cursor on interruption. Drive stages from actual daemon events, with no
  simulated delays or invented percentages. Show the failing step and an actionable next command.
- Respect `NO_COLOR`. For pipes, `TERM=dumb` and `--plain`, suppress styling and animation. Keep progress on
  stderr. In `--json` mode emit one parseable result on stdout and suppress all decoration and progress.
- Require a terminal preview in each output PR, including a loading frame and a failure for long operations.
  Test narrow and normal widths, redirected output, JSON parsing, redaction and interruption.

Example of `sudo limpet sync` in progress and after the API accepts the snapshot

```text
⠹ Collecting facts on web-01…
```

```text
✔ 612 packages (dpkg)
✔ 9 listening sockets
✔ 14 containers, 11 images
! Reboot required
✔ Report sent (38 KB)

web-01 is reporting. Next report in 15m.
```

## Review and merge strategy

Use **four short gh stacks**, starting each from updated `main` after the previous stack merges. This keeps
at most three PRs open and lets us ship inspection and rotation before changing enrollment. Use branches like
`feat/agent-cli/01-dispatch`. Target the preceding branch within a stack and review bottom up.

Aim for one behavior and roughly 100–200 changed production lines per PR. Include focused tests and command docs
in the same diff. Split larger changes at the boundaries below. Each PR should build, pass CI and work independently
of later PRs. Include a sample invocation, expected output and a failure case in the description. Reference #135
throughout and close it only after the final acceptance run. Keep this plan as a separate docs change.

### Stack A — commands and configuration

- [ ] **01 Dispatch.** Extract the existing loop into `runDaemon` in [main.go](../../agent/cmd/agent/main.go).
  Handle `--version`, `--help` and `daemon`. Preserve no arguments and `check-mounts` for old units and the
  scratch container. Test with no environment and prove unknown commands exit nonzero before any network call.
- [ ] **02 Install the CLI name.** Have [agent.sh](../../install/agent.sh) link `/usr/local/bin/limpet` to
  `limpet-agent`. Keep the release asset, unit name and existing ExecStart. Never overwrite an unrelated file.
  Check CLI support before linking a pinned older binary. Test upgrade, rollback and unlinking only our link.
- [ ] **03 Terminal presentation.** Introduce the shared renderer, apply it to help and errors and test the
  sample sync sequence with a fake clock. Review the visual output before adding more commands.

### Stack B — read-only inspection

- [ ] **04 Serve status.** Track the last local attempt, accepted upload and sanitized failure category.
  Serve bounded local requests over a Unix socket in a systemd runtime directory. Test peer authorization,
  concurrent reads, restart and a failed push after success. Split transport from state tracking if needed.
- [ ] **05 Read status.** Add unprivileged `status [--json]` with daemon version, active interval and upload
  state. Distinguish paused, unenrolled, awaiting first push, reporting, upload failed and daemon unavailable.
  Test stale sockets and older daemons. An active process alone cannot establish upload success.
- [ ] **06 Inspect settings.** Add unprivileged `config show [--json]` using an allowlisted projection of
  active daemon settings. Show interval and Docker collection state. Exclude tokens, IDs, private paths,
  SSH details and raw URLs. Test redaction in both formats and keep the environment file private.

### Stack C — daemon operations

- [ ] **07 Rotate.** Queue `rotate` on the daemon loop and wake it from sleep. Reuse
  [rotateCredentials](../../agent/cmd/agent/credentials.go) for manual and dashboard rotations.
  Serialize with pushes and coalesce simultaneous requests. Test rejected credentials, persistence failure,
  grace-period retry and restart with the new secret.
- [ ] **08 Pause and resume.** Persist a paused flag atomically in the state directory. Default existing
  installations to active. On `down`, quiesce in-flight work before acknowledging. Stop local collection,
  remote SSH work, configuration polls, uploads and rotation. Keep the daemon and inspection socket running.
  On `up`, resume with the same identity. Test repeated commands, reboot and upgrade while paused. Adapt
  installer health checks to verify the paused state without requiring a push.
- [ ] **09 Sync now.** Add `sudo limpet sync [--json]`. Wake the existing loop for one fresh local collection
  and upload, report real stages and wait for API acceptance. Reuse snapshot fitting, rotation and retry handling.
  Share overlapping requests, respect Retry-After and reset the next local deadline after success. Leave remote
  schedules alone. Reject paused or unenrolled agents with guidance. Test concurrent calls, partial collector
  errors, API rejection, pause during sync and cancellation. Split progress events into a separate PR if needed.

### Stack D — settings and first enrollment

- [ ] **10 Change the interval.** Validate before atomically editing only `LIMPET_INTERVAL` in
  `/etc/limpet-agent/agent.env`. Preserve permissions and unrelated lines. Restart an active service and
  restore the file on startup failure. Test rollback, effective interval and preservation of pause.
- [ ] **11 Enroll on first up.** Add `up --token-file PATH` (or `-` for stdin). Pass the token privately to
  the daemon for enrollment with the existing writable-directory check and atomic save. Show token exchange,
  collection and upload as separate stages. Test token rejection and a failed first upload followed by plain
  `up` with the saved identity. Preserve legacy startup and container behavior.
- [ ] **12 Install before enrollment.** Add `--install-only --server URL` to start an enabled, unenrolled
  daemon without a token. Check readiness through the socket. Report the next command. Exercise the full
  workflow below and preserve one-command enrollment.

## Implementation constraints

- Keep the Unix socket local to systemd hosts. Allow local users to connect, with a non-publicly-writable
  parent directory. Check Linux peer credentials per connection. Allow only status and redacted settings for
  non-root peers. Deny unknown operations and fail closed on missing credentials. Bound request sizes,
  concurrency and deadlines. Test direct unprivileged mutation attempts independently of the CLI.
- The privileged CLI edits root-owned settings and manages service restarts. The daemon owns credentials
  and pause state. Serialize changes with enrollment. Reject tokens on enrolled machines. Distinguish corrupt
  or unreadable credentials from missing ones. Never log token contents or pass them in CLI arguments.
  Keep server changes out of `config set`. Defer identity replacement and logout to
  [#136](https://github.com/pippinmole/limpet.sh/issues/136), blocked by #135.
- [Installer health checks](../../install/agent.sh) currently depend on journal messages and a first upload.
  Preserve those messages and rollback behavior. Skip the upload check only for an verified paused or unenrolled daemon.
  Never use the new CLI to probe an unknown old binary with arbitrary flags. Older releases can start collecting
  on unknown arguments. Gate CLI support using release metadata or a known minimum version.

## Open questions and proposed defaults

| Decide before | Question | Proposed default |
| --- | --- | --- |
| 02 | What if another tool owns `limpet`? | Warn and keep `limpet-agent` usable. |
| 05 | Should upload history survive a restart? | Show unknown until the first attempt in this process. |
| 07 | Must rotation prove the new secret works? | Report saved immediately. Confirm on the next accepted push. |
| 09 | Should sync include remote hosts? | Start local only. Consider explicit target selection later. |
| 10 | What interval bounds should we allow? | Reject nonpositive and subsecond values. Check API limits first. |
| 12 | Should install-only be the default? | Make it explicit until browser approval ships. |

## Verification and follow-up

Run `hk check --all` before opening each PR and follow [repository checks](../../CLAUDE.md). Run
`go test -race ./...` in `agent/` for concurrency changes. Extend the existing
[installer suite](../../install/test/agent.sh) on disposable Linux CI only. It deletes real agent state.

For final acceptance, install without a token, enroll once against the stub API, inspect status, change the interval,
rotate, restart and verify the next push uses the new secret. Change a fixture package and verify
`sync` uploads it before the next scheduled run. Pause, reboot and upgrade. Confirm unprivileged inspection still
works, no network calls occur and sync cannot resume the agent. Resume and check the ID and SSH key are unchanged.
Repeat the legacy token install, failed upgrade rollback and uninstall. Verify the container
still starts without systemd and `check-mounts` still works.

Plan #66 separately once token enrollment works. Split pending request storage and expiry, administrator approval,
and CLI polling into reviewable changes. Decide whether to use OAuth device authorization or a dedicated join
protocol there. Keep unattended tokens. Defer `doctor`, self-update and Docker permission changes.
