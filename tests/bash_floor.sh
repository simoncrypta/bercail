#!/bin/sh
# Runs bercail's entry points under a real bash older than 4.4 (macOS's
# /bin/bash is 3.2): each must run again under bercail's own bash, or say how
# to get one. release.yml runs it on a Mac with /bin/bash and the unpacked
# release. On Linux, use a tree with libexec/bercail.mjs built from src/main.ts;
# uname says Darwin and the Bash bundled for the test is the Bash on PATH.
#   sh tests/bash_floor.sh OLD_BASH [BERCAIL_ROOT]   (root: this checkout)
set -eu

old="${1:?usage: sh tests/bash_floor.sh OLD_BASH [BERCAIL_ROOT]}"
root="$(cd "${2:-$(dirname "$0")/..}" && pwd)"
# shellcheck source=tests/tool_path.sh
. "$(dirname "$0")/tool_path.sh"
version="$(BASH_ENV='' "$old" -c 'echo "$BASH_VERSION"')"
# shellcheck disable=SC2016 # expanded by $old
if BASH_ENV='' "$old" -c '[ $((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1])) -ge 404 ]'; then
  printf 'tests/bash_floor.sh: %s is bash %s, not older than 4.4; give it one that is\n' "$old" "$version" >&2
  exit 2
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Not in a checkout: handoff-spawn --info reads the one it runs in.
cd "$tmp"
mkdir "$tmp/bin" "$tmp/release"
# Linux also has a newer system Bash: children must not escape to it.
ln -s "$old" "$tmp/bin/bash"
# jq alone from where it is (Homebrew's on a Mac): its folder may hold a newer
# bash. Its mise fails any call, whatever /usr/bin holds.
tool_path "$tmp/bin" jq mise || exit 2
# The portable archive uses node; expose only that executable, not its folder.
if command -v node >/dev/null 2>&1; then
  tool_path "$tmp/bin" node || exit 2
fi
# Client install exercises the real deploy, not external apps or package managers.
for tool in hc herdr-app; do
  printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/$tool"
  chmod +x "$tmp/bin/$tool"
done
for tool in brew sudo pi tuicr; do
  printf '#!/bin/sh\necho "unexpected %s" >&2\nexit 7\n' "$tool" >"$tmp/bin/$tool"
  chmod +x "$tmp/bin/$tool"
done
# A curl that logs, and serves only the release archive below: nothing reaches
# the network, and an ordinary call must not reach it at all.
cat >"$tmp/bin/curl" <<EOF
#!/bin/sh
echo "\$*" >>"$tmp/curl.log"
out="" url=""
while [ \$# -gt 0 ]; do
  case "\$1" in
    -o) out="\$2"; shift ;;
    -*) ;;
    *) url="\$1" ;;
  esac
  shift
done
[ "\$url" = "file://$tmp/release.tar.gz" ] && [ -n "\$out" ] || exit 7
cp "$tmp/release.tar.gz" "\$out"
EOF
chmod +x "$tmp/bin/curl"
# The release tree, as a curl install downloads it: under one top folder.
tree="$tmp/release/bercail"
mkdir "$tree"
for entry in install.sh bin lib config skills bstack libexec bercail; do
  [ ! -e "$root/$entry" ] || cp -R "$root/$entry" "$tree/"
done
if [ "$(uname -s)" != Darwin ]; then
  printf '#!/bin/sh\ncase "$1" in -m) echo arm64 ;; *) echo Darwin ;; esac\n' >"$tmp/bin/uname"
  chmod +x "$tmp/bin/uname"
  mkdir -p "$tree/libexec/bash/darwin-arm64/bin"
  cp "$(command -v bash)" "$tree/libexec/bash/darwin-arm64/bin/bash"
fi
: >"$tree/.bercail-package"
release_version="$(sed -n 's/^BERCAIL_VERSION="\(.*\)"$/\1/p' "$tree/lib/common.sh")"
tar -czf "$tmp/release.tar.gz" -C "$tmp/release" bercail
# The same tree without the bash: a checkout, or an install's copy.
bare="$tmp/bare"
cp -R "$tree" "$bare"
rm -rf "$bare/libexec/bash"

failed=0
# NAME HOME STDIN WANT CMD...: CMD exits WANT with no download unless NAME
# says so; its output is in $tmp/out and $tmp/err.
check() {
  name="$1" home="$2" input="$3" want="$4"
  shift 4
  mkdir -p "$home"
  rm -f "$tmp/curl.log"
  status=0
  env -i HOME="$home" TMPDIR="$tmp" PATH="$tmp/bin:/usr/bin:/bin" BERCAIL_ARCHIVE_URL="file://$tmp/release.tar.gz" \
    "$@" <"$input" >"$tmp/out" 2>"$tmp/err" || status=$?
  why=""
  [ "$status" -eq "$want" ] || why="exit $status, not $want"
  case "$name" in
    "curl ... | bash -s -- --help (install.sh on stdin)"|"curl ... | bash -s -- --yes --client box")
      [ -f "$tmp/curl.log" ] && [ "$(wc -l <"$tmp/curl.log")" -eq 1 ] && grep -qF "file://$tmp/release.tar.gz" "$tmp/curl.log" \
        || why="${why:+$why; }did not fetch exactly the fixture archive" ;;
    *) [ ! -e "$tmp/curl.log" ] || why="${why:+$why; }downloaded: $(cat "$tmp/curl.log")" ;;
  esac
}

# Ends a check: WHY, if any, fails it, with what it printed.
report() {
  if [ -z "$why" ]; then
    printf 'ok      %s\n' "$name"
    return
  fi
  printf 'FAILED  %s: %s\n' "$name" "$why"
  cat "$tmp/out" "$tmp/err" | head -n 12 | sed 's/^/        /'
  failed=1
}

home="$tmp/empty"
check "bercail version with no bash of bercail's" "$home" /dev/null 1 "$old" "$bare/bin/bercail" version
for want in "bash 4.4 or later" "is bash $version" "curl -fsSL https://bercail.dev/install.sh | bash"; do
  grep -qF -- "$want" "$tmp/err" || why="${why:+$why; }stderr lacks: $want"
done
[ -z "$(ls -A "$home")" ] || why="${why:+$why; }wrote to HOME: $(ls -A "$home")"
report

check "a package's bercail help, not installed" "$home" /dev/null 0 "$old" "$tree/bin/bercail" help
grep -qxF "bercail v$release_version" "$tmp/out" || why="${why:+$why; }no help"
[ -z "$(ls -A "$home")" ] || why="${why:+$why; }wrote to HOME: $(ls -A "$home")"
report

# /bin/sh, not /bin/true: macOS has only /usr/bin/true.
check "a package's desk launcher, not installed" "$home" /dev/null 0 \
  "$old" "$tree/bin/bercail-desk-agent" /bin/sh -c 'printf desk-command-ok'
[ "$(cat "$tmp/out")" = desk-command-ok ] || why="${why:+$why; }its command did not run: $(cat "$tmp/out")"
[ -z "$(ls -A "$home")" ] || why="${why:+$why; }wrote to HOME: $(ls -A "$home")"
report

legacy="$tmp/legacy"
mkdir -p "$legacy/lib"
cp "$bare/install.sh" "$legacy/install.sh"
cp "$bare/lib/common.sh" "$legacy/lib/common.sh"
check "legacy install with no runtime helper" "$home" /dev/null 1 "$old" "$legacy/install.sh" --help
for want in "bash 4.4 or later" "BERCAIL_REF" "curl -fsSL https://bercail.dev/install.sh | bash"; do
  grep -qF -- "$want" "$tmp/err" || why="${why:+$why; }stderr lacks: $want"
done
[ -z "$(ls -A "$home")" ] || why="${why:+$why; }wrote to HOME: $(ls -A "$home")"
report

home="$tmp/bootstrap-home"
runtime="$home/.local/share/bercail/bash/bin/bash"
check "curl ... | bash -s -- --help (install.sh on stdin)" "$home" "$tree/install.sh" 0 "$old" -s -- --help
grep -qF -- '--client' "$tmp/out" || why="${why:+$why; }no help"
# shellcheck disable=SC2016 # expanded by the runtime
BASH_ENV='' "$runtime" -c '[ $((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1])) -ge 404 ]' 2>/dev/null \
  || why="${why:+$why; }no bash 4.4 or later at $runtime"
report

home="$tmp/home"
runtime="$home/.local/share/bercail/bash/bin/bash"
check "curl ... | bash -s -- --yes --client box" "$home" "$tree/install.sh" 0 "$old" -s -- --yes --client box
for file in .local/bin/bercail .local/share/bercail/lib/common.sh .config/herdr-app/layouts/bercail.json; do
  [ -f "$home/$file" ] || why="${why:+$why; }not deployed: $file"
done
report

check "the installed bercail help" "$home" /dev/null 0 "$old" "$home/.local/bin/bercail" help
grep -qxF "bercail v$release_version" "$tmp/out" || why="${why:+$why; }no help"
report

check "the installed bercail version" "$home" /dev/null 0 "$old" "$home/.local/bin/bercail" version
grep -qF "bercail $release_version" "$tmp/out" || why="${why:+$why; }wrong version: $(cat "$tmp/out")"
report

check "bercail-desk-agent, and the bash its command finds" "$home" /dev/null 0 \
  "$old" "$bare/bin/bercail-desk-agent" /bin/sh -c 'command -v bash'
[ "$(cat "$tmp/out")" = "$runtime" ] || why="${why:+$why; }its command finds bash at $(cat "$tmp/out"), not $runtime"
report

check "handoff-spawn --info" "$home" /dev/null 0 "$old" "$bare/skills/handoff/scripts/handoff-spawn" --info
jq -e . "$tmp/out" >/dev/null 2>&1 || why="${why:+$why; }not JSON"
report

home="$tmp/package-home"
check "a package CLI installs its client" "$home" /dev/null 0 "$old" "$tree/bin/bercail" install --yes --client box
[ ! -e "$home/.local/bin/bercail" ] || why="${why:+$why; }copied a package-owned command"
[ -f "$home/.config/herdr-app/layouts/bercail.json" ] || why="${why:+$why; }no deployed layout"
report

check "the package CLI after install" "$home" /dev/null 0 "$old" "$tree/bin/bercail" version
grep -qF "bercail $release_version" "$tmp/out" || why="${why:+$why; }wrong version: $(cat "$tmp/out")"
[ -x "$home/.local/share/bercail/bash/bin/bash" ] || why="${why:+$why; }no private runtime"
report
exit "$failed"
