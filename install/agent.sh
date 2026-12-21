#!/bin/sh
# Installs or upgrades the limpet.sh agent on this host as a hardened systemd
# service. Re-running upgrades in place and keeps the host's enrollment.
#
#   curl -fsSL https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install/agent.sh | sudo LIMPET_SERVER=URL LIMPET_TOKEN=TOKEN sh
#
# Settings, as variables or flags (a flag wins): LIMPET_SERVER / --server URL, LIMPET_TOKEN / --token TOKEN (first
# install only), LIMPET_NO_DOCKER=1 / --no-docker, LIMPET_VERSION / --version X.Y.Z. Also --uninstall, --help. What the agent can access, and why: the
# README's "Agent security model".
set -eu

RELEASE_URL=${LIMPET_RELEASE_URL:-https://github.com/pippinmole/limpet.sh/releases/download}
BIN=/usr/local/bin/limpet-agent
CLI=/usr/local/bin/limpet
ETC=/etc/limpet-agent
ENV_FILE=$ETC/agent.env
UNIT=/etc/systemd/system/limpet-agent.service
STATE=/var/lib/limpet
CREDENTIALS=$STATE/credentials.json
PAUSED=$STATE/paused

version= # empty: the latest release, see resolve_version
server=
token=
install_only=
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
old_version=
enrolled=
old_docker=
docker_access=

# --- Terminal output: the same block in agent.sh and platform.sh, which are each downloaded alone.
# (install/test/platform.sh compares them.) Without a terminal, or with NO_COLOR, messages are plain.
styled='' accent='' bold='' dim='' green='' yellow='' red='' reset='' step_shown='' cursor_hidden=''
init_style() {
  [ -t 1 ] && [ -t 2 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ] || return 0
  styled=1
  accent=$(printf '\033[38;5;209m')
  bold=$(printf '\033[1m')
  dim=$(printf '\033[2m')
  green=$(printf '\033[32m')
  yellow=$(printf '\033[33m')
  red=$(printf '\033[31m')
  reset=$(printf '\033[0m')
}

# step MESSAGE: what is happening now. The next message replaces it.
step() {
  if [ -n "$styled" ]; then
    clear_step
    printf '  %s… %s%s' "$dim" "$1" "$reset"
    step_shown=1
  else
    printf '%s...\n' "$1"
  fi
}
clear_step() {
  [ -z "$step_shown" ] || printf '\r\033[2K'
  step_shown=
}

# mark COLOR SYMBOL PLAIN MESSAGE [DETAIL]
mark() {
  clear_step
  if [ -n "$styled" ]; then
    printf '  %s%s%s %s\n' "$1" "$2" "$reset" "$4"
    [ -z "${5:-}" ] || printf '    %s%s%s\n' "$dim" "$5" "$reset"
  else
    printf '%s%s\n' "$3" "$4"
    [ -z "${5:-}" ] || printf '  %s\n' "$5"
  fi
}
success() { mark "$green" ✔ '' "$@"; }
skip() { mark "$dim" - '' "$@"; }
note() { mark "$dim" - 'note: ' "$@" >&2; }
warn() { mark "$yellow" ! 'warning: ' "$@" >&2; }
failure() { mark "$red" ✖ 'error: ' "$@" >&2; }
die() {
  failure "$@"
  exit 1
}

heading() { printf '%s%s%s\n' "${styled:+  }$bold" "$1" "$reset"; }
# text LINE...: body text, indented on a terminal.
text() { printf "${styled:+  }%s\n" "$@"; }
# next LEAD COMMAND: what to run now.
next() {
  echo
  text "$1"
  printf '%s  %s$%s %s%s%s\n' "${styled:+  }" "$dim" "$reset" "$accent" "$2" "$reset"
}

# splash: a wave washes over the limpet, for about 3 seconds. The pixels are those of
# apps/web/public/brand/limpet-animated.svg, two to a character cell.
splash() {
  [ -n "$styled" ] && command -v awk >/dev/null 2>&1 || return 0
  # Redrawing needs the picture to fit. An unknown size is 0 0.
  # shellcheck disable=SC2046 # two words: rows and columns
  set -- $(stty size 2>/dev/null </dev/tty)
  [ "${1:-0}" -ge 12 ] && [ "${2:-0}" -ge 60 ] || return 0
  cursor_hidden=1
  printf '\033[?25l\n'
  # A sleep that fails (interrupted, or whole seconds only) skips to the last picture.
  awk '
    function wait(ticks) { if (!hurry && system("sleep " ticks * 0.05 " 2>/dev/null")) hurry = 1 }
    function pixel(x, y,   c) {
      c = x < wx ? "" : substr(wave[y], x - wx + 1, 1)
      if (c != "" && c != ".") return c
      if (shut && y == 8) return substr(lids, x + 1, 1)
      return substr(limpet[low && y < 12 ? y - 1 : y], x + 1, 1)
    }
    function draw(   x, y, top, bottom, style, last, out) {
      out = drawn++ ? "\033[7A" : ""
      for (y = 2; y < 16; y += 2) {
        out = out "\r  "
        last = ""
        for (x = 0; x < 24; x++) {
          top = pixel(x, y)
          bottom = pixel(x, y + 1)
          if (top == "." && bottom == ".") style = "0"
          else if (top == ".") style = "0;38;5;" color[bottom]
          else if (bottom == ".") style = "0;38;5;" color[top]
          else style = "0;38;5;" color[top] ";48;5;" color[bottom]
          if (style != last) out = out "\033[" style "m"
          last = style
          out = out (top != "." ? "▀" : bottom != "." ? "▄" : " ")
        }
        out = out "\033[0m"
        if (named && y == 6) out = out "   \033[1;38;5;209mlimpet\033[0;2m.sh\033[0m"
        if (named && y == 8) out = out "   Infrastructure monitoring"
        out = out "\n"
      }
      printf "%s", out
      fflush()
    }
    BEGIN {
      color["o"] = 209; color["c"] = 223; color["b"] = 130; color["e"] = 232; color["p"] = 217 # shell, eyes, foot
      color["r"] = 60; color["d"] = 239                                                         # rock
      color["f"] = 195; color["w"] = 74; color["l"] = 117                                       # foam, water
      limpet[1]  = "........................"
      limpet[2]  = ".............oo........."
      limpet[3]  = "...........oocoo........"
      limpet[4]  = "..........oococob......."
      limpet[5]  = "........ooocooocob......"
      limpet[6]  = ".......ooccoooocob......"
      limpet[7]  = "......oocoeeooeecob....."
      limpet[8]  = ".....oocooeeooeecob....."
      limpet[9]  = "....oocoooooooooocob...."
      limpet[10] = "....oopoopoooopoopob...."
      limpet[11] = ".....pppppppppppppp....."
      limpet[12] = ".....rrrrrrrrrrrrrr....."
      limpet[13] = "....rrrdrrrrrrrddrrr...."
      limpet[14] = "....rrrrrrddrrrrrrrd...."
      limpet[15] = ".....drrrrrrrrrdddd....."
      lids       = "......oocooooooocob....."
      wave[4]    = ".....ffff......................."
      wave[5]    = "...ffwwwwff....................."
      wave[6]    = "..fwwwwwwwwff..................."
      wave[7]    = ".fwffwwwwwwwwff................."
      wave[8]    = ".f..fwwwwwwwwwwff..............."
      wave[9]    = "....wwwwwwwwwwwwwff............."
      wave[10]   = "...fwwwwwwwwwwwwwwwff..........."
      wave[11]   = "...wwwwwlwwwwwwwwwwwwff........."
      wave[12]   = "..fwwwwwwwwllwwwwwwwwwwfff......"
      wave[13]   = "..wwwwllwwwwwwwwllwwwwwwwwfff..."
      wave[14]   = ".fwwwwwwwwllwwwwwwwwllwwwwwwwff."
      wave[15]   = ".wwwlwwwwwwwwwllwwwwwwwllwwwwww."
      wx = 24; draw(); wait(10)
      # The limpet clamps down as the wave (at column wx) reaches it, then shuts its eyes.
      for (wx = 22; wx >= -30 && !hurry; wx -= 2) { low = wx <= 14; shut = wx <= 10; draw(); wait(1) }
      wx = 24
      if (!hurry) { draw(); wait(6) }
      shut = 0
      if (!hurry) { draw(); wait(3) }
      low = 0; named = 1; draw(); wait(8)
    }'
  show_cursor
}
show_cursor() {
  [ -z "$cursor_hidden" ] || printf '\033[?25h'
  cursor_hidden=
}
# --- End of terminal output.

# --- Latest release: also the same block in agent.sh and platform.sh.
# resolve_version: without --version, the newest stable release, which GitHub's releases/latest page redirects to.
# release.yml creates that release last, with its files attached, so its images and binaries are all there.
# Pre-releases are never "latest".
resolve_version() {
  [ -z "$version" ] || return 0
  step "Finding the latest release"
  version=$(curl -fsSLI --retry 3 -o /dev/null -w '%{url_effective}' \
    https://github.com/pippinmole/limpet.sh/releases/latest) || version=
  version=${version##*/releases/tag/v}
  printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' ||
    die "Could not find the latest limpet.sh release on GitHub. Try again in a few minutes, or pass --version X.Y.Z." \
      "Releases: https://github.com/pippinmole/limpet.sh/releases"
  clear_step
}
# --- End of latest release.

# cleanup: also the one place a half-done install is undone, whether the agent didn't start or the script was
# interrupted. Nothing may stop it: not another signal, nor a failing echo because the terminal is gone.
cleanup() {
  trap '' HUP INT TERM PIPE
  set +e
  clear_step
  show_cursor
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
  [ -z "$styled" ] || echo >&2
  step "Undoing. This takes a few seconds" >&2
  _old=${old_version:-the previous version}
  if [ -n "$old_bin" ]; then
    [ -z "$old_env" ] || mv "$old_env" "$ENV_FILE"
    [ -z "$old_unit" ] || mv "$old_unit" "$UNIT"
    mv "$old_bin" "$BIN"
    old_bin='' old_env='' old_unit=''
    systemctl daemon-reload
    drop_token
    if [ -z "$was_active" ]; then
      systemctl stop limpet-agent 2>/dev/null
      [ -n "$was_enabled" ] || systemctl disable --quiet limpet-agent 2>/dev/null
      success "Rolled back to $_old. It wasn't running before this, so it stays stopped." >&2
      return
    fi
    if paused && ! supports_pause "$BIN"; then
      systemctl disable --now --quiet limpet-agent 2>/dev/null
      success "Rolled back to $_old. It cannot stay paused, so the service is stopped and disabled." >&2
      return
    fi
    systemctl restart limpet-agent
    if healthy; then
      success "Rolled back to $_old. It is running again." >&2
      return
    fi
  fi
  systemctl disable --now --quiet limpet-agent 2>/dev/null
  drop_token
  warn "The agent's service is stopped. Fix the cause, then run this command again."
  [ -z "$token" ] || [ -s "$CREDENTIALS" ] || note "You may need a new --token from the dashboard: each works once, and this one may be spent."
}

usage() {
  cat <<USAGE
Usage: install/agent.sh [--server URL] [--token TOKEN] [--no-docker] [--version X.Y.Z]
       install/agent.sh --install-only [--server URL] [--no-docker] [--version X.Y.Z]
       install/agent.sh --uninstall

  --server URL     LIMPET_SERVER       public URL of the limpet.sh API (kept on later runs)
  --token TOKEN    LIMPET_TOKEN        one-time enrollment token (omit to enroll with sudo limpet up)
  --install-only                       start the service and enroll later with limpet up
  --no-docker      LIMPET_NO_DOCKER=1  don't collect Docker data, and don't join the docker group (kept on later runs)
  --version X.Y.Z  LIMPET_VERSION      release to install (default: the latest release)
  --uninstall                          remove the agent; keeps its credentials in $STATE

Each setting can be a variable instead: curl ... | sudo LIMPET_SERVER=https://... LIMPET_TOKEN=... sh.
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
  case ${1#*://} in
    */* | *@* | *'?'* | *'#'* | *'%'*) return 1 ;;
    *) return 0 ;;
  esac
}

parse_flags() {
  server=${LIMPET_SERVER:-}
  token=${LIMPET_TOKEN:-}
  version=${LIMPET_VERSION:-$version}
  version=${version#v}
  case ${LIMPET_NO_DOCKER:-} in
    '' | 0 | false | no) ;;
    *) no_docker=1 ;;
  esac
  while [ $# -gt 0 ]; do
    case $1 in
      --help | -h) usage; exit 0 ;;
      --install-only) install_only=1; shift ;;
      --no-docker) no_docker=1; shift ;;
      --uninstall) uninstall=1; shift ;;
      --server | --token | --version)
        [ -n "${2:-}" ] || die "$1 needs a value"
        case $1 in
          --server) server=$2 ;;
          --token) token=$2 ;;
          --version)
            version=${2#v}
            [ -n "$version" ] || die "Bad --version: $2"
            ;;
        esac
        shift 2
        ;;
      *) die "Unknown option: $1 (see --help)" ;;
    esac
  done
  if [ -n "$server" ]; then
    server=${server%/}
    [ -n "$server" ] || die "--server needs a URL"
  fi
  [ -z "$version" ] || printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+.][0-9A-Za-z.-]+)?$' ||
    die "Bad --version: $version"
  case $token in
    *[!A-Za-z0-9_-]*) die "--token has characters an enrollment token never has; copy it again from the dashboard" ;;
  esac
}

check_host() {
  [ "$(id -u)" = 0 ] || die "This must run as root: use '| sudo sh -s -- …'"
  [ "$(uname -s)" = Linux ] || die "The agent supports Linux only"
  [ -d /run/systemd/system ] || die "This host doesn't run systemd, which this script needs. Use the agent container instead."
}

check_support() {
  case $(uname -m) in
    x86_64) asset=limpet-agent_linux_amd64 ;;
    aarch64 | arm64) asset=limpet-agent_linux_arm64 ;;
    *) die "Unsupported CPU architecture: $(uname -m) (amd64 and arm64 only)" ;;
  esac
  for _c in curl sha256sum useradd runuser; do
    command -v "$_c" >/dev/null 2>&1 || die "This script needs $_c"
  done
  grep -Eq '^ID(_LIKE)?=.*(debian|ubuntu)' /etc/os-release 2>/dev/null ||
    warn "This is not Debian or Ubuntu. The agent will run, but can't read this system's packages."
}

# resolve_settings: what the flags leave open comes from the existing install.
resolve_settings() {
  if [ -n "$install_only" ]; then
    [ -z "$token" ] || die "--install-only cannot be used with --token or LIMPET_TOKEN"
    if [ -e "$CREDENTIALS" ] || [ -L "$CREDENTIALS" ]; then
      die "--install-only requires a host without saved credentials"
    fi
  fi
  _saved_server=
  if [ -f "$ENV_FILE" ]; then
    _saved_server=$(sed -n 's/^LIMPET_SERVER_URL=//p' "$ENV_FILE" | tail -n 1)
  fi
  if [ -z "$server" ]; then
    server=$_saved_server
  elif [ -s "$CREDENTIALS" ] && [ -n "$_saved_server" ] && [ "$server" != "$_saved_server" ]; then
    die "Run sudo limpet logout before changing --server"
  fi
  if [ -n "$server" ]; then
    check_server "$server" || die "--server must look like https://host[:port]"
  elif [ -n "$token" ] || [ -s "$CREDENTIALS" ]; then
    die "--server or LIMPET_SERVER is required with an enrollment token or saved credentials"
  fi
  if paused && [ ! -s "$CREDENTIALS" ]; then
    die "The paused agent has no saved credentials; run sudo limpet up before enrolling again"
  fi
  if [ -s "$CREDENTIALS" ]; then
    if [ -n "$token" ]; then
      token=
      note "This host is already enrolled, so --token was not used." \
        "To enroll it again, e.g. after you revoked the agent or moved to a new platform: rm $CREDENTIALS, then run this command again."
    fi
  elif [ -z "$token" ]; then
    install_only=1
  fi
  ! opted_out || no_docker=1
}

opted_out() { grep -qx 'LIMPET_DOCKER_SOCKET=/nonexistent' "$ENV_FILE" 2>/dev/null; }

# The timeout is for a docker CLI whose daemon doesn't answer.
warn_container_agent() {
  timeout 10 docker ps --format '{{.Names}} {{.Image}}' 2>/dev/null | while read -r _name _image; do
    case $_image in
      *limpet-agent*)
        warn "The agent also runs here as container $_name. This host reports twice until you remove it:" "docker rm -f $_name"
        ;;
    esac
  done
}

fetch() { # fetch NAME: a release asset into $tmp_dir
  curl -fsSL "$RELEASE_URL/v$version/$1" -o "$tmp_dir/$1" ||
    die "Could not download $1 of limpet.sh $version. If it was just released, try again in a few minutes, or pass --version."
}

download() {
  tmp_dir=$(mktemp -d)
  step "Downloading limpet $version"
  fetch SHA256SUMS
  fetch "$asset"
  _want=$(awk -v f="$asset" '$2 == f { print $1 }' "$tmp_dir/SHA256SUMS")
  _got=$(sha256sum "$tmp_dir/$asset" | cut -d' ' -f1)
  [ "$_want" = "$_got" ] || die "Checksum mismatch for $asset $version; nothing was installed"
  success "Downloaded for linux/${asset##*_}"
  success "Checksum verified"

  if ! command -v cosign >/dev/null 2>&1; then
    skip "Signature not checked (cosign is not installed)"
    return
  fi
  _major=$(cosign version 2>&1 | sed -n 's/^GitVersion:[[:space:]]*v\([0-9][0-9]*\)\..*/\1/p')
  if [ "${_major:-0}" -lt 3 ]; then
    warn "Signature not checked: that needs cosign v3 or later."
    return
  fi
  step "Checking the signature"
  fetch SHA256SUMS.sigstore.json
  (cd "$tmp_dir" && cosign verify-blob --bundle SHA256SUMS.sigstore.json \
    --certificate-identity "https://github.com/pippinmole/limpet.sh/.github/workflows/release.yml@refs/tags/v$version" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS) >"$tmp_dir/cosign.log" 2>&1 || {
    clear_step
    cat "$tmp_dir/cosign.log" >&2
    die "The signature of limpet.sh $version could not be verified (see above); nothing was installed"
  }
  success "Signature verified"
}

write_env() {
  mkdir -p "$ETC"
  tmp_env=$(mktemp "$ETC/.agent.env.XXXXXX")
  _ours='LIMPET_HOST_ROOT|LIMPET_SERVER_URL|LIMPET_ENROLLMENT_TOKEN'
  [ -z "$no_docker" ] || _ours="$_ours|LIMPET_DOCKER_SOCKET"
  {
    echo "LIMPET_HOST_ROOT=/"
    [ -z "$server" ] || echo "LIMPET_SERVER_URL=$server"
    [ -z "$token" ] || echo "LIMPET_ENROLLMENT_TOKEN=$token"
    # Also the saved opt-out: see opted_out.
    [ -z "$no_docker" ] || echo "LIMPET_DOCKER_SOCKET=/nonexistent"
    if [ -f "$ENV_FILE" ]; then
      grep -Ev "^($_ours)=" "$ENV_FILE" || [ $? = 1 ] # 1: no other lines
    fi
  } >"$tmp_env"
  mv "$tmp_env" "$ENV_FILE"
  tmp_env=
}

drop_token() { sed -i '/^LIMPET_ENROLLMENT_TOKEN=/d' "$ENV_FILE"; }

write_unit() {
  _groups=
  docker_access=off
  if [ -z "$no_docker" ] && getent group docker >/dev/null; then
    docker_access=on
    _groups="
SupplementaryGroups=docker"
  fi
  tmp_unit=$(mktemp "$UNIT.XXXXXX")
  cat >"$tmp_unit" <<UNIT
[Unit]
Description=limpet.sh agent
Documentation=https://github.com/pippinmole/limpet.sh
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=$BIN
EnvironmentFile=$ENV_FILE
User=limpet-agent$_groups
RuntimeDirectory=limpet
RuntimeDirectoryMode=0755
StateDirectory=limpet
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

# show_access: said on every install, and on an upgrade that changes it.
show_access() {
  [ -z "$enrolled" ] || [ "$docker_access" != "$old_docker" ] || return 0
  echo
  heading "What the agent can access"
  if [ "$docker_access" = on ]; then
    text "  Docker  On, through the docker group: root-equivalent access to this host." \
      "          It only makes read calls. Turn this off with --no-docker."
  elif [ -n "$no_docker" ]; then
    text "  Docker  Off. To turn it on, delete the LIMPET_DOCKER_SOCKET line in" \
      "          $ENV_FILE and run this again."
  else
    text "  Docker  Off: this host has no docker group."
  fi
  text "  Host    Even without Docker, it can read any file and other processes' memory." \
    "          ${dim}https://docs.limpet.sh/docs/core/agent-security#what-it-can-reach$reset"
}

# service_log: the journal of the service's current run only, so lines from before a restart don't count.
service_log() {
  _inv=$(systemctl show -P InvocationID limpet-agent)
  [ -z "$_inv" ] || journalctl -q -o cat --no-pager _SYSTEMD_INVOCATION_ID="$_inv" 2>/dev/null
}

paused() { [ -e "$PAUSED" ] || [ -L "$PAUSED" ]; }

supports_pause() {
  runuser -u limpet-agent -- env -i "$1" --help 2>/dev/null | grep -Eqw 'down|pause'
}

supports_status() {
  runuser -u limpet-agent -- env -i "$1" --help 2>/dev/null | grep -qw status
}

# binary_version: of the installed binary, or nothing if it doesn't say. Old ones exit at the missing server check.
binary_version() {
  timeout 5 runuser -u limpet-agent -- env -i "$BIN" --version 2>/dev/null | sed -n 's/^limpet-agent \([^ ]*\) .*/\1/p'
}

waiting_for_setup() {
  timeout 5 env -i "$BIN" status --json 2>/dev/null | grep -Eq '"state"[[:space:]]*:[[:space:]]*"(unenrolled|unconfigured)"'
}

# Require five consecutive seconds of service activity. Check the current
# pause state, socket readiness or first snapshot as appropriate.
healthy() {
  _waited=0
  _up=0
  _limit=30
  _mode=${1:-}
  if paused; then
    _mode=paused
  elif [ "$_mode" = reporting ]; then
    _limit=60
  elif [ -z "$_mode" ] && [ ! -s "$CREDENTIALS" ] && supports_status "$BIN"; then
    _mode=unenrolled
  fi
  while [ "$_waited" -lt "$_limit" ] || [ "$_up" -gt 0 ]; do
    if [ "$_mode" = reporting ]; then
      report_error=$(service_log | grep -m 1 -e '\[local\] push failed' -e 'enrollment failed' || true)
      [ -z "$report_error" ] || return 1
    fi
    if systemctl is-active --quiet limpet-agent &&
      case $_mode in
        paused) [ -s "$CREDENTIALS" ] && paused && service_log | grep -q 'agent is paused' ;;
        unenrolled) waiting_for_setup ;;
        reporting) [ -s "$CREDENTIALS" ] && service_log | grep -q '\[local\] pushed snapshot' ;;
        *) [ -s "$CREDENTIALS" ] ;;
      esac; then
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
  ! systemctl is-active --quiet limpet-agent || was_active=1
  ! systemctl is-enabled --quiet limpet-agent 2>/dev/null || was_enabled=1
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

  if paused && ! supports_pause "$new_bin"; then
    die "Release $version does not support pause; choose a version that can keep the agent paused"
  fi
  if [ -n "$install_only" ] && ! supports_status "$new_bin"; then
    die "Release $version does not support --install-only; choose a version with the limpet CLI"
  fi

  if [ -z "$server" ] && ! runuser -u limpet-agent -- env -i "$new_bin" up --help 2>/dev/null | grep -q -- '--server'; then
    die "Release $version requires --server. Choose a release with interactive API setup"
  fi

  changing=1
  write_env
  write_unit
  systemctl daemon-reload
  systemctl enable --quiet limpet-agent
  mv "$new_bin" "$BIN"
  systemctl restart limpet-agent || true # healthy decides
  _health_mode=reporting
  if paused; then
    step "Waiting for the agent to start paused"
  elif [ -n "$install_only" ]; then
    _health_mode=unenrolled
    step "Starting the service"
  else
    step "Waiting for the agent's first report"
  fi
  if ! healthy "$_health_mode"; then
    [ -z "$report_error" ] || die "$version can't reach $server" "$report_error"
    clear_step
    journalctl -u limpet-agent -n 20 --no-pager >&2 || true
    if paused; then
      die "The agent $version did not start and confirm it was paused (log above)"
    fi
    if [ -n "$install_only" ]; then
      die "The agent $version did not become ready in the unenrolled state (log above)"
    fi
    die "The agent $version did not start, or did not report to $server within a minute (log above)"
  fi
  drop_token
  changing=
  install_cli
}

remove_cli() {
  if [ -L "$CLI" ] && [ "$(readlink "$CLI")" = "$BIN" ]; then
    rm -f "$CLI"
  fi
}

# Only change the link after a successful install, so rollback leaves it alone.
# Older binaries fall through to daemon mode on unknown flags. With an empty
# environment they exit at the missing server check, before collecting anything.
install_cli() {
  if ! runuser -u limpet-agent -- env -i "$BIN" --version 2>/dev/null | grep -q '^limpet-agent '; then
    remove_cli
    return 0
  fi
  if [ -L "$CLI" ] && [ "$(readlink "$CLI")" = "$BIN" ]; then
    return 0
  fi
  if ! ln -sT "$BIN" "$CLI" 2>/dev/null; then
    warn "Could not create $CLI, leaving existing paths unchanged. Use $BIN directly."
  fi
}

uninstall_agent() {
  if [ -f "$UNIT" ]; then
    systemctl disable --now --quiet limpet-agent
    rm -f "$UNIT"
    systemctl daemon-reload
  fi
  [ -z "$styled" ] || echo
  _opted_out=
  ! opted_out || _opted_out=1
  rm -rf "$BIN" "$BIN.old" "$BIN.new" "$UNIT.old" "$ETC"
  remove_cli
  success "The limpet.sh agent is removed"
  [ -z "$_opted_out" ] || note "Its saved --no-docker choice is gone too: pass --no-docker again if you reinstall."
  if [ -d "$STATE" ]; then
    next "Its credentials, and the SSH key your remote hosts trust, are still in $STATE. To delete them too:" \
      "rm -rf $STATE && userdel limpet-agent"
  fi
  [ -z "$styled" ] || echo
}

main() {
  export LC_ALL=C
  umask 077
  trap cleanup EXIT
  trap 'trap "" HUP INT TERM PIPE; exit 1' HUP INT TERM PIPE
  init_style
  parse_flags "$@"
  check_host
  if [ -n "$uninstall" ]; then
    uninstall_agent
    exit 0
  fi
  check_support
  resolve_settings
  resolve_version
  [ ! -s "$CREDENTIALS" ] || enrolled=1
  if [ -f "$UNIT" ]; then
    old_docker=off
    ! grep -qx SupplementaryGroups=docker "$UNIT" || old_docker=on
  fi
  _verb=Installing _change=$version _started=started
  if [ -e "$BIN" ]; then
    _started=restarted
    old_version=$(binary_version || true)
    if [ "$old_version" = "$version" ]; then
      _verb=Reinstalling
    elif [ -n "$old_version" ]; then
      _verb=Upgrading _change="$old_version → $version"
      [ "$(printf '%s\n' "$old_version" "$version" | sort -V | head -n 1)" = "$old_version" ] || _verb=Downgrading
    fi
  else
    splash
  fi
  echo
  heading "$_verb limpet $_change"
  echo
  warn_container_agent
  download

  # Nothing on the host has changed up to here.
  id limpet-agent >/dev/null 2>&1 ||
    useradd --system --no-create-home --home-dir "$STATE" --shell /usr/sbin/nologin limpet-agent
  install_agent
  success "Service $_started"
  [ "$_health_mode" != reporting ] || paused || success "Report accepted by $server"
  show_access
  echo
  if [ "$_health_mode" = unenrolled ] || paused; then
    success "${bold}limpet $version is installed$reset"
  else
    success "${bold}limpet $version is running$reset"
  fi
  if paused; then
    next "Reporting is paused. Resume it with:" "sudo limpet up"
  elif [ "$_health_mode" = unenrolled ]; then
    next "Connect this host:" "sudo limpet up"
  elif [ -z "$enrolled" ]; then
    next "Check on it any time:" "limpet status"
  fi
  [ -z "$styled" ] || echo
}

main "$@"
