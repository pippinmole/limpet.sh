#!/bin/sh
# Installs or upgrades the upkeep.sh agent on this host as a hardened systemd
# service. Re-running upgrades in place and keeps the host's enrollment.
#
#   curl -fsSL https://raw.githubusercontent.com/pippinmole/upkeep.sh/main/install/agent.sh | sudo UPKEEP_SERVER=URL UPKEEP_TOKEN=TOKEN sh
#
# Settings, as variables or flags (a flag wins): UPKEEP_SERVER / --server URL, UPKEEP_TOKEN / --token TOKEN (first
# install only), UPKEEP_NO_DOCKER=1 / --no-docker, UPKEEP_VERSION / --version X.Y.Z. Also --uninstall, --help. What the agent can access, and why: the
# README's "Agent security model".
set -eu

DEFAULT_VERSION="0.2.0"
RELEASE_URL=${UPKEEP_RELEASE_URL:-https://github.com/pippinmole/upkeep.sh/releases/download}
BIN=/usr/local/bin/upkeep-agent
ETC=/etc/upkeep-agent
ENV_FILE=$ETC/agent.env
UNIT=/etc/systemd/system/upkeep-agent.service
STATE=/var/lib/upkeep
CREDENTIALS=$STATE/credentials.json

version=$DEFAULT_VERSION
server=
token=
no_docker=
uninstall=
tmp_dir=
tmp_env=
tmp_unit=
new_bin=
old_bin=
old_env=
old_unit=
was_active=
was_enabled=
report_error=
changing=

die() {
  echo "error: $*" >&2
  exit 1
}

# cleanup: also the one place a half-done install is undone, whether the agent didn't start or the script was
# interrupted. Nothing may stop it: not another signal, nor a failing echo because the terminal is gone.
cleanup() {
  trap '' HUP INT TERM PIPE
  set +e
  [ -z "$changing" ] || undo
  [ -z "$tmp_dir" ] || rm -rf "$tmp_dir"
  [ -z "$tmp_env" ] || rm -f "$tmp_env"
  [ -z "$tmp_unit" ] || rm -f "$tmp_unit"
  [ -z "$new_bin" ] || rm -f "$new_bin"
  [ -z "$old_bin" ] || rm -f "$old_bin"
  [ -z "$old_env" ] || rm -f "$old_env"
  [ -z "$old_unit" ] || rm -f "$old_unit"
}

# undo: puts back the binary, agent.env and unit that were there before, in the state the service was in. Without a
# previous install that works, stops the service, so it isn't left restarting unnoticed.
undo() {
  echo "Undoing: this takes a few seconds..." >&2
  if [ -n "$old_bin" ]; then
    [ -z "$old_env" ] || mv "$old_env" "$ENV_FILE"
    [ -z "$old_unit" ] || mv "$old_unit" "$UNIT"
    mv "$old_bin" "$BIN"
    old_bin='' old_env='' old_unit=''
    systemctl daemon-reload
    drop_token
    if [ -z "$was_active" ]; then
      systemctl stop upkeep-agent 2>/dev/null
      [ -n "$was_enabled" ] || systemctl disable --quiet upkeep-agent 2>/dev/null
      echo "The previous version is back. It wasn't running before this, so it stays stopped." >&2
      return
    fi
    systemctl restart upkeep-agent
    if healthy; then
      echo "The previous version is back and running." >&2
      return
    fi
  fi
  systemctl disable --now --quiet upkeep-agent 2>/dev/null
  drop_token
  echo "The agent's service is stopped. Fix the cause, then run this command again." >&2
  [ -s "$CREDENTIALS" ] || echo "You may need a new --token from the dashboard: each works once, and this one may be spent." >&2
}

usage() {
  cat <<USAGE
Usage: install/agent.sh --server URL --token TOKEN [--no-docker] [--version X.Y.Z]
       install/agent.sh --uninstall

  --server URL     UPKEEP_SERVER       public URL of the upkeep.sh API (kept on later runs)
  --token TOKEN    UPKEEP_TOKEN        one-time enrollment token from the dashboard (first install only)
  --no-docker      UPKEEP_NO_DOCKER=1  don't collect Docker data, and don't join the docker group (kept on later runs)
  --version X.Y.Z  UPKEEP_VERSION      release to install (default: $DEFAULT_VERSION)
  --uninstall                          remove the agent; keeps its credentials in $STATE

Each setting can be a variable instead: curl ... | sudo UPKEEP_SERVER=https://... UPKEEP_TOKEN=... sh.
A flag wins over its variable.
USAGE
}

# check_server URL: http(s), and nothing that systemd would read as more than a plain value in agent.env.
check_server() {
  case $1 in
    *[[:space:]\"\'\\]*) return 1 ;;
    http://?* | https://?*) ;;
    *) return 1 ;;
  esac
}

parse_flags() {
  server=${UPKEEP_SERVER:-}
  server=${server%/}
  token=${UPKEEP_TOKEN:-}
  version=${UPKEEP_VERSION:-$version}
  version=${version#v}
  case ${UPKEEP_NO_DOCKER:-} in
    '' | 0 | false | no) ;;
    *) no_docker=1 ;;
  esac
  while [ $# -gt 0 ]; do
    case $1 in
      --help | -h) usage; exit 0 ;;
      --no-docker) no_docker=1; shift ;;
      --uninstall) uninstall=1; shift ;;
      --server | --token | --version)
        [ -n "${2:-}" ] || die "$1 needs a value"
        case $1 in
          --server) server=${2%/} ;;
          --token) token=$2 ;;
          --version) version=${2#v} ;;
        esac
        shift 2
        ;;
      *) die "unknown option: $1 (see --help)" ;;
    esac
  done
  printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+.][0-9A-Za-z.-]+)?$' || die "bad --version: $version"
  case $token in
    *[!A-Za-z0-9_-]*) die "--token has characters an enrollment token never has; copy it again from the dashboard" ;;
  esac
}

check_host() {
  [ "$(id -u)" = 0 ] || die "this must run as root: use '| sudo sh -s -- …'"
  [ "$(uname -s)" = Linux ] || die "the agent supports Linux only"
  [ -d /run/systemd/system ] || die "this host doesn't run systemd, which this script needs. Use the agent container instead."
}

check_support() {
  case $(uname -m) in
    x86_64) asset=upkeep-agent_linux_amd64 ;;
    aarch64 | arm64) asset=upkeep-agent_linux_arm64 ;;
    *) die "unsupported CPU architecture: $(uname -m) (amd64 and arm64 only)" ;;
  esac
  for _c in curl sha256sum useradd; do
    command -v "$_c" >/dev/null 2>&1 || die "$_c is required"
  done
  grep -Eq '^ID(_LIKE)?=.*(debian|ubuntu)' /etc/os-release 2>/dev/null ||
    echo "warning: this is not Debian or Ubuntu. The agent will run, but can't read this system's packages." >&2
}

# resolve_settings: what the flags leave open comes from the existing install.
resolve_settings() {
  if [ -z "$server" ] && [ -f "$ENV_FILE" ]; then
    server=$(sed -n 's/^SW_SERVER_URL=//p' "$ENV_FILE" | tail -n 1)
  fi
  [ -n "$server" ] || die "--server or UPKEEP_SERVER is required (the public URL of your upkeep.sh API)"
  check_server "$server" || die "--server must look like https://host[:port], got: $server"
  if [ -s "$CREDENTIALS" ]; then
    if [ -n "$token" ]; then
      token=
      echo "note: this host is already enrolled, so --token was not used." >&2
      echo "      To enroll it again, e.g. after you revoked the agent or moved to a new platform:" >&2
      echo "      rm $CREDENTIALS, then run this command again." >&2
    fi
  elif [ -z "$token" ]; then
    die "--token or UPKEEP_TOKEN is required to enroll this host. Create one in the dashboard under Agents > Install an agent."
  fi
  ! opted_out || no_docker=1
}

opted_out() { grep -qx 'SW_DOCKER_SOCKET=/nonexistent' "$ENV_FILE" 2>/dev/null; }

# The timeout is for a docker CLI whose daemon doesn't answer.
warn_container_agent() {
  timeout 10 docker ps --format '{{.Names}} {{.Image}}' 2>/dev/null | while read -r _name _image; do
    case $_image in
      *upkeep-agent*)
        echo "warning: the agent also runs here as container $_name. This host reports twice until you remove it:" >&2
        echo "         docker rm -f $_name" >&2
        ;;
    esac
  done
}

fetch() { # fetch NAME: a release asset into $tmp_dir
  curl -fsSL "$RELEASE_URL/v$version/$1" -o "$tmp_dir/$1" ||
    die "could not download $1 of upkeep.sh $version. If it was just released, try again in a few minutes, or pass --version."
}

download() {
  tmp_dir=$(mktemp -d)
  echo "Downloading the upkeep.sh agent $version..."
  fetch SHA256SUMS
  fetch "$asset"
  _want=$(awk -v f="$asset" '$2 == f { print $1 }' "$tmp_dir/SHA256SUMS")
  _got=$(sha256sum "$tmp_dir/$asset" | cut -d' ' -f1)
  [ "$_want" = "$_got" ] || die "checksum mismatch for $asset $version; nothing was installed"
  echo "Checksum: ok."

  if ! command -v cosign >/dev/null 2>&1; then
    echo "Signature: not checked (cosign is not installed)."
    return
  fi
  _major=$(cosign version 2>&1 | sed -n 's/^GitVersion:[[:space:]]*v\([0-9][0-9]*\)\..*/\1/p')
  if [ "${_major:-0}" -lt 3 ]; then
    echo "warning: signature not checked: that needs cosign v3 or later." >&2
    return
  fi
  fetch SHA256SUMS.sigstore.json
  (cd "$tmp_dir" && cosign verify-blob --bundle SHA256SUMS.sigstore.json \
    --certificate-identity "https://github.com/pippinmole/upkeep.sh/.github/workflows/release.yml@refs/tags/v$version" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS) ||
    die "the signature of upkeep.sh $version could not be verified (see above); nothing was installed"
  echo "Signature: ok."
}

write_env() {
  mkdir -p "$ETC"
  tmp_env=$(mktemp "$ETC/.agent.env.XXXXXX")
  _ours='SW_HOST_ROOT|SW_SERVER_URL|SW_ENROLLMENT_TOKEN'
  [ -z "$no_docker" ] || _ours="$_ours|SW_DOCKER_SOCKET"
  {
    echo "SW_HOST_ROOT=/"
    echo "SW_SERVER_URL=$server"
    [ -z "$token" ] || echo "SW_ENROLLMENT_TOKEN=$token"
    # Also the saved opt-out: see opted_out.
    [ -z "$no_docker" ] || echo "SW_DOCKER_SOCKET=/nonexistent"
    if [ -f "$ENV_FILE" ]; then
      grep -Ev "^($_ours)=" "$ENV_FILE" || [ $? = 1 ] # 1: no other lines
    fi
  } >"$tmp_env"
  mv "$tmp_env" "$ENV_FILE"
  tmp_env=
}

drop_token() { sed -i '/^SW_ENROLLMENT_TOKEN=/d' "$ENV_FILE"; }

write_unit() {
  _groups=
  if [ -n "$no_docker" ]; then
    echo "Docker collection: off. To turn it on, delete the SW_DOCKER_SOCKET line in $ENV_FILE and run this again."
  elif getent group docker >/dev/null; then
    _groups="
SupplementaryGroups=docker"
    echo "Docker collection: on. The agent gets the docker group, which is root-equivalent access to this host."
    echo "  It only makes read calls. To turn this off, run this again with --no-docker."
  fi
  echo "Even without Docker, the agent can read any file and other processes' memory: https://github.com/pippinmole/upkeep.sh#on-the-host"
  tmp_unit=$(mktemp "$UNIT.XXXXXX")
  cat >"$tmp_unit" <<UNIT
[Unit]
Description=upkeep.sh agent
Documentation=https://github.com/pippinmole/upkeep.sh
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=$BIN
EnvironmentFile=$ENV_FILE
User=upkeep-agent$_groups
StateDirectory=upkeep
StateDirectoryMode=0700
Restart=always
RestartSec=15
# Read other users' /proc/<pid>/fd and maps: which process owns a port, and which still runs a deleted library.
AmbientCapabilities=CAP_SYS_PTRACE CAP_DAC_READ_SEARCH
CapabilityBoundingSet=CAP_SYS_PTRACE CAP_DAC_READ_SEARCH
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictNamespaces=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
SystemCallArchitectures=native
# With CAP_SYS_PTRACE, these calls could change the memory of root's processes. @system-service already leaves
# out ptrace(), but not process_vm_*().
SystemCallFilter=@system-service
SystemCallFilter=~process_vm_readv process_vm_writev
SystemCallErrorNumber=EPERM

[Install]
WantedBy=multi-user.target
UNIT
  chmod 644 "$tmp_unit"
  mv "$tmp_unit" "$UNIT"
  tmp_unit=
}

# service_log: the journal of the service's current run only, so lines from before a restart don't count.
service_log() {
  _inv=$(systemctl show -P InvocationID upkeep-agent)
  [ -z "$_inv" ] || journalctl -q -o cat --no-pager _SYSTEMD_INVOCATION_ID="$_inv" 2>/dev/null
}

# healthy [reporting]: enrolled within 30 s, and up for 5 s in a row (a crash waits RestartSec=15, so it shows).
# With reporting, it must also have pushed a snapshot, within 60 s; a failed push or enrollment fails at once, with
# the agent's error in report_error. An upgraded agent that is up but can't report is not healthy.
healthy() {
  _waited=0
  _up=0
  _limit=30
  [ -z "${1:-}" ] || _limit=60
  while [ "$_waited" -lt "$_limit" ] || [ "$_up" -gt 0 ]; do
    if [ -n "${1:-}" ]; then
      report_error=$(service_log | grep -m 1 -e '\[local\] push failed' -e 'enrollment failed')
      [ -z "$report_error" ] || return 1
    fi
    if [ -s "$CREDENTIALS" ] && systemctl is-active --quiet upkeep-agent &&
      { [ -z "${1:-}" ] || service_log | grep -q '\[local\] pushed snapshot'; }; then
      [ "$_up" -lt 5 ] || return 0
      _up=$((_up + 1))
    else
      _up=0
    fi
    sleep 1
    _waited=$((_waited + 1))
  done
  return 1
}

# install_agent: everything that changes the running agent. From `changing` on, any exit goes through undo.
install_agent() {
  ! systemctl is-active --quiet upkeep-agent || was_active=1
  ! systemctl is-enabled --quiet upkeep-agent 2>/dev/null || was_enabled=1
  # Copies of everything this run replaces, whatever state the service is in, for undo.
  if [ -f "$BIN" ]; then
    old_bin=$BIN.old
    cp -p "$BIN" "$old_bin"
    if [ -f "$ENV_FILE" ]; then
      old_env=$ENV_FILE.old
      cp -p "$ENV_FILE" "$old_env"
    fi
    if [ -f "$UNIT" ]; then
      old_unit=$UNIT.old
      cp -p "$UNIT" "$old_unit"
    fi
  fi
  new_bin=$BIN.new
  cp "$tmp_dir/$asset" "$new_bin"
  chmod 755 "$new_bin"

  changing=1
  write_env
  write_unit
  systemctl daemon-reload
  systemctl enable --quiet upkeep-agent
  mv "$new_bin" "$BIN"
  systemctl restart upkeep-agent || true # healthy decides
  echo "Waiting for the agent's first report..."
  if ! healthy reporting; then
    [ -z "$report_error" ] || die "the agent $version can't reach $server:
  $report_error"
    journalctl -u upkeep-agent -n 20 --no-pager >&2 || true
    die "the agent $version did not start, or did not report to $server within a minute (log above)"
  fi
  drop_token
  changing=
}

uninstall_agent() {
  if [ -f "$UNIT" ]; then
    systemctl disable --now --quiet upkeep-agent
    rm -f "$UNIT"
    systemctl daemon-reload
  fi
  _opted_out=
  ! opted_out || _opted_out=1
  rm -rf "$BIN" "$BIN.old" "$BIN.new" "$UNIT.old" "$ETC"
  echo "The upkeep.sh agent is removed."
  [ -z "$_opted_out" ] || echo "Its saved --no-docker choice is gone too: pass --no-docker again if you reinstall."
  if [ -d "$STATE" ]; then
    echo "Its credentials, and the SSH key your remote hosts trust, are still in $STATE. To delete them too:"
    echo "  rm -rf $STATE && userdel upkeep-agent"
  fi
}

main() {
  export LC_ALL=C
  umask 077
  trap cleanup EXIT
  trap 'trap "" HUP INT TERM PIPE; exit 1' HUP INT TERM PIPE
  parse_flags "$@"
  check_host
  if [ -n "$uninstall" ]; then
    uninstall_agent
    exit 0
  fi
  check_support
  resolve_settings
  warn_container_agent
  download

  # Nothing on the host has changed up to here.
  id upkeep-agent >/dev/null 2>&1 ||
    useradd --system --no-create-home --home-dir "$STATE" --shell /usr/sbin/nologin upkeep-agent
  install_agent
  echo
  echo "The upkeep.sh agent $version is running. Server: $server"
  echo "To see whether its reports arrive: journalctl -u upkeep-agent. Upgrade: run this script again. Remove: run it with --uninstall."
}

main "$@"
