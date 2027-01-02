#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck disable=SC2034 # the constants below are read by the libs sourced after this file
set -euo pipefail

BERCAIL_VERSION="0.23.0"
BERCAIL_MARKER_START="# >>> bercail"
BERCAIL_MARKER_END="# <<< bercail"

BERCAIL_CONFIG_DIR="${HOME}/.config/bercail"
BERCAIL_SHELL_DIR="${BERCAIL_CONFIG_DIR}/shell"
BERCAIL_USER_CONFIG="${BERCAIL_CONFIG_DIR}/config.toml"
HERDR_APP_CONFIG_DIR="${HERDR_APP_CONFIG_DIR:-${HOME}/.config/herdr-app}"
WORKTRUNK_CONFIG_DIR="${HOME}/.config/worktrunk"
OMARCHY_POST_UPDATE_HOOK="${HOME}/.config/omarchy/hooks/post-update.d/bercail.hook"
OMARCHY_POST_BOOT_HOOK="${HOME}/.config/omarchy/hooks/post-boot.d/bercail-desk-restore.hook"
LOCAL_BIN="${HOME}/.local/bin"
# Canonical skill install per Agent Skills (https://agentskills.io): ~/.agents/skills.
AGENTS_SKILLS_DIR="${HOME}/.agents/skills"
BERCAIL_SKILL_IDS=(handoff bstack autopilot how why unslop desk-restore unit-testing describe design-principles project-goals empirical-research code-review)

skill_canonical_dir() {
  printf '%s/%s' "$AGENTS_SKILLS_DIR" "$1"
}
BERCAIL_SHARE_DIR="${HOME}/.local/share/bercail"
BERCAIL_SOURCE_PATH_FILE="${BERCAIL_SHARE_DIR}/source-path"
# "client" on a client install: only the Herdr app half is here, and the machine
# [herdr] backend names runs the rest. It keeps a later update client-only.
BERCAIL_INSTALL_MODE_FILE="${BERCAIL_SHARE_DIR}/install-mode"
# A download deploying itself must still know it's a curl install after
# another writer repoints release. HOME may itself be a link.
BERCAIL_RELEASE_DIR="${BERCAIL_SHARE_DIR}/release"
_release_tree="${BASH_SOURCE[0]%/lib/common.sh}"
if [[ "$_release_tree" == */.release-?????? && "${_release_tree%/*}" -ef "$BERCAIL_SHARE_DIR" \
  && ! -L "$_release_tree" && -f "$_release_tree/.bercail-release" && ! -L "$_release_tree/.bercail-release" \
  && "$(<"$_release_tree/.bercail-release")" == "$$" ]]; then
  BERCAIL_RELEASE_DIR="$_release_tree"
fi
unset _release_tree
# The libs every command loads after this file, in order, for install.sh and
# bin/bercail. The others (review.sh, policy.sh, ...) load with their command.
BERCAIL_LIBS=(detect deps config skills shell-rc uninstall help omarchy bstack desk shep)

DRY_RUN=0
YES=0
FORCE=0
RECONFIGURE=0

log() { printf '%s\n' "$*"; }
info() { printf '→ %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
# A usage error: LINE on stderr, exit 2 (docs/cli.md#exit-codes). The caller
# writes the whole line, its command's prefix included.
usage() { printf '%s\n' "$*" >&2; exit 2; }

# A scratch HOME that kept the account's runtime dir shares herdr-core's socket
# there ($XDG_RUNTIME_DIR/herdr-core/): an hc call from any bercail command
# reaches the person's core, or, when none answers, starts one in its place that
# serves the scratch HOME (bercail-epeh). Runs as this file loads, so every
# command and install.sh stops before its first hc call. Unset is fine: hc then
# keeps its socket under HOME. Without getent (macOS), no check.
refuse_shared_runtime() {
  local home run="/run/user/$UID"
  [[ -n "${XDG_RUNTIME_DIR:-}" && ("$XDG_RUNTIME_DIR" == "$run" || "$XDG_RUNTIME_DIR" -ef "$run") ]] || return 0
  home="$(getent passwd "$UID" 2>/dev/null | cut -d: -f6)" && [[ -n "$home" ]] || return 0
  [[ "$HOME" != "$home" && ! "$HOME" -ef "$home" ]] || return 0
  die "HOME is $HOME but XDG_RUNTIME_DIR is still your account's $run, where your Herdr core's socket is: an hc call from here would reach or replace it. Run it as: bercail sandbox <dir> -- <command>"
}
refuse_shared_runtime

# A command ported to TypeScript (src/): a host release's compiled bercail in
# libexec/, else the bundle a deploy from a clone writes there, else in a clone
# its source. An installed lib/ folder holds its own release's libexec/
# (deploy_lib_folder). BERCAIL_ROOT tells it which tree it runs for.
# exec_compiled runs it in this process's place.
run_compiled() { _compiled "" "$@"; }
exec_compiled() { _compiled exec "$@"; }

# HOW CMD: says so when there is no node, in place of bash's "line N: node: command
# not found", and ends as that does: status 127, and the shell too under exec.
_compiled_needs_node() {
  ! command -v node >/dev/null || return 0
  printf 'error: bercail %s needs Node, and there is no node on PATH: install it, or a release that needs none: mise use -g packslip:github.com/simoncrypta/bercail\n' "$2" >&2
  [[ -z "$1" ]] || exit 127
  return 127
}

# _compiled HOW CMD...: HOW is exec, or empty to run it as a child.
_compiled() {
  local how="$1" root bin
  shift
  bin="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  root="$(cd "$bin/.." && printf '%s.' "$PWD")"
  root="${root%.}"
  if [[ -d "$bin/libexec" ]]; then bin+=/libexec; else bin="$root/libexec"; fi
  if [[ -x "$bin/bercail" ]]; then
    BERCAIL_ROOT="$root" ${how:+"$how"} "$bin/bercail" "$@"
  elif [[ -f "$bin/bercail.mjs" ]]; then
    _compiled_needs_node "$how" "$1" || return
    BERCAIL_ROOT="$root" ${how:+"$how"} node "$bin/bercail.mjs" "$@"
  elif [[ -f "$root/src/main.ts" && -d "$root/node_modules/effect" ]]; then
    _compiled_needs_node "$how" "$1" || return
    # A test run's bundle of this checkout's src (tests/run.sh), else src.
    local main="$root/src/main.ts"
    [[ -z "${TESTS_BUNDLE:-}" || "${TESTS_BUNDLE_OF:-}" != "$root" ]] || main="$TESTS_BUNDLE"
    BERCAIL_ROOT="$root" ${how:+"$how"} node "$main" "$@"
  else
    printf 'error: bercail %s needs the compiled bercail, and %s has none\n' "$1" "$root" >&2
    printf 'the linux-x64, linux-arm64, darwin-arm64 and windows-x64 releases have it: mise use -g packslip:github.com/simoncrypta/bercail\n' >&2
    printf 'a clone builds it: npm ci in the clone, then ./install.sh there\n' >&2
    return 1
  fi
}

run() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] $*"
  else
    "$@"
  fi
}

# Read a line from the controlling terminal so prompts work when the
# installer is fed via `curl ... | bash` (stdin is the pipe, not the TTY).
read_tty() {
  local __var="$1"
  # /dev/tty can exist without a terminal behind it (no controlling tty).
  if [[ -r /dev/tty ]] && { read -r "${__var?}" </dev/tty; } 2>/dev/null; then
    return 0
  fi
  read -r "${__var?}"
}

confirm() {
  local prompt="$1"
  if [[ "$YES" -eq 1 ]]; then
    return 0
  fi
  # Set by the Omarchy post-update hook: nobody is there to answer, so take
  # the default (no) instead of waiting on the update terminal.
  if [[ "${BERCAIL_NO_PROMPT:-0}" == 1 ]]; then
    info "not asking, answering no: $prompt"
    return 1
  fi
  printf '%s [y/N] ' "$prompt"
  local reply
  read_tty reply
  [[ "$reply" =~ ^[Yy]$ ]]
}

ensure_dir() {
  run mkdir -p "$1"
}

copy_file() {
  local src="$1" dest="$2" dir=.
  [[ "$dest" != */* ]] || dir="${dest%/*}"
  ensure_dir "${dir:-/}"
  if [[ -f "$dest" ]] && cmp -s "$src" "$dest" 2>/dev/null; then
    info "unchanged: $dest"
    return 0
  fi
  info "install: $dest"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] cp $src -> $dest"
    return 0
  fi
  # mv would put the file inside it and say it worked.
  if [[ -d "$dest" ]]; then
    printf 'error: %s is a folder where a file goes; move it away and run this again\n' "$dest" >&2
    return 1
  fi
  # Written through, not moved over: the link may point into someone's dotfiles.
  if [[ -L "$dest" ]]; then
    cp "$src" "$dest"
    return
  fi
  # A new file renamed over the old one, never a rewrite in place: a bash or
  # node already reading DEST (a guard-ask worker during an update) keeps the
  # whole old file, not the new one read on from its old offset. cp -p first
  # keeps DEST's mode, as cp over it did; a new file gets cp's.
  # Some mktemp versions reject non-UTF-8 bytes in the destination name.
  local tmp
  tmp="$(mktemp -d "$dir/.bc-XXXXXX")" || return 1
  { [[ ! -f "$dest" ]] || cp -p "$dest" "$tmp/f"; } && cp "$src" "$tmp/f" && mv -f "$tmp/f" "$dest" \
    || { rm -rf "$tmp"; return 1; }
  # The rename already succeeded. Cleanup cannot undo it.
  rm -rf "$tmp" || warn "wrote $dest but could not remove the empty folder $tmp"
}

# Give copy_file the real file so it stages the edit beside it, even for a
# dotfiles link. Keep trailing newlines in the target name.
replace_config_file() {
  local target="$2"
  if [[ -L "$target" ]]; then
    target="$(realpath "$target" && printf .)" || return
    target="${target%$'\n.'}"
  fi
  [[ ! -e "$target" || ( -f "$target" && -w "$target" ) ]] || return 1
  copy_file "$1" "$target" >/dev/null
}

# Readies DIR for a deploy that copies RELS into it, as the remove-and-copy it
# replaces did: every link goes (DIR itself included), and every other file,
# then the folders left empty, one where a file of RELS goes among them. A
# plain file of RELS stays, so copy_file leaves it alone when its content does
# not change, and its mtime says when that content arrived (src/shep/staleCode.ts).
prune_for_deploy() {
  local dir="$1" rel file
  local -A keep=()
  shift
  [[ ! -L "$dir" ]] || run rm -f "$dir"
  [[ -d "$dir" ]] || return 0
  for rel in "$@"; do keep["$dir/$rel"]=1; done
  while IFS= read -r -d '' file; do
    [[ -v "keep[$file]" && ! -L "$file" ]] || run rm -f "$file"
  done < <(find "$dir" ! -type d -print0)
  run find "$dir" -mindepth 1 -depth -type d -empty -delete
}

script_dir() {
  local src="${BASH_SOURCE[1]:-${BASH_SOURCE[0]}}"
  while [[ -L "$src" ]]; do
    local dir
    dir="$(cd -P "$(dirname "$src")" && pwd)"
    src="$(readlink "$src")"
    [[ "$src" != /* ]] && src="$dir/$src"
  done
  cd -P "$(dirname "$src")" && pwd
}

# Set PATH_VAR and, for a deploy decision, KIND_VAR. An older bin/bercail
# calls with no arguments and reads stdout. Keep newlines in directory names:
# command substitution strips them, so the compiled reply ends in a dot.
install_src_dir() {
  local dir="${INSTALL_SRC:-}" running="" reply type
  if [[ -z "$dir" ]]; then
    running="$(cd "$(script_dir)/.." && printf '%s.' "$PWD")"
    running="${running%.}"
  fi
  # Don't start Node per copied file when the caller only needs the path
  # and the explicit or running tree already decides it.
  if [[ $# == 1 && ( -n "$dir" || ( -f "$running/install.sh" && -d "$running/config" ) ) ]]; then
    printf -v "$1" '%s' "${dir:-$running}"
    return
  fi
  if [[ "$OSTYPE" == linux* ]] && ! shopt -q nocasematch &&
    reply="$(run_compiled install source select -- "$dir" "$running" "$BERCAIL_SOURCE_PATH_FILE" "$BERCAIL_RELEASE_DIR" </dev/null 2>/dev/null)" &&
    [[ "$reply" =~ ^install-source-v1:(tree|release|missing):(.+)\.$ ]]; then
    type="${BASH_REMATCH[1]}" dir="${BASH_REMATCH[2]}"
  else
    # Bootstrap and paths Node can't represent. Only the last LF is a delimiter.
    if [[ -z "$dir" && -f "$running/install.sh" && -d "$running/config" ]]; then dir="$running"; fi
    if [[ -z "$dir" ]]; then
      if [[ -f "$BERCAIL_SOURCE_PATH_FILE" ]]; then
        dir="$(cat <"$BERCAIL_SOURCE_PATH_FILE" && printf .)" || dir=""
        dir="${dir%.}"
        dir="${dir%$'\n'}"
      fi
      [[ -n "$dir" && -f "$dir/install.sh" && -d "$dir/config" ]] || dir="$BERCAIL_RELEASE_DIR"
    fi
    type=tree
    if [[ ! -f "$dir/install.sh" || ! -d "$dir/config" ]]; then type=missing
    elif [[ "$dir" -ef "$BERCAIL_RELEASE_DIR" ]]; then type=release; fi
  fi
  [[ $# -lt 2 ]] || printf -v "$2" '%s' "$type"
  if (($#)); then printf -v "$1" '%s' "$dir"; else printf '%s' "$dir"; fi
}

# The commit the bercail tree at ROOT is, as a full SHA, dirty or unknown. A
# clone or worktree (.git at ROOT itself, never a repo above it) is HEAD, or
# dirty when git sees a change or a file it does not ignore. Any other tree is
# what its build-id says: the commit git archive wrote there (.gitattributes),
# or what deploy_build_id recorded beside an installed lib/.
tree_build_id() {
  local root="$1" id="" status
  if [[ -e "$root/.git" ]]; then
    if id="$(env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE git -C "$root" rev-parse --verify --quiet HEAD 2>/dev/null)" \
      && status="$(env -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE \
        git --no-optional-locks -C "$root" status --porcelain --untracked-files=normal 2>/dev/null)"; then
      [[ -z "$status" ]] || id=dirty
    else
      id=unknown
    fi
  elif [[ -f "$root/build-id" ]]; then
    IFS= read -r id <"$root/build-id" || true
  fi
  [[ "$id" =~ ^([0-9a-f]{40}|[0-9a-f]{64}|dirty)$ ]] || id=unknown
  printf '%s\n' "$id"
}

# The commit of the bercail running this: an installed lib/ folder's own
# build-id (deploy_lib_folder), else the tree's its lib/ sits in. Never the
# recorded source or the working directory.
bercail_build_id() {
  local lib
  lib="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  [[ -f "$lib/build-id" ]] || lib="$lib/.."
  tree_build_id "$lib"
}

is_client_install() {
  [[ "$(cat "$BERCAIL_INSTALL_MODE_FILE" 2>/dev/null)" == client ]]
}

# Where releases come from, for a curl install and for a client's clone alike;
# never a clone's origin, which may be a fork.
BERCAIL_UPSTREAM="https://github.com/simoncrypta/bercail"

# The latest release's tag. github.com redirects /releases/latest to the tag:
# no API token, no jq.
latest_release_tag() {
  local url ref
  url="$(curl -fsSI -o /dev/null -w '%{redirect_url}' "$BERCAIL_UPSTREAM/releases/latest" 2>/dev/null)" || url=""
  ref="${url##*/releases/tag/}"
  [[ "$ref" == v* && "$ref" != */* ]] || return 1
  printf '%s' "$ref"
}

# Also in install.sh: a piped install has no libs yet. Only the lookup
# link moves. Even through exec, $$ names the process using this download.
publish_release_tree() {
  local tree="$1" dest="${1%/*}/release" swap="$1.swap" flags=-Tf
  [[ "$OSTYPE" != darwin* ]] || flags=-hf
  rm -f "$tree/archive.tar.gz" "$tree/.bercail-package" || return 1
  [[ ! -e "$tree/.bercail-release" && ! -L "$tree/.bercail-release" ]] || return 1
  printf '%s\n' "$$" >"$tree/.bercail-release" || return 1
  mkdir "$swap" || return 1
  # A plain folder must move aside first. Keep the backup private too:
  # an interrupted migration must not block the next download.
  if [[ -e "$dest" && ! -L "$dest" ]]; then
    if [[ ! -d "$dest" ]] || ! mv "$dest" "$swap/"; then
      rmdir "$swap"
      return 1
    fi
  fi
  # GNU -T / BSD -h: don't follow a peer's link into its tree.
  if ! ln -s "${tree##*/}" "$swap/new" || ! mv "$flags" "$swap/new" "$dest"; then
    if [[ ( -d "$swap/release" || -L "$swap/release" ) && ! -L "$dest" ]]; then
      mv "$flags" "$swap/release" "$dest" || return 1
    fi
    rm -rf "$swap"
    return 1
  fi
  rm -rf "$swap" || printf 'warning: could not remove %s\n' "$swap" >&2
}

# Once a writer exits it can no longer publish. Check the link *after*
# liveness, or a new writer could publish and exit between the two checks.
prune_release_trees() {
  local tree marker pid error current
  for tree in "$BERCAIL_SHARE_DIR"/.release-??????; do
    marker="$tree/.bercail-release"
    [[ -d "$tree" && ! -L "$tree" && -O "$tree" && -f "$marker" && ! -L "$marker" && -O "$marker" ]] || continue
    IFS= read -r pid <"$marker" || continue
    [[ "$pid" =~ ^[1-9][0-9]{0,9}$ ]] && ((pid <= 2147483647)) && cmp -s "$marker" - <<<"$pid" || continue
    error="$(LC_ALL=C kill -0 "$pid" 2>&1)" && continue
    [[ "$error" == *'No such process' ]] || continue
    current="$(readlink "$BERCAIL_SHARE_DIR/release")" || return 0
    [[ "$current" == .release-?????? && -d "$BERCAIL_SHARE_DIR/$current" && ! -L "$BERCAIL_SHARE_DIR/$current" ]] || return 0
    [[ "$tree" -ef "$BERCAIL_SHARE_DIR/$current" ]] || rm -rf "$tree" || warn "could not remove $tree"
  done
}

# A curl install's files come from one commit, as one archive: BERCAIL_ARCHIVE_URL,
# else BERCAIL_REF (a tag, branch, or sha), else the latest release. Never master
# by default: master is unreleased trunk. A release tag's (vX.Y.Z) archive is its
# portable bercail.tar.gz, which carries the compiled bercail (libexec/bercail.mjs);
# a branch or sha, v018-post-pi16 included, has only GitHub's source archive, under
# one top folder. Sets BERCAIL_RELEASE_DIR to this download, not the link.
fetch_release_tree() {
  local ref="${BERCAIL_REF:-}" url tmp strip=1
  if [[ -z "${BERCAIL_ARCHIVE_URL:-}" && -z "$ref" ]] && ! ref="$(latest_release_tag)"; then
    warn "cannot find the latest bercail release on github.com; retry, or pick one with BERCAIL_REF=<tag>"
    return 1
  fi
  url="${BERCAIL_ARCHIVE_URL:-$BERCAIL_UPSTREAM/archive/$ref.tar.gz}"
  if [[ -z "${BERCAIL_ARCHIVE_URL:-}" && "$ref" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    url="$BERCAIL_UPSTREAM/releases/download/$ref/bercail.tar.gz" strip=0
  fi
  info "download: $url"
  ensure_dir "$BERCAIL_SHARE_DIR" || return 1
  tmp="$(mktemp -d "$BERCAIL_SHARE_DIR/.release-XXXXXX")" || return 1
  if ! curl -fsSL "$url" -o "$tmp/archive.tar.gz" \
    || ! tar -xzf "$tmp/archive.tar.gz" -C "$tmp" --strip-components="$strip"; then
    rm -rf "$tmp"
    warn "could not download bercail from $url; retry, or pick a release with BERCAIL_REF=<tag>"
    return 1
  fi
  # A whole tree whose own update unpacks archives. v0.14.0 and older record this
  # dir as a clone and never download again; install.sh checks the same.
  if [[ ! -f "$tmp/install.sh" || ! -f "$tmp/bin/bercail" || ! -d "$tmp/config" || ! -d "$tmp/skills" || ! -d "$tmp/bstack" ]] \
    || ! grep -q '^BERCAIL_LIBS=' "$tmp/lib/common.sh" 2>/dev/null; then
    rm -rf "$tmp"
    warn "$url is not a bercail release that updates from an archive (v0.14.0 and older are not); install an older one with its own install.sh: curl -fsSL https://raw.githubusercontent.com/simoncrypta/bercail/<tag>/install.sh | BERCAIL_REF=<tag> bash"
    return 1
  fi
  # An update runs the incoming tree, but publishing its link can already
  # retire the old one. Check the incoming pin first, not this install's.
  if [[ "$OSTYPE" == linux* ]] && ! is_client_install && grep -q '^ensure_enclos()' "$tmp/lib/deps.sh"; then
    if ! (
      # shellcheck source=/dev/null
      source "$tmp/lib/detect.sh" && source "$tmp/lib/deps.sh" && ensure_enclos
    ); then
      rm -rf "$tmp"
      return 1
    fi
  fi
  if ! publish_release_tree "$tmp"; then
    rm -rf "$tmp"
    warn "could not publish $BERCAIL_SHARE_DIR/release; retry the update"
    return 1
  fi
  BERCAIL_RELEASE_DIR="$tmp"
  prune_release_trees
}

# Whether the clone at $1 has changes a deploy would copy. Untracked files deploy
# too, whatever status.showUntrackedFiles says; a status that fails counts.
clone_has_changes() {
  local status
  status="$(git -C "$1" status --porcelain --untracked-files=normal 2>&1)" || return 0
  [[ -n "$status" ]]
}

# A client's update copies its clone as it sits, so a clone left behind would
# redeploy old files and report success. Go on only from a clean clone at the
# release upstream names: the tag BERCAIL_REF, else the latest. BERCAIL_REF=HEAD
# takes the clone as it sits. A clean clone behind it is checked out there when
# the person at the terminal says yes.
check_client_clone() {
  local src="$1" ref="${BERCAIL_REF:-}" at q changes="" want reply=""
  at="$(git -C "$src" describe --tags --always 2>/dev/null)"
  clone_has_changes "$src" && changes=1
  printf -v q '%q' "$src"
  if [[ "$ref" == HEAD ]]; then
    warn "deploying $src as it sits ($at${changes:+, with changes}): a dev build, not a release"
    return 0
  fi
  if [[ -z "$ref" ]] && ! ref="$(latest_release_tag)"; then
    warn "cannot find the latest bercail release on github.com to check $src against; nothing was updated. Retry, pin one with BERCAIL_REF=<tag>, or deploy the clone as it sits with BERCAIL_REF=HEAD"
    return 1
  fi
  # The tag, never a branch of that name: a branch is unreleased code under a release's version.
  if ! GIT_TERMINAL_PROMPT=0 git -C "$src" fetch --quiet --no-tags "$BERCAIL_UPSTREAM" "refs/tags/$ref" </dev/null; then
    warn "cannot fetch the tag $ref from $BERCAIL_UPSTREAM into $src; nothing was updated. Retry, or deploy the clone as it sits with BERCAIL_REF=HEAD"
    return 1
  fi
  want="$(git -C "$src" rev-parse 'FETCH_HEAD^{commit}')"
  if [[ "$(git -C "$src" rev-parse HEAD)" != "$want" ]]; then
    # Not confirm: with no terminal it reads stdin, and no terminal means no.
    if [[ -z "$changes" && "${BERCAIL_NO_PROMPT:-0}" != 1 ]] && { : </dev/tty; } 2>/dev/null; then
      printf '%s is at %s, not bercail %s. Check out %s there (detached HEAD) and update? [y/N] ' \
        "$src" "$at" "$ref" "$ref" >/dev/tty
      read -r reply </dev/tty || reply=""
    fi
    if [[ ! "$reply" =~ ^[Yy]$ ]]; then
      warn "$src is at $at, not bercail $ref; nothing was updated. Check out the release, then update again:
  git -C $q fetch --no-tags $BERCAIL_UPSTREAM refs/tags/$ref && git -C $q switch --detach FETCH_HEAD
or deploy the clone as it sits with BERCAIL_REF=HEAD bercail update"
      return 1
    fi
    # An ignored file the release tracks stays the person's: git keeps it and stops.
    if ! git -C "$src" switch --quiet --detach --no-overwrite-ignore "$want" \
      || [[ "$(git -C "$src" rev-parse HEAD)" != "$want" ]]; then
      warn "could not check out $ref in $src; nothing was updated. See where it is with git -C $q status"
      return 1
    fi
    # An edit made while the question waited came along with the switch.
    clone_has_changes "$src" && changes=1
  fi
  if [[ -n "$changes" ]]; then
    warn "$src is on $ref but has changes (git -C $q status); nothing was updated. Commit or stash them, or deploy the clone as it sits with BERCAIL_REF=HEAD bercail update"
    return 1
  fi
}
