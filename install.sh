#!/usr/bin/env bash
set -euo pipefail

# Bash 3.2 (macOS's /bin/bash) reads this file up to the exec of bercail's own
# bash below: nothing newer than 3.2 before it.

# bercail.dev pins this to the release tag it serves install.sh from.
BERCAIL_RELEASE=""

# Also in lib/common.sh: a piped install has no libs yet. Only the lookup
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

# A piped install reads every file from one commit, as one archive:
# BERCAIL_ARCHIVE_URL, else BERCAIL_REF (a tag, branch, or sha), else the release
# pinned above, else the latest release. Never master by default: master is
# unreleased trunk. A release tag's (vX.Y.Z) archive is its portable bercail.tar.gz,
# which carries the compiled bercail; a branch or sha, v018-post-pi16 included,
# has only GitHub's source archive, under one top folder. Prints the private
# path, not the link another download can replace.
fetch_release_tree() {
  local ref="${BERCAIL_REF:-$BERCAIL_RELEASE}" url share="$HOME/.local/share/bercail" tmp strip=1
  if [[ -z "${BERCAIL_ARCHIVE_URL:-}" && -z "$ref" ]]; then
    url="$(curl -fsSI -o /dev/null -w '%{redirect_url}' https://github.com/simoncrypta/bercail/releases/latest)" || url=""
    ref="${url##*/releases/tag/}"
    if [[ "$ref" != v* || "$ref" == */* ]]; then
      printf 'error: cannot find the latest bercail release on github.com; retry, or pick one with BERCAIL_REF=<tag>\n' >&2
      return 1
    fi
  fi
  url="${BERCAIL_ARCHIVE_URL:-https://github.com/simoncrypta/bercail/archive/$ref.tar.gz}"
  if [[ -z "${BERCAIL_ARCHIVE_URL:-}" && "$ref" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    url="https://github.com/simoncrypta/bercail/releases/download/$ref/bercail.tar.gz" strip=0
  fi
  printf 'bercail: installing from %s\n' "$url" >&2
  mkdir -p "$share" || return 1
  tmp="$(mktemp -d "$share/.release-XXXXXX")" || return 1
  if ! curl -fsSL "$url" -o "$tmp/archive.tar.gz" \
    || ! tar -xzf "$tmp/archive.tar.gz" -C "$tmp" --strip-components="$strip"; then
    rm -rf "$tmp"
    printf 'error: could not download bercail from %s; retry, or pick a release with BERCAIL_REF=<tag>\n' "$url" >&2
    return 1
  fi
  # The check fetch_release_tree in lib/common.sh makes before an update.
  if [[ ! -f "$tmp/install.sh" || ! -f "$tmp/bin/bercail" || ! -d "$tmp/config" || ! -d "$tmp/skills" || ! -d "$tmp/bstack" ]] \
    || ! grep -q '^BERCAIL_LIBS=' "$tmp/lib/common.sh" 2>/dev/null; then
    rm -rf "$tmp"
    printf 'error: %s is not a bercail release that installs from an archive (v0.14.0 and older are not); install an older one with its own install.sh: curl -fsSL https://raw.githubusercontent.com/simoncrypta/bercail/<tag>/install.sh | BERCAIL_REF=<tag> bash\n' "$url" >&2
    return 1
  fi
  printf '%s' "$tmp"
}

local_root() {
  local self="${BASH_SOURCE[0]:-${0:-}}" dir=.
  [[ "$self" != */* ]] || dir="${self%/*}"
  [[ -n "$self" && "$self" != bash && "$self" != -bash && -f "$dir/lib/common.sh" ]] || return 1
  cd -- "${dir:-/}" && printf '%s.' "$PWD"
}

# A local directory name may end in newlines. Protect them through $(...).
pending_release=
if ROOT="$(local_root)"; then
  ROOT="${ROOT%.}"
else
  ROOT="$(fetch_release_tree)" || exit 1
  # Keep the download private until the incoming installer has checked enclos.
  # Older pins and the Mac runtime re-exec need the release link immediately.
  if [[ "$OSTYPE" == linux* ]] && grep -q '^ensure_enclos()' "$ROOT/lib/deps.sh"; then
    pending_release="$ROOT"
    trap 'rm -rf "$pending_release"' EXIT
    rm -f "$ROOT/.bercail-package"
  elif ! publish_release_tree "$ROOT"; then
    rm -rf "$ROOT"
    printf 'error: could not publish %s/release; retry the install\n' "${ROOT%/*}" >&2
    exit 1
  fi
fi
# Unpacked from a release by mise or packslip: that tool owns the bercail command.
if [[ -f "$ROOT/.bercail-package" ]]; then
  export BERCAIL_PACKAGED=1
fi

# A Mac's bash from the release, before anything else: lib/ needs 4.4, and
# macOS's is 3.2. Under an older bash, the tree's install.sh runs again under
# it, from the file: a piped one's stdin is already read.
if [[ -f "$ROOT/lib/bash-runtime.sh" ]]; then
  # shellcheck source=lib/bash-runtime.sh
  source "$ROOT/lib/bash-runtime.sh"
  bash_runtime_install "$ROOT" || exit 1
  if ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
    bash_runtime_exec "$ROOT/install.sh" "$ROOT" "$@"
  fi
elif ((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] < 404)); then
  printf 'bercail: this archive needs bash 4.4 or later and has no managed runtime (this is bash %s).\nUse a current release (unset BERCAIL_REF and BERCAIL_ARCHIVE_URL): curl -fsSL https://bercail.dev/install.sh | bash\n' "$BASH_VERSION" >&2
  exit 1
fi

# shellcheck source=lib/common.sh
source "$ROOT/lib/common.sh"
if [[ "$ROOT" == */.release-?????? && "${ROOT%/*}" -ef "$BERCAIL_SHARE_DIR" && ! -L "$ROOT" \
  && -f "$ROOT/.bercail-release" && ! -L "$ROOT/.bercail-release" && "$(<"$ROOT/.bercail-release")" == "$$" ]]; then
  # Older pins know only the release link and have no cleanup helper.
  BERCAIL_RELEASE_DIR="$ROOT"
  if declare -F prune_release_trees >/dev/null; then prune_release_trees; fi
fi
for lib in "${BERCAIL_LIBS[@]}"; do
  # shellcheck source=/dev/null
  source "$ROOT/lib/$lib.sh"
done

publish_download() {
  [[ -n "$pending_release" ]] || return 0
  trap - EXIT
  if ! publish_release_tree "$pending_release"; then
    rm -rf "$pending_release"
    die "could not publish $BERCAIL_SHARE_DIR/release; retry the install"
  fi
  BERCAIL_RELEASE_DIR="$pending_release"
  prune_release_trees
}

parse_install_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -h|--help)
        publish_download
        show_help
        exit 0
        ;;
      -y|--yes)
        YES=1
        shift
        ;;
      --client)
        [[ $# -ge 2 ]] || die "--client needs the backend's name in hc machine ls"
        valid_machine_name "$2" || die "--client $2: not a machine name (letters, digits, '.', '_' and '-'; see hc machine ls)"
        CLIENT_BACKEND="$2"
        shift 2
        ;;
      *)
        die "unknown option: $1 (try --help)"
        ;;
    esac
  done
}

main() {
  CLIENT_BACKEND=""
  parse_install_args "$@"

  log "bercail v${BERCAIL_VERSION}"
  info "platform: $(detect_platform) shell: $(detect_shell_name)"
  is_omarchy && info "omarchy detected"
  is_ubuntu && info "ubuntu detected"
  is_debian && ! is_ubuntu && info "debian detected"
  if [[ "${BERCAIL_PACKAGED:-0}" != 1 ]]; then
    info "recommended install: mise use -g packslip:github.com/simoncrypta/bercail && bercail install (signed release); this curl/clone install stays supported"
  fi

  # A client stays one: a plain install over it does not add the rest.
  if [[ -n "$CLIENT_BACKEND" ]] || is_client_install; then
    publish_download
    install_client_dependencies
    deploy_client "$CLIENT_BACKEND"
    show_client_summary installed
    return
  fi

  install_dependencies
  if [[ -n "$pending_release" ]]; then
    ensure_enclos
    publish_download
  fi
  deploy_configs
  deploy_omarchy_integration
  if ! install_shell_integration; then
    warn "shell integration was not installed — run 'bercail update' after resolving conflicts"
  fi
  show_summary
}

main "$@"
