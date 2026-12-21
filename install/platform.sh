#!/bin/sh
# Installs or upgrades the limpet.sh platform (dashboard, API, worker and
# Postgres) with Docker Compose. Re-running upgrades in place and keeps .env.
#
#   curl -fsSL https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install/platform.sh | sudo sh
#   ... | sudo LIMPET_URL=https://up.example.com LIMPET_API_URL=https://api.up.example.com sh
#
# Settings, as variables or flags (a flag wins): LIMPET_URL / --url (dashboard), LIMPET_API_URL / --api-url (what
# agents report to), LIMPET_DIR / --dir (default /opt/limpet), LIMPET_VERSION / --version X.Y.Z. --help lists them.
set -eu

RAW_URL=${LIMPET_RAW_URL:-https://raw.githubusercontent.com/pippinmole/limpet.sh}
VOLUME=limpet-sh_pgdata

dir=/opt/limpet
version= # empty: the latest release, see resolve_version
web_url=
api_url=
tmp_env=
tmp_compose=
tmp_pull=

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

cleanup() {
  clear_step
  show_cursor
  [ -z "$tmp_env" ] || rm -f "$tmp_env"
  [ -z "$tmp_compose" ] || rm -f "$tmp_compose"
  [ -z "$tmp_pull" ] || rm -rf "$tmp_pull"
}

usage() {
  cat <<USAGE
Usage: install/platform.sh [--url URL] [--api-url URL] [--dir DIR] [--version X.Y.Z]

  --url URL        LIMPET_URL      public URL of the dashboard, e.g. https://limpet.example.com
  --api-url URL    LIMPET_API_URL  public URL agents report to (default: derived from --url)
  --dir DIR        LIMPET_DIR      install directory (default: /opt/limpet)
  --version X.Y.Z  LIMPET_VERSION  release to install (default: the latest release)

Each setting can be a variable instead: curl ... | sudo LIMPET_URL=https://... sh. A flag wins over its variable.
USAGE
}

# normalize_url URL: drops one trailing slash, prints it, fails if it isn't http(s)://host[:port].
normalize_url() {
  _u=${1%/}
  case $_u in *[[:space:]]*) return 1 ;; esac # grep below checks line by line
  printf '%s\n' "$_u" | grep -Eq '^https?://[^[:space:]/]+$' || return 1
  printf '%s\n' "$_u"
}

# default_api_url URL: scheme://api.HOST, or scheme://HOST:8080 for IPs, localhost and hosts with a port.
default_api_url() {
  _scheme=${1%%://*}
  _host=${1#*://}
  case $_host in
    \[*\]) _name=$_host ;;
    *:*) _name=${_host%:*} ;;
    *) _name=$_host ;;
  esac
  if [ "$_name" != "$_host" ] || [ "$_name" = localhost ] || printf '%s\n' "$_name" | grep -Eq '^([0-9]+\.){3}[0-9]+$|^\['; then
    echo "$_scheme://$_name:8080"
  else
    echo "$_scheme://api.$_name"
  fi
}

have_tty() { (: </dev/tty) 2>/dev/null; }

# ask PROMPT DEFAULT: reads a valid URL from the terminal into $reply, re-asking on a bad one.
# stdin is the script itself under `curl | sh`, so this talks to /dev/tty.
ask() {
  while :; do
    printf '%s%s?%s %s%s: ' "${styled:+  }" "$accent" "$reset" "$1" "${2:+ ${dim}[$2]$reset}" >/dev/tty
    read -r reply </dev/tty || die "No answer on the terminal"
    reply=${reply:-$2}
    if reply=$(normalize_url "$reply"); then
      return 0
    fi
    printf '%sThat is not a URL like https://host[:port]. Try again.\n' "${styled:+    }" >/dev/tty
  done
}

env_get() { sed -n "s/^$1=//p" "$dir/.env" 2>/dev/null | tail -n 1; }
has_key() { [ -f "$dir/.env" ] && grep -q "^$1=" "$dir/.env"; }

# set_default KEY VALUE: appends to the new .env unless the key is already there.
set_default() {
  [ -n "$2" ] || die "Could not generate a value for $1"
  grep -q "^$1=" "$tmp_env" || printf '%s=%s\n' "$1" "$2" >>"$tmp_env"
}

parse_flags() {
  dir=${LIMPET_DIR:-$dir}
  version=${LIMPET_VERSION:-$version}
  version=${version#v}
  if [ -n "${LIMPET_URL:-}" ]; then
    web_url=$(normalize_url "$LIMPET_URL") || die "LIMPET_URL must look like https://host[:port], got: $LIMPET_URL"
  fi
  if [ -n "${LIMPET_API_URL:-}" ]; then
    api_url=$(normalize_url "$LIMPET_API_URL") || die "LIMPET_API_URL must look like https://host[:port], got: $LIMPET_API_URL"
  fi
  # docker compose prefers the shell's variables to .env: LIMPET_VERSION must come from .env only.
  unset LIMPET_DIR LIMPET_VERSION LIMPET_URL LIMPET_API_URL
  while [ $# -gt 0 ]; do
    case $1 in
      --help | -h) usage; exit 0 ;;
      --url | --api-url | --dir | --version)
        [ $# -ge 2 ] || die "$1 needs a value"
        case $1 in
          --url) web_url=$(normalize_url "$2") || die "--url must look like https://host[:port], got: $2" ;;
          --api-url) api_url=$(normalize_url "$2") || die "--api-url must look like https://host[:port], got: $2" ;;
          --dir) dir=$2 ;;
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
  [ -z "$version" ] || printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+.][0-9A-Za-z.-]+)?$' ||
    die "Bad --version: $version"
}

check_tools() {
  command -v docker >/dev/null 2>&1 || die "Docker is not installed. See https://docs.docker.com/engine/install/"
  docker info >/dev/null 2>&1 || die "Docker is installed but not running, or you lack permission to use it. Start it, or run this with sudo."
  docker compose version >/dev/null 2>&1 || die "The Docker Compose plugin is missing. See https://docs.docker.com/compose/install/linux/"
  command -v openssl >/dev/null 2>&1 || die "This script needs openssl to generate secrets"
  command -v curl >/dev/null 2>&1 || die "This script needs curl"
}

# resolve_urls: sets web_url and api_url, keeping any value already in .env.
resolve_urls() {
  for _k in PUBLIC_WEB_URL PUBLIC_API_URL; do
    if has_key "$_k"; then
      case $_k in PUBLIC_WEB_URL) _flag=$web_url ;; *) _flag=$api_url ;; esac
      [ -z "$_flag" ] || note "$_k is already set in $dir/.env; keeping it. To change it, edit that file and run this script again."
    fi
  done
  if has_key PUBLIC_WEB_URL; then
    web_url=$(env_get PUBLIC_WEB_URL)
  elif [ -z "$web_url" ]; then
    have_tty || die "--url or LIMPET_URL is required (the public URL of the dashboard); there is no terminal to ask on"
    ask "Public URL of the dashboard (e.g. https://limpet.example.com)" ""
    web_url=$reply
  fi
  if has_key PUBLIC_API_URL; then
    api_url=$(env_get PUBLIC_API_URL)
  elif [ -z "$api_url" ]; then
    api_url=$(default_api_url "$web_url")
    if have_tty; then
      ask "Public URL agents report to" "$api_url"
      api_url=$reply
    fi
  fi
}

# write_env: the new .env, as $tmp_env.
write_env() {
  umask 077
  tmp_env=$(mktemp "$dir/.env.XXXXXX")
  if [ -f "$dir/.env" ]; then
    # LIMPET_VERSION is the one key a re-run replaces.
    sed "s/^LIMPET_VERSION=.*/LIMPET_VERSION=$version/" "$dir/.env" >"$tmp_env"
    [ -z "$(tail -c 1 "$tmp_env")" ] || echo >>"$tmp_env"
  fi
  set_default LIMPET_VERSION "$version"
  set_default POSTGRES_PASSWORD "$(openssl rand -hex 24)"
  set_default BETTER_AUTH_SECRET "$(openssl rand -base64 32)"
  set_default LIMPET_INTERNAL_RENDER_SECRET "$(openssl rand -base64 32)"
  set_default PUBLIC_WEB_URL "$web_url"
  set_default PUBLIC_API_URL "$api_url"
}

# Retry only the two public images without saved credentials. Keep the same daemon even
# when the user's active context is selected in config.json.
pull_public_images() {
  _context=$(docker context show)
  if [ "$_context" != default ]; then
    _config=$(cd "${DOCKER_CONFIG:-$HOME/.docker}" && pwd)
    ln -s "$_config/contexts" "$tmp_pull/contexts"
    export DOCKER_CONTEXT="$_context"
  fi
  # An explicit auths entry prevents Docker from auto-detecting a credential store.
  echo '{"auths":{"ghcr.io":{}}}' >"$tmp_pull/config.json"
  for _image in server web; do
    docker --config "$tmp_pull" pull "ghcr.io/pippinmole/limpet-$_image:$version" ||
      die "Anonymous pull of limpet-$_image:$version failed. Check access to ghcr.io. Nothing was changed."
  done
}

# pull_images: with the new files, before they replace the old ones, so that a release whose images can't be
# downloaded changes nothing. -f turns off Compose's own lookup of the override file, and the services added there may
# have images that only exist once built.
pull_images() {
  set -- --env-file "$tmp_env" -f "$tmp_compose"
  [ ! -f "$dir/docker-compose.override.yml" ] || set -- "$@" -f "$dir/docker-compose.override.yml"
  tmp_pull=$(mktemp -d "$dir/.pull.XXXXXX")
  # Stream progress and retain the exit status across the POSIX shell pipeline.
  (docker compose "$@" pull --ignore-buildable && touch "$tmp_pull/ok") 2>&1 | tee "$tmp_pull/log" >&2
  [ ! -f "$tmp_pull/ok" ] || return 0
  if grep -Eiq 'ghcr\.io/(v2/)?pippinmole/limpet-(server|web)[:/ ].*(denied|unauthorized|forbidden|HTTP 401|HTTP 403)' "$tmp_pull/log"; then
    warn "GHCR rejected the pull. Retrying the public limpet.sh images anonymously."
    (pull_public_images)
    # Finish interrupted downloads with the original credentials, including overrides.
    docker compose "$@" pull --ignore-buildable --policy missing ||
      die "Could not download the remaining images for limpet.sh $version (see above); nothing was changed."
    return 0
  fi
  die "Could not download the images of limpet.sh $version (see above); nothing was changed. If it was just released, try again in a few minutes, or pass --version."
}

install_files() {
  _new=$(sha256sum "$tmp_compose" | cut -d' ' -f1)
  if [ -f "$dir/docker-compose.yml" ]; then
    _cur=$(sha256sum "$dir/docker-compose.yml" | cut -d' ' -f1)
    _prev=$(cat "$dir/.docker-compose.sha256" 2>/dev/null || true)
    if [ "$_cur" != "$_prev" ] && [ "$_cur" != "$_new" ]; then
      cp "$dir/docker-compose.yml" "$dir/docker-compose.yml.bak"
      note "docker-compose.yml was edited; your copy is saved as $dir/docker-compose.yml.bak." \
        "Put changes in docker-compose.override.yml instead, which upgrades leave alone."
    fi
  fi
  chmod 644 "$tmp_compose"
  mv "$tmp_env" "$dir/.env"
  mv "$tmp_compose" "$dir/docker-compose.yml"
  echo "$_new" >"$dir/.docker-compose.sha256"
}

main() {
  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  init_style
  parse_flags "$@"
  mkdir -p "$dir" 2>/dev/null || die "Cannot create $dir. Run with '| sudo sh', or pass --dir to a directory you own."
  [ -w "$dir" ] || die "Cannot write to $dir. Run with '| sudo sh', or pass --dir to a directory you own."
  check_tools

  if [ ! -f "$dir/.env" ] && docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    die "A previous install's database (Docker volume $VOLUME) exists, but $dir/.env does not. A new .env would not match its password. Restore the old .env into $dir, or pass --dir to the directory that holds it."
  fi
  resolve_version

  if [ -f "$dir/.env" ]; then
    _old=$(env_get LIMPET_VERSION)
    echo
    if [ -z "$_old" ] || [ "$_old" = "$version" ]; then
      heading "Reinstalling the limpet.sh platform $version"
    else
      heading "Updating the limpet.sh platform $_old → $version"
    fi
  else
    splash
    echo
    heading "Installing the limpet.sh platform $version"
  fi
  echo

  step "Downloading the release"
  tmp_compose=$(mktemp "$dir/.docker-compose.XXXXXX")
  curl -fsSL "$RAW_URL/v$version/deploy/docker-compose.yml" -o "$tmp_compose" ||
    die "Could not download limpet.sh $version. If it was just released, try again in a few minutes, or pass --version."
  success "Release $version found"

  resolve_urls
  write_env
  pull_images
  success "Images downloaded"
  install_files
  success "Settings saved in $dir/.env"

  (cd "$dir" && docker compose up -d)
  success "Services started"
  echo
  success "${bold}limpet.sh $version is running$reset"
  echo
  heading "Point your reverse proxy at it"
  text "  Dashboard  $(env_get PUBLIC_WEB_URL) → port 3000" \
    "  API        $(env_get PUBLIC_API_URL) → port 8080"
  echo
  text "Next, open the dashboard and sign up, then go to Limpets → Install a limpet."
  [ -z "$styled" ] || echo
}

main "$@"
