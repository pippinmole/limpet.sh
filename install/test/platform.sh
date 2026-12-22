#!/usr/bin/env bash
# Tests install/platform.sh against a file:// release tree, a stub docker and a
# curl that answers for GitHub's releases/latest page, with no controlling
# terminal (as under `curl | sh` in CI).
#
#   install/test/platform.sh
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
script=$root/install/platform.sh
default_version=1.2.3 # what the stub curl says is the latest release
dash=$(command -v dash)
setsid=$(command -v setsid)
top=$(mktemp -d)
trap 'rm -rf "$top"' EXIT

# The tools the script needs, linked into one directory so a case can drop
# docker (or put a stub in front of it) by controlling PATH completely.
mkdir "$top/tools"
for t in sh cat grep sed tail wc find mkdir mktemp mv cp rm chmod sha256sum openssl curl cut tee touch ln; do
  p=$(command -v "$t") && ln -s "$p" "$top/tools/$t"
done

fails=0
n=0
work=
fail() { echo "  FAIL: $*"; fails=$((fails + 1)); }
check() { # check <description> <command...>
  local d=$1
  shift
  "$@" || fail "$d"
}

# setup <volume-exists: 0|1> [compose-plugin: 1|0] [with-docker: 1|0]
# $work/latest is where releases/latest redirects to; without that file, GitHub can't be reached.
# While $work/pull-fails exists, `docker compose pull` fails, as before a release's images are published.
setup() {
  n=$((n + 1))
  work=$top/case$n
  mkdir -p "$work/stub" "$work/rel/v$default_version/deploy" "$work/rel/v9.9.9/deploy"
  printf 'name: limpet-sh\nservices: {}\n' >"$work/rel/v$default_version/deploy/docker-compose.yml"
  printf 'name: limpet-sh\nservices: {}\n# 9.9.9\n' >"$work/rel/v9.9.9/deploy/docker-compose.yml"
  : >"$work/log"
  latest_is "tag/v$default_version"
  cat >"$work/stub/curl" <<STUB
#!/bin/sh
case "\$*" in
  *" https://github.com/pippinmole/limpet.sh/releases/latest")
    echo latest >>"$work/log"
    cat "$work/latest" 2>/dev/null || exit 22 ;;
  *) exec "$top/tools/curl" "\$@" ;;
esac
STUB
  chmod +x "$work/stub/curl"
  if [ "${3:-1}" = 1 ]; then
    cat >"$work/stub/docker" <<STUB
#!/bin/sh
echo "\$*" >>"$work/log"
case "\$*" in
  "volume inspect "*) [ "$1" = 1 ] ;;
  "compose version") [ "${2:-1}" = 1 ] ;;
  "compose up "*) export -p >"$work/compose-env" ;;
  "context show") echo test-context ;;
  "--config "*)
    [ -f "\$2/config.json" ] && [ -L "\$2/contexts" ] &&
      [ "\$DOCKER_CONTEXT" = test-context ] && [ ! -e "$work/anonymous-fails" ] ;;
  "compose "*" pull "*"--policy missing")
    [ "\$DOCKER_CONFIG" = "$work/docker" ] && [ ! -e "$work/remaining-fails" ] ;;
  "compose "*" pull "*)
    if [ -f "$work/denied" ]; then
      cat "$work/denied" >&2
      exit 1
    fi
    [ ! -e "$work/pull-fails" ] ;;
  *) exit 0 ;;
esac
STUB
    chmod +x "$work/stub/docker"
  fi
}

latest_is() { printf %s "https://github.com/pippinmole/limpet.sh/releases/$1" >"$work/latest"; }

# run <args...>: sets $err and $rc. $as is put in front, to run it as another user.
as=()
run() {
  PATH="$work/stub:$top/tools" LIMPET_RAW_URL="file://$work/rel" \
    "${as[@]}" "$setsid" -w "$dash" "$script" --dir "$work/up" "$@" </dev/null >"$work/out" 2>"$work/err"
  rc=$?

  err=$(cat "$work/err")
}

# Greps that must NOT match.
lacks() { ! grep -q "$@"; }
# True if every line of $1 is in $2 or matches $3.
only_diff() { ! grep -vxFf "$2" "$1" | grep -v "$3" >/dev/null; }
env_val() { sed -n "s/^$1=//p" "$work/up/.env"; }
mode() { stat -c %a "$1"; }

# Each script is downloaded alone, so they can't share a file.
case_same_blocks() {
  local name block
  for name in 'erminal output' 'atest release'; do
    block="/^# --- [TL]$name/,/^# --- End of [tl]$name/p"
    sed -n "$block" "$root/install/agent.sh" >"$top/agent.block"
    sed -n "$block" "$script" >"$top/platform.block"
    check "$name: the block is there" [ -s "$top/agent.block" ]
    check "$name: same block in agent.sh and platform.sh" diff "$top/agent.block" "$top/platform.block"
  done
}

case_fresh_install() {
  setup 0
  run --url https://up.example.com
  check "exit 0 (rc=$rc: $err)" [ "$rc" = 0 ]
  check ".env mode 600" [ "$(mode "$work/up/.env")" = 600 ]
  check "postgres password is 48 hex" grep -Eq '^POSTGRES_PASSWORD=[0-9a-f]{48}$' "$work/up/.env"
  a=$(env_val BETTER_AUTH_SECRET)
  b=$(env_val LIMPET_INTERNAL_RENDER_SECRET)
  check "auth secret 44 chars" [ "${#a}" = 44 ]
  check "render secret 44 chars" [ "${#b}" = 44 ]
  check "secrets differ" [ "$a" != "$b" ]
  check "LIMPET_VERSION is the latest release" [ "$(env_val LIMPET_VERSION)" = "$default_version" ]
  check "compose up -d ran" grep -q '^compose up -d' "$work/log"
  check "compose file installed" [ -f "$work/up/docker-compose.yml" ]
  for s in "$(env_val POSTGRES_PASSWORD)" "$a" "$b"; do
    check "no secret in output" lacks -F -e "$s" "$work/out" "$work/err"
  done
  check "says where the dashboard is" grep -q 'Dashboard  https://up.example.com → port 3000' "$work/out"
  check "no colors without a terminal" lacks "$(printf '\033')" "$work/out" "$work/err"
  check "no temp files left" [ "$(find "$work/up" -type f | wc -l)" = 3 ]
}

case_api_url_default() {
  setup 0
  run --url https://up.example.com
  check "hostname gets api. prefix" [ "$(env_val PUBLIC_API_URL)" = https://api.up.example.com ]
  setup 0
  run --url http://10.0.0.5:3000
  check "ip:port gets :8080" [ "$(env_val PUBLIC_API_URL)" = http://10.0.0.5:8080 ]
  setup 0
  run --url http://localhost:3000/
  check "localhost gets :8080, trailing slash dropped" [ "$(env_val PUBLIC_API_URL)" = http://localhost:8080 ]
  check "web url normalized" [ "$(env_val PUBLIC_WEB_URL)" = http://localhost:3000 ]
  setup 0
  run --url https://up.example.com --api-url https://x.example.com/
  check "--api-url wins" [ "$(env_val PUBLIC_API_URL)" = https://x.example.com ]
}

case_rerun_keeps_env() {
  setup 0
  run --url https://up.example.com
  cp "$work/up/.env" "$work/env.1"
  run
  check "same-version re-run leaves .env byte-identical" cmp -s "$work/env.1" "$work/up/.env"
  run --version 9.9.9 --url https://other.example
  check "exit 0 (rc=$rc: $err)" [ "$rc" = 0 ]
  check "only LIMPET_VERSION changed" only_diff "$work/up/.env" "$work/env.1" ^LIMPET_VERSION=
  check "no line lost" only_diff "$work/env.1" "$work/up/.env" ^LIMPET_VERSION=
  check "version is 9.9.9" [ "$(env_val LIMPET_VERSION)" = 9.9.9 ]
  check "says the url is kept" grep -q PUBLIC_WEB_URL "$work/out" "$work/err"
  check "new compose installed" grep -q '# 9.9.9' "$work/up/docker-compose.yml"
}

case_rerun_adds_missing_key() {
  setup 0
  run --url https://up.example.com
  sed -i '/^LIMPET_INTERNAL_RENDER_SECRET=/d' "$work/up/.env"
  cp "$work/up/.env" "$work/env.1"
  run
  check "exit 0 (rc=$rc: $err)" [ "$rc" = 0 ]
  check "key is back" grep -Eq '^LIMPET_INTERNAL_RENDER_SECRET=.{44}$' "$work/up/.env"
  check "other lines unchanged" only_diff "$work/up/.env" "$work/env.1" ^LIMPET_INTERNAL_RENDER_SECRET=
}

case_edited_compose_saved() {
  setup 0
  run --url https://up.example.com
  echo '# local edit' >>"$work/up/docker-compose.yml"
  run
  check "exit 0 (rc=$rc: $err)" [ "$rc" = 0 ]
  check "backup has the edit" grep -q '# local edit' "$work/up/docker-compose.yml.bak"
  check "output mentions the override file" grep -q docker-compose.override.yml "$work/out" "$work/err"
  check "compose file restored to release" lacks "# local edit" "$work/up/docker-compose.yml"
  rm "$work/up/docker-compose.yml.bak"
  run
  check "no backup when unedited" [ ! -e "$work/up/docker-compose.yml.bak" ]
}

case_orphan_volume_stops() {
  setup 1
  run --url https://up.example.com
  check "exit 1" [ "$rc" = 1 ]
  check "no .env" [ ! -e "$work/up/.env" ]
  check "no compose up" lacks "^compose up" "$work/log"
  check "mentions the volume" grep -q limpet-sh_pgdata "$work/err"
}

case_needs_url_without_tty() {
  setup 0
  run
  check "exit 1" [ "$rc" = 1 ]
  check "stderr names --url" grep -q -e '--url' "$work/err"
  check "no .env" [ ! -e "$work/up/.env" ]
}

case_rejects_bad_url() {
  setup 0
  run --url up.example.com
  check "scheme-less url rejected" [ "$rc" = 1 ]
  run --url 'https://a b'
  check "url with space rejected" [ "$rc" = 1 ]
  run --url $'https://up.example.com\nhttps://b.example.com'
  check "two-line url rejected" [ "$rc" = 1 ]
  run --url https://up.example.com --api-url nope
  check "bad --api-url rejected" [ "$rc" = 1 ]
  check "no .env" [ ! -e "$work/up/.env" ]
}

case_no_docker() {
  setup 0 1 0
  run --url https://up.example.com
  check "exit 1" [ "$rc" = 1 ]
  check "names Docker" grep -qi docker "$work/err"
}

case_no_compose() {
  setup 0 0
  run --url https://up.example.com
  check "exit 1" [ "$rc" = 1 ]
  check "names the Compose plugin" grep -qi compose "$work/err"
}

case_unpublished_version() {
  setup 0
  run --url https://up.example.com
  cp -R "$work/up" "$work/before"
  run --version 8.8.8
  check "exit 1" [ "$rc" = 1 ]
  check "stderr names the version" grep -q 8.8.8 "$work/err"
  check "files unchanged" diff -r "$work/before" "$work/up"
}

# As when a release is published between two runs.
case_latest_version() {
  setup 0
  run --url https://up.example.com
  latest_is tag/v9.9.9
  run
  check "exit 0 (rc=$rc: $err)" [ "$rc" = 0 ]
  check "upgraded to the latest" [ "$(env_val LIMPET_VERSION)" = 9.9.9 ]
  check "compose file of that release" grep -q '# 9.9.9' "$work/up/docker-compose.yml"
  : >"$work/log"
  run --version "$default_version"
  check "--version wins" [ "$(env_val LIMPET_VERSION)" = "$default_version" ]
  check "--version doesn't ask GitHub" lacks '^latest$' "$work/log"
  run --help
  check "--help says what the default is" grep -q 'default: the latest release' "$work/out"
}

# Unreachable, no release at all, a pre-release, and a tag that isn't a version.
case_latest_version_unknown() {
  local to
  setup 0
  run --url https://up.example.com
  cp -R "$work/up" "$work/before"
  for to in '' /releases tag/v2.0.0-rc.1 tag/nightly 'tag/v1.2.3/../x'; do
    : >"$work/log"
    if [ -n "$to" ]; then latest_is "$to"; else rm "$work/latest"; fi
    run
    check "'$to': exit 1" [ "$rc" = 1 ]
    check "'$to': suggests --version" grep -q 'error: Could not find the latest .*--version' "$work/err"
    check "'$to': files unchanged" diff -r "$work/before" "$work/up"
    check "'$to': no compose up" lacks '^compose up' "$work/log"
  done
  rm "$work/latest"
  run --version 9.9.9
  check "--version still works (rc=$rc: $err)" [ "$rc" = 0 ]
}

# The tag is there, its images aren't (yet).
case_unpublished_images() {
  setup 0
  : >"$work/pull-fails"
  run --url https://up.example.com
  check "first install: exit 1" [ "$rc" = 1 ]
  check "first install: stderr names the version" grep -q "error: .*$default_version" "$work/err"
  check "first install: no files" [ "$(find "$work/up" -type f | wc -l)" = 0 ]
  rm "$work/pull-fails"
  run --url https://up.example.com
  echo '# local edit' >>"$work/up/docker-compose.yml"
  cp -R "$work/up" "$work/before"
  : >"$work/pull-fails"
  : >"$work/log"
  run --version 9.9.9
  check "upgrade: exit 1" [ "$rc" = 1 ]
  check "upgrade: stderr names the version" grep -q 'error: .*9\.9\.9' "$work/err"
  check "upgrade: files unchanged" diff -r "$work/before" "$work/up"
  check "upgrade: no compose up" lacks "^compose up" "$work/log"
}

case_ghcr_retry() {
  for image in server web; do
    setup 0
    mkdir -p "$work/docker/contexts" "$work/up"
    echo 'services: {}' >"$work/up/docker-compose.override.yml"
    echo 'saved credentials' >"$work/docker/config.json"
    echo "Head https://ghcr.io/v2/pippinmole/limpet-$image/manifests/$default_version: denied: denied" >"$work/denied"
    DOCKER_CONFIG="$work/docker" run --url https://up.example.com
    check "exit 0 (rc=$rc: $err)" [ "$rc" = 0 ]
    for name in server web; do
      check "anonymous $name pull" grep -q "^--config .* pull ghcr.io/pippinmole/limpet-$name:$default_version$" "$work/log"
    done
    check "finish interrupted pulls" grep -q 'override.yml pull --ignore-buildable --policy missing' "$work/log"
    check "credentials unchanged" grep -qx 'saved credentials' "$work/docker/config.json"
    check "compose up ran" grep -q '^compose up' "$work/log"
    check "temporary config removed" [ -z "$(find "$work/up" -name '.pull.*')" ]
  done
}

case_ghcr_retry_failure() {
  setup 0
  mkdir -p "$work/docker/contexts"
  run --url https://up.example.com
  cp -R "$work/up" "$work/before"
  for failure in anonymous remaining; do
    : >"$work/log"
    : >"$work/$failure-fails"
    echo 'ghcr.io/pippinmole/limpet-web:9.9.9: unauthorized' >"$work/denied"
    DOCKER_CONFIG="$work/docker" run --version 9.9.9
    check "$failure pull failed" [ "$rc" = 1 ]
    check "attempted retry" grep -q '^--config ' "$work/log"
    check "upgrade untouched" diff -r "$work/before" "$work/up"
    check "no compose up" lacks '^compose up' "$work/log"
    rm "$work/$failure-fails"
  done
  : >"$work/log"
  echo 'ghcr.io/other/private: denied' >"$work/denied"
  run
  check "unrelated denial fails" [ "$rc" = 1 ]
  check "no anonymous retry" lacks '^--config ' "$work/log"
}

case_pull_uses_override() {
  setup 0
  run --url https://up.example.com
  check "no override file" lacks -e 'override.* pull ' "$work/log"
  echo 'services: {}' >"$work/up/docker-compose.override.yml"
  run
  check "exit 0 (rc=$rc: $err)" [ "$rc" = 0 ]
  check "the override file is used" grep -q -e "-f $work/up/docker-compose.override.yml pull " "$work/log"
}

case_version_flag() {
  setup 0
  run --url https://up.example.com --version "v$default_version"
  check "leading v accepted (rc=$rc: $err)" [ "$rc" = 0 ]
  check "saved without the v" [ "$(env_val LIMPET_VERSION)" = "$default_version" ]
  setup 0
  for v in latest 1.2 1.2.x '1.2.3/../x' v ''; do
    run --url https://up.example.com --version "$v"
    check "$v: exit 1" [ "$rc" = 1 ]
    check "$v: names --version" grep -q 'error: .*--version' "$work/err"
  done
  check "no .env" [ ! -e "$work/up/.env" ]
}

# Settings as variables, as in `curl ... | sudo LIMPET_URL=... sh`; a flag wins over its variable.
case_env_vars() {
  setup 0
  LIMPET_URL=https://up.example.com/ LIMPET_API_URL=https://x.example.com LIMPET_VERSION=v9.9.9 run
  check "exit 0 (rc=$rc: $err)" [ "$rc" = 0 ]
  check "LIMPET_URL used" [ "$(env_val PUBLIC_WEB_URL)" = https://up.example.com ]
  check "LIMPET_API_URL used" [ "$(env_val PUBLIC_API_URL)" = https://x.example.com ]
  check "LIMPET_VERSION used" [ "$(env_val LIMPET_VERSION)" = 9.9.9 ]
  check "compose doesn't get the variables" lacks -E "LIMPET_(URL|API_URL|VERSION|DIR)=" "$work/compose-env"
  setup 0
  LIMPET_URL=https://env.example.com LIMPET_VERSION=9.9.9 run --url https://flag.example.com --version "$default_version"
  check "--url wins" [ "$(env_val PUBLIC_WEB_URL)" = https://flag.example.com ]
  check "--version wins" [ "$(env_val LIMPET_VERSION)" = "$default_version" ]
  setup 0
  LIMPET_URL=up.example.com run
  check "bad LIMPET_URL: exit 1" [ "$rc" = 1 ]
  check "bad LIMPET_URL: named" grep -q 'error: LIMPET_URL' "$work/err"
  LIMPET_VERSION=latest run --url https://up.example.com
  check "bad LIMPET_VERSION: exit 1" [ "$rc" = 1 ]
  check "no .env" [ ! -e "$work/up/.env" ]
}

case_unwritable_dir() {
  setup 0
  mkdir -m 555 "$work/up"
  if [ "$(id -u)" = 0 ]; then # root can write anywhere
    chmod 755 "$top"
    as=("$(command -v setpriv)" --reuid=65534 --regid=65534 --clear-groups)
  fi
  run --url https://up.example.com
  as=()
  check "exit 1" [ "$rc" = 1 ]
  check "says what to do" grep -q 'error: .*sudo sh.*--dir' "$work/err"
}

for c in $(declare -F | sed -n 's/^declare -f case_//p'); do
  echo "== $c"
  before=$fails
  "case_$c"
  [ "$fails" = "$before" ] && echo "ok $c"
done

[ "$fails" = 0 ] && echo "platform install tests: PASS" || echo "platform install tests: FAIL ($fails)"
[ "$fails" = 0 ]
