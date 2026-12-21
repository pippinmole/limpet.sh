#!/usr/bin/env bash
# Tests install/agent.sh by really installing, upgrading and removing the
# agent's systemd service, against a file:// release tree and a stub API.
# Needs root, systemd, Docker, Go, jq and python3, on a machine you can throw
# away:
#
#   sudo LIMPET_TEST_DISPOSABLE=1 install/test/agent.sh
set -uo pipefail

if [ "$(id -u)" != 0 ] || [ "${LIMPET_TEST_DISPOSABLE:-}" != 1 ]; then
  echo "error: this installs and removes a real service and deletes /var/lib/limpet." >&2
  echo "       On a disposable machine, run it as root with LIMPET_TEST_DISPOSABLE=1." >&2
  exit 2
fi

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
script=$root/install/agent.sh
bin=/usr/local/bin/limpet-agent
cli=/usr/local/bin/limpet
if [ -e "$cli" ] || [ -L "$cli" ]; then
  echo "refusing to overwrite $cli" >&2
  exit 2
fi
etc=/etc/limpet-agent
unit=/etc/systemd/system/limpet-agent.service
state=/var/lib/limpet
api_port=22001
api=http://127.0.0.1:$api_port
top=$(mktemp -d)
api_out=$top/api
rel=$top/rel
pids=()

remove_agent() {
  systemctl disable --now limpet-agent 2>/dev/null
  rm -f "$cli"
  rm -rf "$unit" "$bin" "$bin".?* "$etc" "$state"
  systemctl daemon-reload
  systemctl reset-failed limpet-agent 2>/dev/null
  ! id limpet-agent >/dev/null 2>&1 || userdel limpet-agent
}
cleanup() {
  [ "${#pids[@]}" = 0 ] || kill "${pids[@]}"
  remove_agent
  rm -rf "$top"
}
trap cleanup EXIT

fails=0
fail() { echo "  FAIL: $*"; fails=$((fails + 1)); }
check() { # check <description> <command...>
  local d=$1
  shift
  "$@" || fail "$d"
}
# Greps that must not match. A missing file (status 2) is a failure too.
lacks() {
  grep -q "$@"
  [ $? = 1 ]
}

# wait_for <seconds> <command...>
wait_for() {
  local end=$((SECONDS + $1))
  shift
  until "$@"; do
    [ "$SECONDS" -lt "$end" ] || return 1
    sleep 0.2
  done
}

# run <args...>: the script on stdin, as under `curl | sudo sh`. Sets $rc;
# output is in $top/out (stdout and stderr). $stub is put in front of a PATH
# that has no cosign of the machine's own.
stub=$top/none
run() {
  PATH="$stub:/usr/sbin:/usr/bin:/sbin:/bin" LIMPET_RELEASE_URL="file://$rel" \
    dash -s -- "$@" <"$script" >"$top/out" 2>&1
  rc=$?
}

# run_interrupted <args...>: like run, but once the new binary has crashed, closes the script's output (the
# terminal is gone), sends HUP, and then keeps sending TERM while it undoes the install.
run_interrupted() {
  local reader pid
  exec 9> >(exec cat >"$top/out")
  reader=$!
  LIMPET_RELEASE_URL="file://$rel" PATH=/usr/sbin:/usr/bin:/sbin:/bin \
    dash -s -- "$@" <"$script" >&9 2>&1 9>&- &
  pid=$!
  exec 9>&-
  wait_for 30 crashed || fail "the new binary didn't crash"
  kill "$reader"
  kill -HUP "$pid"
  while kill -TERM "$pid" 2>/dev/null; do sleep 0.1; done
  wait "$pid"
  rc=$?
}
crashed() { [ "$(systemctl show -P SubState limpet-agent)" = auto-restart ]; }

# stub_cosign <version> <verify-blob's exit code>: records verify-blob's arguments, one per line.
stub_cosign() {
  stub=$top/cosign
  mkdir -p "$stub"
  rm -f "$top/cosign.args"
  cat >"$stub/cosign" <<STUB
#!/bin/sh
[ "\$1" != version ] || { echo "GitVersion:    $1"; exit 0; }
printf '%s\n' "\$@" >"$top/cosign.args"
exit $2
STUB
  chmod +x "$stub/cosign"
}

# stub_latest [version]: what GitHub's releases/latest page says. Without a version, it can't be reached.
stub_latest() {
  stub=$top/curl
  mkdir -p "$stub"
  cat >"$stub/curl" <<STUB
#!/bin/sh
case "\$*" in
  *" https://github.com/pippinmole/limpet.sh/releases/latest") ;;
  *) PATH=/usr/bin:/bin exec curl "\$@" ;;
esac
[ -n "${1:-}" ] || exit 22
printf %s "https://github.com/pippinmole/limpet.sh/releases/tag/v${1:-}"
STUB
  chmod +x "$stub/curl"
}

active() { systemctl is-active --quiet limpet-agent; }
sha() { sha256sum "$1" | cut -d' ' -f1; }
said() { grep -q -e "$1" "$top/out"; }
enrollments() { wc -l <"$api_out/enroll.jsonl"; }
untouched() { [ ! -e "$bin" ] && [ ! -e "$etc" ] && [ ! -e "$unit" ] && [ ! -e "$state" ] && ! id limpet-agent >/dev/null 2>&1; }
snapshot_from() { [ -f "$api_out/snapshot.json" ] && [ "$(jq -r .agent.version "$api_out/snapshot.json")" = "$1" ]; }
# exits <code>: checks $rc, showing the script's output when it's wrong.
exits() { [ "$rc" = "$1" ] || { fail "exit $1 (got $rc)"; sed 's/^/    /' "$top/out"; }; }

case_enrollment_arguments() {
  run --token tok
  exits 1
  check "names --server" said 'error: .*--server'
  run --install-only --server "$api" --token tok
  exits 1
  check "install-only rejects a token" said 'error: .*--install-only cannot be used with --token'
  check "nothing installed" untouched
}

case_rejects_bad_values() {
  local v
  for v in / https://user:pass@example.org https://example.org/path example.com 'https://a b' 'https://a"b' $'https://a\nSW_X=1'; do
    run --server "$v" --token tok
    exits 1
    check "names --server for: $v" said 'error: .*--server'
  done
  run --server "$api" --token 'sec ret'
  exits 1
  check "names --token" said 'error: .*--token'
  check "doesn't print the token" lacks 'sec ret' "$top/out"
  check "nothing installed" untouched
}

case_latest_version_unknown() {
  local v
  for v in '' 2.0.0-rc.1; do
    stub_latest "$v"
    run --server "$api" --token tok
    exits 1
    check "suggests --version (latest: '$v')" said 'error: Could not find the latest .*--version'
  done
  stub=$top/none
  check "nothing installed" untouched
}

case_bad_checksum() {
  run --server "$api" --token tok --version 6.6.6
  exits 1
  check "says checksum" said 'error: Checksum mismatch'
  check "nothing installed" untouched
}

# The real cosign needs the network and a real release; this checks that its
# answer is respected, and what it is asked.
case_bad_signature() {
  stub_cosign v3.1.3 1
  run --server "$api" --token tok --version 1.0.0
  exits 1
  check "an unsigned release is rejected" said 'error: .*SHA256SUMS.sigstore.json'
  echo '{}' >"$rel/v1.0.0/SHA256SUMS.sigstore.json"
  run --server "$api" --token tok --version 1.0.0
  rm "$rel/v1.0.0/SHA256SUMS.sigstore.json"
  exits 1
  check "a bad signature is rejected" said 'error: .*signature .*could not be verified'
  check "nothing installed" untouched
  stub=$top/none
}

case_warns_about_container() {
  stub=$top/docker
  mkdir "$stub"
  printf '#!/bin/sh\necho "web nginx:1"\necho "old-agent ghcr.io/pippinmole/limpet-agent:0.1.2"\n' >"$stub/docker"
  chmod +x "$stub/docker"
  run --server "$api" --token tok --version 8.8.8
  stub=$top/none
  check "prints the command to remove it" said '^  docker rm -f old-agent$'
  check "continues to the download" said 'error: .*8\.8\.8'
}

case_failed_first_install() {
  run --server http://127.0.0.1:1 --token tok --version 1.0.0 # nothing listens there
  exits 1
  check "shows the journal" said 'enrollment failed'
  check "not left restarting" [ "$(systemctl is-active limpet-agent)" != activating ]
  check "not enabled" [ "$(systemctl is-enabled limpet-agent 2>/dev/null)" != enabled ]
  check "no token left behind" lacks LIMPET_ENROLLMENT_TOKEN "$etc/agent.env"
  check "says a new token may be needed" said 'may need a new --token'
}

case_interrupted_first_install() {
  run_interrupted --server http://127.0.0.1:1 --token tok --version 1.0.0
  exits 1
  check "service stopped" [ "$(systemctl show -P ActiveState limpet-agent)" != activating ]
  check "not running" [ -z "$(pgrep -u limpet-agent)" ]
  check "not enabled" [ "$(systemctl is-enabled limpet-agent 2>/dev/null)" != enabled ]
  check "no token left behind" lacks LIMPET_ENROLLMENT_TOKEN "$etc/agent.env"
}

# Follows a failed install, so it is also the "run it again" case. The token
# starts with "-", as base64url tokens can.
case_fresh_install() {
  run --server "$api/" --token -tok_1 --version v1.0.0
  exits 0
  check "service active" active
  check "service enabled" systemctl is-enabled --quiet limpet-agent
  check "runs as limpet-agent" [ "$(ps -o user:20= -p "$(systemctl show -P MainPID limpet-agent)")" = limpet-agent ]
  check "agent.env mode 600" [ "$(stat -c '%a %U' "$etc/agent.env")" = "600 root" ]
  check "unit mode 644" [ "$(stat -c %a "$unit")" = 644 ]
  check "binary mode 755" [ "$(stat -c '%a %U' "$bin")" = "755 root" ]
  check "limpet CLI link" [ "$(readlink "$cli")" = "$bin" ]
  check "no token in agent.env" lacks LIMPET_ENROLLMENT_TOKEN "$etc/agent.env"
  check "token not printed" lacks -e -tok_1 "$top/out"
  check "server saved without the trailing slash" grep -qx "LIMPET_SERVER_URL=$api" "$etc/agent.env"
  check "credentials.json exists" [ -s "$state/credentials.json" ]
  check "the token was sent as given" [ "$(jq -r .enrollment_token "$api_out/enroll.jsonl")" = -tok_1 ]
  check "says Docker access is root-equivalent" said root-equivalent
  check "says what it can read without Docker" said "any file and other processes' memory"
  check "unit verifies" systemd-analyze verify "$unit"
  check "names the server" said "^Report accepted by $api$"
  check "suggests a command" said '^  [$] limpet status$'
  check "no colors or animation without a terminal" lacks "$(printf '\033')" "$top/out"
  check "no files left over" [ "$(find "$etc" "$bin".?* 2>/dev/null | wc -l)" = 2 ]
}

# The splash needs a terminal, and plays only when there is no agent yet.
case_terminal_output() {
  local first=$top/first again=$top/again
  on_terminal "$first" --version 8.8.8 # stops at the download
  check "plays the animation" [ "$(grep -c "$(printf '\033')\[7A" "$first")" -gt 20 ]
  check "hides and restores the cursor" [ "$(grep -c "$(printf '\033')\[?25[lh]" "$first")" = 2 ]
  check "ends with the name" grep -q 'Infrastructure monitoring' "$first"
  touch "$bin"
  on_terminal "$again" --version 8.8.8
  rm -f "$bin"
  check "no animation with an agent installed" lacks "$(printf '\033')\[7A" "$again"
  check "colors are on" grep -q "$(printf '\033')\[31m✖" "$again"
  check "nothing installed" untouched
}
# on_terminal <output> <args...>: the script on a 40x100 terminal.
on_terminal() {
  local out=$1
  shift
  TERM=xterm-256color LIMPET_RELEASE_URL="file://$rel" PATH=/usr/sbin:/usr/bin:/sbin:/bin \
    script -qec "stty rows 40 cols 100; dash -s -- $* <'$script'" "$out" >/dev/null </dev/null
}

# CAP_SYS_PTRACE plus one of these calls could change the memory of root's processes.
case_syscall_filter() {
  systemctl show -P SystemCallFilter limpet-agent | tr ' ' '\n' >"$top/filter"
  check "it is an allow list" grep -qx read "$top/filter"
  check "no ptrace or process_vm_*" lacks -Ex 'ptrace|process_vm_readv|process_vm_writev' "$top/filter"
  check "the running agent is filtered" \
    grep -q '^Seccomp:[[:space:]]*2$' "/proc/$(systemctl show -P MainPID limpet-agent)/status"
}

case_snapshot_contents() {
  wait_for 60 snapshot_from 1.0.0 || fail "no snapshot from 1.0.0"
  jq -e '.collectors.docker_engine.status == "ok"
    and .collectors.deb_packages.status == "ok"
    and .collectors.host_mount.status == "skipped"
    and .facts.needs_restart.unreadable_processes == 0
    and (.listening_sockets | any(.port == 22000 and .process_name == "python3"))' \
    "$api_out/snapshot.json" >/dev/null || {
    fail "snapshot contents"
    jq '{collectors, needs_restart: .facts.needs_restart, listening_sockets}' "$api_out/snapshot.json"
  }
  check "no collector failed" jq -e '[.collectors[] | select(.status == "error")] == []' "$api_out/snapshot.json" >/dev/null
}

case_upgrade_keeps_credentials() {
  local before
  before=$(sha "$state/credentials.json")
  echo 'LIMPET_INTERVAL=10m' >>"$etc/agent.env"
  run --version 1.0.1
  exits 0
  check "credentials unchanged" [ "$(sha "$state/credentials.json")" = "$before" ]
  check "CLI link survives upgrade" [ "$(readlink "$cli")" = "$bin" ]
  check "says what changed" said '^Upgrading limpet 1\.0\.0 → 1\.0\.1$'
  check "access is unchanged, so not repeated" lacks root-equivalent "$top/out"
  wait_for 60 snapshot_from 1.0.1 || fail "no snapshot from 1.0.1"
  check "one enrollment" [ "$(enrollments)" = 1 ]
  check "the user's line is kept" grep -qx LIMPET_INTERVAL=10m "$etc/agent.env"
}

# Back to the older release and up again, without --version.
case_latest_version() {
  local v
  for v in 1.0.0 1.0.1; do
    stub_latest "$v"
    run
    stub=$top/none
    exits 0
    check "installs $v" said "limpet $v is running"
    check "$v is running" [ "$("$cli" --version | cut -d' ' -f2)" = "$v" ]
  done
}

case_upgrade_keeps_paused() {
  local before marker pid
  before=$(sha "$state/credentials.json")
  check "down succeeds" "$cli" down
  check "pause marker exists" [ -f "$state/paused" ]
  marker=$(stat -c '%i' "$state/paused")
  rm -f "$api_out/snapshot.json"
  run --version 1.0.0
  exits 0
  check "installer reports paused state" said 'Reporting is paused'
  check "service active while paused" active
  check "pause marker kept" [ "$(stat -c '%i' "$state/paused")" = "$marker" ]
  check "credentials unchanged" [ "$(sha "$state/credentials.json")" = "$before" ]
  check "no new enrollment" [ "$(enrollments)" = 1 ]
  check "no snapshot while paused" [ ! -e "$api_out/snapshot.json" ]

  pid=$(systemctl show -P MainPID limpet-agent)
  run --version 7.7.7 # its CLI does not advertise pause support
  exits 1
  check "unsupported version rejected" said 'does not support pause'
  check "paused service not restarted" [ "$(systemctl show -P MainPID limpet-agent)" = "$pid" ]

  check "up succeeds" "$cli" up
  wait_for 60 snapshot_from 1.0.0 || fail "no snapshot after resume"
}

case_good_signature() {
  cp "$rel/v1.0.0/SHA256SUMS" "$rel/v1.0.1/SHA256SUMS.sigstore.json" # the stub doesn't read it
  stub_cosign v3.1.3 0
  run --version 1.0.1
  stub=$top/none
  exits 0
  check "says the signature is ok" said '^Signature verified$'
  printf '%s\n' verify-blob --bundle SHA256SUMS.sigstore.json \
    --certificate-identity "https://github.com/pippinmole/limpet.sh/.github/workflows/release.yml@refs/tags/v1.0.1" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS >"$top/cosign.want"
  check "exact cosign arguments" diff "$top/cosign.want" "$top/cosign.args"
}

case_old_cosign_only_warns() {
  stub_cosign v2.6.1 1
  run --version 1.0.1
  stub=$top/none
  exits 0
  check "warns" said 'warning: Signature not checked'
  check "doesn't claim it is ok" lacks 'Signature verified' "$top/out"
  check "verify-blob not run" [ ! -e "$top/cosign.args" ]
}

case_token_on_enrolled_host() {
  run --token other --version 1.0.1
  exits 0
  check "says the token was not used" said 'token was not used'
  check "says how to enroll again" said "rm $state/credentials.json"
  check "says when to" said 'revoked'
  check "one enrollment" [ "$(enrollments)" = 1 ]
  check "token not stored" lacks other "$etc/agent.env"
}

case_failed_upgrade_keeps_running() {
  local before pid
  before=$(sha "$bin")
  pid=$(systemctl show -P MainPID limpet-agent)
  run --version 8.8.8
  exits 1
  check "names the version" said 'error: .*8\.8\.8'
  check "binary unchanged" [ "$(sha "$bin")" = "$before" ]
  check "service active" active
  check "not restarted" [ "$(systemctl show -P MainPID limpet-agent)" = "$pid" ]
}

case_crashing_upgrade_rolls_back() {
  local before
  before=$(sha "$bin")
  run --version 7.7.7 # its binary exits immediately
  exits 1
  check "says it went back" said 'Rolled back to 1\.0\.1\.'
  check "binary restored" [ "$(sha "$bin")" = "$before" ]
  check "CLI link survives rollback" [ "$(readlink "$cli")" = "$bin" ]
  check "service active" active
  check "no backup left" [ ! -e "$bin.old" ]
}

case_interrupted_upgrade_rolls_back() {
  local before
  before=$(sha "$bin")
  run_interrupted --version 7.7.7
  exits 1
  check "binary restored" [ "$(sha "$bin")" = "$before" ]
  check "service active" active
  check "service enabled" systemctl is-enabled --quiet limpet-agent
  check "running the restored binary" [ "$(sha "/proc/$(systemctl show -P MainPID limpet-agent)/exe")" = "$before" ]
  check "no token" lacks LIMPET_ENROLLMENT_TOKEN "$etc/agent.env"
  check "no files left over" [ "$(find "$bin".?* "$unit".?* 2>/dev/null | wc -l)" = 0 ]
}

# An upgrade must never send existing credentials to another server.
case_rejects_server_change() {
  local bin_sha env_sha unit_sha
  bin_sha=$(sha "$bin")
  env_sha=$(sha "$etc/agent.env")
  unit_sha=$(sha "$unit")
  run --server http://127.0.0.1:1 --no-docker --version 1.0.0 # nothing listens there
  exits 1
  check "requires logout" said "limpet logout"
  check "binary unchanged" [ "$(sha "$bin")" = "$bin_sha" ]

  # Exercise rollback without redirecting existing credentials to another API.
  touch "$api_out/fail-next-report"
  run --no-docker --version 1.0.0
  exits 1
  check "shows the agent's error" said 'push failed'
  check "says it went back" said "Rolled back to 1\.0\.1\. It is running again"
  check "binary restored" [ "$(sha "$bin")" = "$bin_sha" ]
  check "agent.env restored" [ "$(sha "$etc/agent.env")" = "$env_sha" ]
  check "unit restored" [ "$(sha "$unit")" = "$unit_sha" ]
  check "service active" active
  check "no files left over" [ "$(find "$bin".?* "$unit".?* "$etc"/*.old 2>/dev/null | wc -l)" = 0 ]
}

# A stopped agent is backed up too, and stays stopped when the upgrade fails.
case_failed_upgrade_of_stopped_agent() {
  local before
  systemctl stop limpet-agent
  before=$(sha "$bin")
  run --version 7.7.7 # its binary exits immediately
  exits 1
  check "binary restored" [ "$(sha "$bin")" = "$before" ]
  check "says it stays stopped" said 'stays stopped'
  check "still stopped" [ "$(systemctl is-active limpet-agent)" = inactive ]
  check "still enabled" systemctl is-enabled --quiet limpet-agent
  systemctl start limpet-agent
  wait_for 30 active || fail "didn't start again"
}

case_no_docker_persists() {
  local args
  for args in --no-docker ""; do
    rm -f "$api_out/snapshot.json"
    # shellcheck disable=SC2086 # empty means no argument
    run --version 1.0.1 $args
    exits 0
    check "no docker group in the unit (args: $args)" lacks SupplementaryGroups "$unit"
    [ -z "$args" ] || check "says Docker access changed" said 'Docker  Off'
    wait_for 60 snapshot_from 1.0.1 || fail "no snapshot"
    check "docker_engine skipped (args: $args)" jq -e '.collectors.docker_engine
      | .status == "skipped" and .reason == "docker socket not mounted"' "$api_out/snapshot.json" >/dev/null
  done
}

case_uninstall() {
  touch "$bin.old" "$bin.new" "$unit.old" # as a run killed half-way leaves them
  run --uninstall
  exits 0
  check "service gone" [ "$(systemctl show -P LoadState limpet-agent)" = not-found ]
  check "no process left" [ -z "$(pgrep -u limpet-agent)" ]
  check "unit, binary and settings gone" [ "$(find "$unit" "$unit.old" "$bin" "$bin.old" "$bin.new" "$etc" 2>/dev/null | wc -l)" = 0 ]
  check "credentials kept" [ -s "$state/credentials.json" ]
  check "our CLI link removed" [ ! -L "$cli" ]
  check "user kept" id limpet-agent >/dev/null
  check "says the --no-docker choice is gone" said 'saved --no-docker choice is gone'
  check "prints the cleanup command" said 'rm -rf /var/lib/limpet && userdel limpet-agent'
  if [ -e "$cli" ] || [ -L "$cli" ]; then
    fail "CLI path still in use"
    return
  fi
  printf '#!/bin/sh\nexit 0\n' >/usr/local/bin/limpet
  chmod 755 /usr/local/bin/limpet
  run --uninstall
  exits 0
  check "uninstall preserves unrelated CLI" [ -f "$cli" ]
  rm -f /usr/local/bin/limpet
}

# No token: the credentials the uninstall kept are enough. Settings as variables, as in `| sudo LIMPET_SERVER=... sh`.
case_reinstall_after_uninstall() {
  LIMPET_SERVER="$api" LIMPET_NO_DOCKER=1 LIMPET_VERSION=1.0.1 run
  exits 0
  check "service active" active
  check "one enrollment" [ "$(enrollments)" = 1 ]
  check "opt-out saved" lacks SupplementaryGroups "$unit"
}

case_docker_back_on() {
  sed -i '/^LIMPET_DOCKER_SOCKET=/d' "$etc/agent.env"
  rm -f "$api_out/snapshot.json"
  run --version 1.0.1
  exits 0
  check "docker group in the unit" grep -qx SupplementaryGroups=docker "$unit"
  wait_for 60 snapshot_from 1.0.1 || fail "no snapshot"
  check "docker_engine ok" jq -e '.collectors.docker_engine.status == "ok"' "$api_out/snapshot.json" >/dev/null
}

status_is() {
  "$cli" status --json | jq -e --arg state "$1" '.state == $state' >/dev/null
}

case_install_only() {
  local before
  remove_agent
  rm -f "$api_out/enroll.jsonl" "$api_out/snapshot.json"

  run --install-only --server "$api" --version 7.7.7
  exits 1
  check "unsupported release rejected before starting" said 'does not support --install-only'
  check "unsupported release did not install a unit" [ ! -e "$unit" ]

  run --version 1.0.1
  exits 0
  check "no URL needed" status_is unconfigured
  check "suggests setup" said 'sudo limpet up'
  if "$cli" up --json; then fail "unconfigured JSON up succeeded"; fi
  check "save server" "$cli" config set server "$api/"
  check "configuration survives restart" status_is unenrolled
  "$cli" config show --json | jq -e --arg api "$api" '.server_url == $api' || fail "missing server"
  run --install-only --server "$api" --version 1.0.1
  exits 0
  check "service active before enrollment" active
  check "service enabled before enrollment" systemctl is-enabled --quiet limpet-agent
  check "installer shows interactive enrollment command" said '^  [$] sudo limpet up$'
  check "unenrolled through socket" status_is unenrolled
  check "no saved credentials" [ ! -e "$state/credentials.json" ]
  check "no token in agent.env" lacks LIMPET_ENROLLMENT_TOKEN "$etc/agent.env"
  check "no enrollment attempts" [ ! -e "$api_out/enroll.jsonl" ]
  check "no reports before enrollment" [ ! -e "$api_out/snapshot.json" ]

  (umask 077; printf '%s\n' cli_tok >"$top/token")
  check "up enrolls with token file" "$cli" up --token-file "$top/token"
  rm -f "$top/token"
  check "enrollment sent token to API" [ "$(jq -r .enrollment_token "$api_out/enroll.jsonl")" = cli_tok ]
  check "status reporting" status_is reporting
  if "$cli" config set server https://other.example; then fail "changed server while enrolled"; fi
  if "$cli" up --server https://other.example; then fail "up changed server while enrolled"; fi
  check "first snapshot received" snapshot_from 1.0.1
  check "public status" runuser -u nobody -- "$cli" status --json
  check "public settings" runuser -u nobody -- "$cli" config show --json
  if runuser -u nobody -- "$cli" down; then
    fail "unprivileged down succeeded"
  fi
  touch "$api_out/rotate"
  check "server requests rotation" "$cli" sync
  wait_for 10 grep -q rotated "$state/credentials.json" || fail "no automatic rotation"
  rm -f "$api_out/rotate"

  rm -f "$api_out/snapshot.json"
  check "sync succeeds" "$cli" sync
  check "sync sent another snapshot" snapshot_from 1.0.1
  before=$(sha "$state/credentials.json")
  check "down succeeds" "$cli" down
  check "status paused" status_is paused
  check "change interval while paused" "$cli" config set interval 30m
  check "still paused after restart" status_is paused
  if "$cli" sync; then
    fail "sync while paused succeeded"
  fi
  rm -f "$api_out/snapshot.json"
  check "up resumes without a token" "$cli" up
  wait_for 60 status_is reporting || fail "no successful upload after resume"
  check "new credential survives restart" snapshot_from 1.0.1
  check "credentials preserved" [ "$(sha "$state/credentials.json")" = "$before" ]
  check "enrolled once" [ "$(enrollments)" = 1 ]
  check "pause before logout" "$cli" down
  if "$cli" logout --json; then
    fail "logout skipped confirmation"
  fi
  "$cli" logout --yes --json | grep -q 'sudo limpet up' || fail "missing login guidance"
  check "credentials cleared" [ ! -e "$state/credentials.json" ]
  check "unenrolled after logout" status_is unenrolled
  (umask 077; printf '%s\n' new_token >"$top/token")
  "$cli" status --json | jq -e --arg api "$api" '.server_url == $api' || fail "logout lost the API URL"
  check "log back in with explicit URL" "$cli" up --server "$api" --token-file "$top/token"
  check "force reauthentication" "$cli" up --force-reauth --yes --token-file "$top/token"
  check "reporting after reauthentication" status_is reporting
  if printf '%s\n' rejected_token | "$cli" up --force-reauth --yes --token-file -; then
    fail "rejected enrollment succeeded"
  fi
  check "failed replacement leaves host unenrolled" status_is unenrolled
  check "recover after failed replacement" "$cli" up --token-file "$top/token"
  check "clear locally" "$cli" logout --local-only --yes
  check "unenrolled after local logout" status_is unenrolled
  rm -f "$top/token"
}

echo "== setup"
remove_agent # left by an aborted run
for v in 1.0.0 1.0.1; do
  "$root/scripts/build-agent-binaries.sh" "$v" "$rel/v$v" || exit 1
done
cp -r "$rel/v1.0.0" "$rel/v6.6.6"
mkdir "$rel/v7.7.7"
for a in amd64 arm64; do
  echo corrupted >>"$rel/v6.6.6/limpet-agent_linux_$a"
  printf '#!/bin/sh\necho crashing\nexit 1\n' >"$rel/v7.7.7/limpet-agent_linux_$a"
done
(cd "$rel/v7.7.7" && sha256sum limpet-agent_linux_* >SHA256SUMS)

mkdir "$api_out" "$top/www"
chmod 755 "$top" "$top/www"
python3 "$here/stub-api.py" "$api_port" "$api_out" 2>"$top/api.log" &
pids+=($!)
setpriv --reuid=nobody --regid=nogroup --clear-groups python3 -m http.server 22000 --directory "$top/www" >/dev/null 2>&1 &
pids+=($!)
wait_for 10 curl -s -o /dev/null "$api" || { echo "stub API didn't start"; exit 1; }
wait_for 10 curl -s -o /dev/null http://127.0.0.1:22000 || { echo "port 22000 didn't open"; exit 1; }

# In order: later cases use the install made by earlier ones.
for c in terminal_output enrollment_arguments rejects_bad_values latest_version_unknown bad_checksum bad_signature warns_about_container \
  failed_first_install interrupted_first_install fresh_install syscall_filter snapshot_contents \
  upgrade_keeps_credentials latest_version upgrade_keeps_paused good_signature old_cosign_only_warns token_on_enrolled_host \
  failed_upgrade_keeps_running crashing_upgrade_rolls_back interrupted_upgrade_rolls_back \
  rejects_server_change failed_upgrade_of_stopped_agent no_docker_persists uninstall reinstall_after_uninstall docker_back_on install_only; do
  echo "== $c"
  before_fails=$fails
  "case_$c"
  [ "$fails" = "$before_fails" ] && echo "ok $c"
done

[ "$fails" = 0 ] && echo "agent install tests: PASS" || echo "agent install tests: FAIL ($fails)"
[ "$fails" = 0 ]
