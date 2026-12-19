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

DEFAULT_VERSION="0.3.1"
RAW_URL=${LIMPET_RAW_URL:-https://raw.githubusercontent.com/pippinmole/limpet.sh}
VOLUME=limpet-sh_pgdata

dir=/opt/limpet
version=$DEFAULT_VERSION
web_url=
api_url=
tmp_env=
tmp_compose=
tmp_pull=

die() {
  echo "error: $*" >&2
  exit 1
}

cleanup() {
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
  --version X.Y.Z  LIMPET_VERSION  release to install (default: $DEFAULT_VERSION)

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
    printf '%s' "$1${2:+ [$2]}: " >/dev/tty
    read -r reply </dev/tty || die "no answer on the terminal"
    reply=${reply:-$2}
    if reply=$(normalize_url "$reply"); then
      return 0
    fi
    echo "That is not a URL like https://host[:port]. Try again." >/dev/tty
  done
}

env_get() { sed -n "s/^$1=//p" "$dir/.env" 2>/dev/null | tail -n 1; }
has_key() { [ -f "$dir/.env" ] && grep -q "^$1=" "$dir/.env"; }

# set_default KEY VALUE: appends to the new .env unless the key is already there.
set_default() {
  [ -n "$2" ] || die "could not generate a value for $1"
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
          --version) version=${2#v} ;;
        esac
        shift 2
        ;;
      *) die "unknown option: $1 (see --help)" ;;
    esac
  done
  printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+.][0-9A-Za-z.-]+)?$' || die "bad --version: $version"
}

check_tools() {
  command -v docker >/dev/null 2>&1 || die "Docker is not installed. See https://docs.docker.com/engine/install/"
  docker info >/dev/null 2>&1 || die "Docker is installed but not running, or you lack permission to use it. Start it, or run this with sudo."
  docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is missing. See https://docs.docker.com/compose/install/linux/"
  command -v openssl >/dev/null 2>&1 || die "openssl is required to generate secrets"
  command -v curl >/dev/null 2>&1 || die "curl is required"
}

# resolve_urls: sets web_url and api_url, keeping any value already in .env.
resolve_urls() {
  for _k in PUBLIC_WEB_URL PUBLIC_API_URL; do
    if has_key "$_k"; then
      case $_k in PUBLIC_WEB_URL) _flag=$web_url ;; *) _flag=$api_url ;; esac
      [ -z "$_flag" ] || echo "note: $_k is already set in $dir/.env; keeping it. To change it, edit that file and run this script again." >&2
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
      die "anonymous pull of limpet-$_image:$version failed. Check access to ghcr.io. Nothing was changed."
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
    echo "GHCR rejected the pull. Retrying the public limpet.sh images anonymously." >&2
    (pull_public_images)
    # Finish interrupted downloads with the original credentials, including overrides.
    docker compose "$@" pull --ignore-buildable --policy missing ||
      die "could not download the remaining images for limpet.sh $version (see above); nothing was changed."
    return 0
  fi
  die "could not download the images of limpet.sh $version (see above); nothing was changed. If it was just released, try again in a few minutes, or pass --version."
}

install_files() {
  _new=$(sha256sum "$tmp_compose" | cut -d' ' -f1)
  if [ -f "$dir/docker-compose.yml" ]; then
    _cur=$(sha256sum "$dir/docker-compose.yml" | cut -d' ' -f1)
    _prev=$(cat "$dir/.docker-compose.sha256" 2>/dev/null || true)
    if [ "$_cur" != "$_prev" ] && [ "$_cur" != "$_new" ]; then
      cp "$dir/docker-compose.yml" "$dir/docker-compose.yml.bak"
      echo "note: docker-compose.yml was edited; your copy is saved as $dir/docker-compose.yml.bak." >&2
      echo "      Put changes in docker-compose.override.yml instead, which upgrades leave alone." >&2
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
  parse_flags "$@"
  mkdir -p "$dir" 2>/dev/null || die "cannot create $dir. Run with '| sudo sh', or pass --dir to a directory you own."
  [ -w "$dir" ] || die "cannot write to $dir. Run with '| sudo sh', or pass --dir to a directory you own."
  check_tools

  if [ ! -f "$dir/.env" ] && docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    die "a previous install's database (Docker volume $VOLUME) exists, but $dir/.env does not. A new .env would not match its password. Restore the old .env into $dir, or pass --dir to the directory that holds it."
  fi

  tmp_compose=$(mktemp "$dir/.docker-compose.XXXXXX")
  curl -fsSL "$RAW_URL/v$version/deploy/docker-compose.yml" -o "$tmp_compose" ||
    die "could not download limpet.sh $version. If it was just released, try again in a few minutes, or pass --version."

  resolve_urls
  write_env
  pull_images
  install_files

  (cd "$dir" && docker compose up -d)
  echo
  echo "limpet.sh $version is running. Dashboard: $(env_get PUBLIC_WEB_URL)"
  echo "Point your reverse proxy at it: $(env_get PUBLIC_WEB_URL) -> port 3000, $(env_get PUBLIC_API_URL) -> port 8080."
  echo "Next: open the dashboard, sign up, then go to Limpets > Install a limpet."
}

main "$@"
