#!/usr/bin/env bash
# shellcheck shell=bash

# The tools bercail tracks: each one's minimum and why, and the version bercail was
# last checked against. .github/workflows/deps.yml opens an issue when one moves on.
BERCAIL_DEPS_JSON="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/deps.json"
TUICR_MISE_SPEC="github:agavra/tuicr"

# The minimum lib/deps.json sets for tool $1; nothing when it sets none. Never
# fails: doctor runs under set -e and should still report a missing jq.
dep_min() {
  jq -r --arg name "$1" '.[] | select(.name == $name) | .min // empty' "$BERCAIL_DEPS_JSON" \
    || warn "cannot read the minimums in $BERCAIL_DEPS_JSON: it needs jq, and the file comes with bercail update"
}

dep_present() {
  command -v "$1" >/dev/null 2>&1
}

# Whether this run's compiled install asked about each tool lib/deps.json
# lists: a later step then reports one still missing, never installs it unasked.
deps_asked() {
  [[ "${BERCAIL_DEPS_ASKED:-0}" -eq 1 ]]
}

ensure_mise_shims() {
  local dir p new=""
  local -a parts
  IFS=':' read -ra parts <<< "${PATH}"
  # mise shims first so they win over brew / pacman even if those are already on PATH.
  for dir in "${HOME}/.local/share/mise/shims" "${HOME}/.local/bin"; do
    [[ -d "$dir" ]] || continue
    new="${new:+$new:}$dir"
  done
  for p in "${parts[@]}"; do
    [[ -n "$p" ]] || continue
    case ":$new:" in
      *":$p:"*) continue ;;
    esac
    new="${new:+$new:}$p"
  done
  PATH="$new"
}

# Allowlist only — never probe `mise registry` (network) or eval `mise hook-env`.
mise_can_install() {
  local spec="$1"
  has_mise || return 1
  [[ -n "$spec" ]] || return 1
  [[ "$spec" == *:* ]] && return 0
  case "$spec" in
    worktrunk|fzf|jq|pi) return 0 ;;
    *) return 1 ;;
  esac
}

mise_use_global() {
  local spec="$1"
  mise_can_install "$spec" || return 1
  info "installing via mise: $spec"
  if [[ "${DRY_RUN:-0}" -eq 1 ]]; then
    return 0
  fi
  # mise holds a release back 24 h by default (minimum_release_age); bercail's
  # minimums can move the day one comes out, so it takes the newest.
  if MISE_MINIMUM_RELEASE_AGE=0s run mise use -g "$spec"; then
    ensure_mise_shims
    hash -r 2>/dev/null || true
    return 0
  fi
  return 1
}

maybe_mise_install() {
  local bin="$1" spec="${2:-$1}"
  if dep_present "$bin"; then
    info "present: $bin"
    return 0
  fi
  mise_use_global "$spec" || return 1
  [[ "${DRY_RUN:-0}" -eq 1 ]] && return 0
  dep_present "$bin"
}

maybe_omarchy_pkg_install() {
  local pkg="$1"
  local bin="${2:-$1}"
  if dep_present "$bin"; then
    info "present: $bin"
    return 0
  fi
  is_omarchy && command -v omarchy >/dev/null 2>&1 || return 1
  info "installing via omarchy pkg add: $pkg"
  run omarchy pkg add "$pkg"
}

maybe_pacman_install() {
  local pkg="$1"
  local bin="${2:-$1}"
  if dep_present "$bin"; then
    info "present: $bin"
    return 0
  fi
  if ! command -v pacman >/dev/null 2>&1; then
    return 1
  fi
  info "installing via pacman: $pkg"
  run sudo pacman -S --needed --noconfirm "$pkg"
}

maybe_apt_install() {
  local pkg="$1"
  local bin="${2:-$1}"
  if dep_present "$bin"; then
    info "present: $bin"
    return 0
  fi
  if ! has_apt; then
    return 1
  fi
  info "installing via apt: $pkg"
  run sudo apt-get install -y "$pkg"
}

install_dep() {
  local bin="$1" pkg="${2:-$1}"
  if dep_present "$bin"; then
    info "present: $bin"
    return 0
  fi
  maybe_mise_install "$bin" "$pkg" && return 0
  maybe_omarchy_pkg_install "$pkg" "$bin" && return 0
  if has_brew; then
    info "installing via brew: $pkg"
    if run brew install "$pkg" && dep_present "$bin"; then
      return 0
    fi
  fi
  maybe_apt_install "$pkg" "$bin" && return 0
  if ! is_omarchy; then
    maybe_pacman_install "$pkg" "$bin" && return 0
  fi
  warn "missing $bin (install via mise, omarchy pkg add, brew, apt, or pacman)"
  return 1
}

version_at_least() {
  local current="$1" required="$2"
  local current_major current_minor current_patch
  local required_major required_minor required_patch

  [[ "$current" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 2
  [[ "$required" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 2

  IFS=. read -r current_major current_minor current_patch <<<"$current"
  IFS=. read -r required_major required_minor required_patch <<<"$required"

  ((10#$current_major > 10#$required_major)) && return 0
  ((10#$current_major < 10#$required_major)) && return 1
  ((10#$current_minor > 10#$required_minor)) && return 0
  ((10#$current_minor < 10#$required_minor)) && return 1
  ((10#$current_patch >= 10#$required_patch))
}

parse_version() {
  local output="$1" token
  local -a tokens
  output="${output//$'\n'/ }"
  IFS=$' \t\r\n' read -r -a tokens <<<"$output"
  for token in "${tokens[@]}"; do
    token="${token#v}"
    if [[ "$token" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      printf '%s\n' "$token"
      return 0
    fi
  done
  return 2
}

# The Herdr app (herdr-app) and herdr-core (hc) come from herdr.dev; the app
# keeps both updated. This only reports; install_herdr_app installs.
check_herdr_app() {
  local missing=0 bin
  for bin in herdr-app hc; do
    if dep_present "$bin"; then
      info "present: $bin"
    else
      warn "missing $bin: install the Herdr app from https://herdr.dev"
      missing=1
    fi
  done
  if ! dep_present herdr-app && dep_present herdr; then
    warn "found herdr, the Herdr terminal: bercail needs the Herdr app (herdr-app), not herdr or its plugins"
  fi
  return "$missing"
}

# The Herdr app and herdr-core from herdr.dev's own installers (no sudo; both
# go under ~/.local). The app's installer adds herdr-core when there is none;
# the core's is run on its own when only the core is missing, never over one:
# there it swaps the running core (hc update --from). The app updates both
# afterwards, so a present one is left alone.
install_herdr_app() {
  local releases="${HERDR_RELEASES_URL:-https://releases.herdr.dev}" bin="$HOME/.local/bin" what
  if dep_present herdr-app && dep_present hc; then
    check_herdr_app
    return
  fi
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) export PATH="$bin:$PATH" ;;
  esac
  if dep_present herdr-app && { dep_present hc || dep_present herdr-core; }; then
    check_herdr_app
    return
  fi
  dep_present curl || maybe_omarchy_pkg_install curl curl \
    || maybe_apt_install curl curl || true
  if dep_present herdr-app; then
    what="herdr-core: curl -fsSL $releases/core/install.sh | sh"
  else
    what="the Herdr app: curl -fsSL $releases/app/install.sh | sh"
  fi
  info "installing $what"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    return 0
  fi
  if ! dep_present herdr-app; then
    curl -fsSL "$releases/app/install.sh" | HERDR_RELEASES_URL="$releases" sh \
      || warn "the Herdr app installer failed"
    hash -r 2>/dev/null || true
  fi
  if dep_present herdr-app && ! dep_present hc && ! dep_present herdr-core; then
    curl -fsSL "$releases/core/install.sh" | HC_INSTALL_DIR="$bin" HERDR_RELEASES_URL="$releases" sh \
      || warn "the herdr-core installer failed"
    hash -r 2>/dev/null || true
  fi
  check_herdr_app
}

install_worktrunk_binary() {
  if dep_present wt; then
    info "present: wt"
    return 0
  fi
  if maybe_mise_install wt worktrunk; then
    return 0
  fi
  if has_brew; then
    info "installing via brew: worktrunk"
    if run brew install worktrunk && dep_present wt; then
      return 0
    fi
    warn "brew install worktrunk failed — trying GitHub release"
  fi
  local os arch url dest
  os="$(detect_os)"
  arch="$(detect_arch)"
  case "$os-$arch" in
    linux-x86_64|linux-amd64)
      url="https://github.com/max-sixty/worktrunk/releases/latest/download/worktrunk-x86_64-unknown-linux-musl.tar.xz"
      ;;
    linux-aarch64|linux-arm64)
      url="https://github.com/max-sixty/worktrunk/releases/latest/download/worktrunk-aarch64-unknown-linux-musl.tar.xz"
      ;;
    macos-x86_64|macos-amd64)
      url="https://github.com/max-sixty/worktrunk/releases/latest/download/worktrunk-x86_64-apple-darwin.tar.xz"
      ;;
    macos-arm64|macos-aarch64)
      url="https://github.com/max-sixty/worktrunk/releases/latest/download/worktrunk-aarch64-apple-darwin.tar.xz"
      ;;
    *)
      warn "cannot auto-install worktrunk on $os/$arch — install wt manually"
      return 1
      ;;
  esac
  dest="${LOCAL_BIN}/wt"
  ensure_dir "$LOCAL_BIN"
  dep_present curl || maybe_omarchy_pkg_install curl curl \
    || maybe_apt_install curl curl || true
  info "downloading worktrunk from GitHub releases"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    return 0
  fi
  local tmp bin
  tmp="$(mktemp -d)"
  # Releases are .tar.xz with wt inside worktrunk-<target>/. Save to a file so
  # GNU tar and bsdtar both detect the compression themselves.
  if ! curl -fsSL "$url" -o "$tmp/worktrunk.tar.xz" || ! tar -xf "$tmp/worktrunk.tar.xz" -C "$tmp"; then
    warn "worktrunk download failed ($url) — install wt manually"
    rm -rf "$tmp"
    return 1
  fi
  bin="$(find "$tmp" -type f -name wt -perm -u+x 2>/dev/null | head -n 1)"
  if [[ -z "$bin" ]]; then
    warn "worktrunk archive layout unexpected — install wt manually"
    rm -rf "$tmp"
    return 1
  fi
  install -m 0755 "$bin" "$dest"
  rm -rf "$tmp"
}

# beads: the package is beads, the command is bd. Handoff jobs are beads issues.
# Same cascade as worktrunk: present, mise, brew, then the upstream installer
# (it puts bd in /usr/local/bin when writable, else ~/.local/bin).
BEADS_MISE_SPEC="github:gastownhall/beads"
BEADS_INSTALL_URL="https://raw.githubusercontent.com/gastownhall/beads/main/scripts/install.sh"

install_beads_binary() {
  if dep_present bd; then
    info "present: bd"
    return 0
  fi
  if maybe_mise_install bd "$BEADS_MISE_SPEC"; then
    return 0
  fi
  if has_brew; then
    info "installing via brew: beads"
    if run brew install beads && dep_present bd; then
      return 0
    fi
    warn "brew install beads failed — trying the beads installer"
  fi
  dep_present curl || maybe_omarchy_pkg_install curl curl \
    || maybe_apt_install curl curl || true
  info "installing beads: curl -fsSL $BEADS_INSTALL_URL | bash"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    return 0
  fi
  if ! curl -fsSL "$BEADS_INSTALL_URL" | bash; then
    warn "beads installer failed — install bd manually (brew install beads)"
    return 1
  fi
  ensure_mise_shims
  hash -r 2>/dev/null || true
  dep_present bd
}

install_tuicr_binary() {
  if dep_present tuicr; then
    info "present: tuicr"
    return 0
  fi
  if maybe_mise_install tuicr "$TUICR_MISE_SPEC"; then
    return 0
  fi
  if has_brew; then
    info "installing via brew: tuicr"
    if run brew install tuicr && dep_present tuicr; then
      return 0
    fi
    warn "brew install tuicr failed — trying tuicr.dev installer"
  fi
  dep_present curl || maybe_omarchy_pkg_install curl curl \
    || maybe_apt_install curl curl || maybe_pacman_install curl curl || true
  info "installing via https://tuicr.dev/install.sh"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    return 0
  fi
  # The tuicr installer asks "Continue?" on /dev/tty unless TUICR_INSTALL_YES
  # is set. Under --yes there may be no tty at all, so answer it here.
  if [[ "${YES:-0}" -eq 1 ]]; then
    curl -fsSL https://tuicr.dev/install.sh | TUICR_INSTALL_YES=1 sh
  else
    curl -fsSL https://tuicr.dev/install.sh | sh
  fi
  ensure_mise_shims
  hash -r 2>/dev/null || true
  if dep_present tuicr; then
    return 0
  fi
  warn "tuicr install may have succeeded but tuicr is not on PATH"
  return 1
}

# Watch the local diff while the agent writes. Do not overwrite a user's theme.
ensure_tuicr_watch_config() {
  local dest="${XDG_CONFIG_HOME:-$HOME/.config}/tuicr/config.toml"
  local src=""
  if [[ -f "$dest" ]]; then
    if grep -qE '^[[:space:]]*diff_watch_interval_ms[[:space:]]*=' "$dest"; then
      info "keeping existing tuicr config: $dest"
      return 0
    fi
    if [[ "${DRY_RUN:-0}" -eq 1 ]]; then
      info "[dry-run] would set diff_watch_interval_ms in $dest"
      return 0
    fi
    printf '\n# bercail: keep the local diff current while the agent writes.\ndiff_watch_interval_ms = 1000\n' >>"$dest"
    info "enabled tuicr diff watch in $dest"
    return 0
  fi
  src="$(install_src_dir)/config/tuicr/config.toml"
  ensure_dir "$(dirname "$dest")"
  if [[ -f "$src" ]]; then
    copy_file "$src" "$dest"
    return 0
  fi
  if [[ "${DRY_RUN:-0}" -eq 1 ]]; then
    info "[dry-run] would write $dest (diff_watch_interval_ms=1000)"
    return 0
  fi
  cat >"$dest" <<'EOF'
diff_watch_interval_ms = 1000
review_watch_interval_ms = 1000
q_quits = true
EOF
  info "wrote $dest"
}

_layout_review_bin() {
  local cmd
  cmd="$(read_layout_review 2>/dev/null || printf '%s' "tuicr")"
  printf '%s' "${cmd%% *}"
}

# tuicr whatever [layout] review names: review-pr opens a PR in it.
ensure_tuicr() {
  if dep_present tuicr || ! deps_asked; then
    install_tuicr_binary || warn "missing tuicr (review tab needs it)"
  else
    warn "missing tuicr (review tab needs it): bercail install asks for it"
  fi
  ensure_tuicr_watch_config || true
}

# The desk runs bstack's Pi lead.
ensure_pi() {
  dep_present pi || { ! deps_asked && maybe_mise_install pi pi; } || warn "missing pi (install with: mise use -g pi)"
}

# Only the executable. Switching a repo needs a backup and all its writers stopped.
ensure_dolt() {
  [[ -r "$BERCAIL_USER_CONFIG" ]] || return 0
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  [[ "$(toml_get "$BERCAIL_USER_CONFIG" beads dolt)" == true ]] || return 0
  maybe_mise_install dolt github:dolthub/dolt@2.8.6 || warn "missing dolt (install Dolt 2.6.0 or newer for bd server mode)"
}

# bgrep for desks' search, on update as on install: the build lib/deps.json pins
# for this OS and CPU, through mise. Without it, desks search with rg.
ensure_bgrep() {
  local cpu spec
  dep_present bgrep && return 0
  case "$(detect_arch)" in
    x86_64 | amd64) cpu=x64 ;;
    aarch64 | arm64) cpu=arm64 ;;
  esac
  spec="$(jq -r --arg os "$(detect_os)" --arg cpu "${cpu:-}" \
    '.[] | select(.name == "bgrep") | .install[$os][$cpu] // empty' "$BERCAIL_DEPS_JSON" 2>/dev/null)" || spec=""
  { ! deps_asked && [[ -n "$spec" ]] && maybe_mise_install bgrep "$spec"; } \
    || warn "missing bgrep, so desks search with rg: it installs with mise (https://mise.jdx.dev), on Linux, Apple silicon and Windows x64"
}

# The statechart skill checks TLA+ specs with tla-ts, a TLA+ model checker in
# TypeScript. It is opt-in ([bstack] statechart = true): off, nothing is
# installed. On, bercail installs it with npm from its own lockfile
# (lib/statechart), which pins every package by its sha512, and writes the CLI's
# path to STATECHART_ENV, where the skill's command reads it.
STATECHART_DIR="${BERCAIL_SHARE_DIR}/statechart"
STATECHART_ENV="${BERCAIL_SHARE_DIR}/statechart.env"

# tla-ts's CLI, installed from lib/statechart's lockfile. Nothing runs, and no
# network, when that lockfile is the one installed. npm ci works in a staging
# folder that replaces STATECHART_DIR only once it succeeds, so a failed install
# never looks like a finished one.
_statechart_tla_ts() {
  local src new="$STATECHART_DIR.new" cli="node_modules/tla-ts/dist/cli.js"
  src="$(install_src_dir)/lib/statechart"
  if [[ -r "$STATECHART_DIR/$cli" ]] && cmp -s "$src/package-lock.json" "$STATECHART_DIR/package-lock.json"; then
    printf '%s' "$STATECHART_DIR/$cli"
    return 0
  fi
  info "installing tla-ts with npm ci (lib/statechart/package-lock.json)" >&2
  [[ "$DRY_RUN" -eq 0 ]] || return 0
  rm -rf "$new"
  ensure_dir "$new"
  if ! cp "$src/package.json" "$src/package-lock.json" "$new/" \
    || ! npm ci --prefix "$new" --ignore-scripts --omit=dev --no-audit --no-fund --no-update-notifier >&2 \
    || [[ ! -r "$new/$cli" ]]; then
    rm -rf "$new"
    return 1
  fi
  rm -rf "$STATECHART_DIR"
  mv "$new" "$STATECHART_DIR" || return 1
  printf '%s' "$STATECHART_DIR/$cli"
}

# Lean 4 for the skill's proofs: the version lib/deps.json knows, from the release
# upstream's statechart pins by sha256 (skills/statechart/scripts/lean/toolchain.ts),
# through mise's http backend. Prints the toolchain's root, the LEAN_SYSROOT
# upstream reads. Nothing downloads when mise has it already.
_statechart_lean() {
  local version spec root bin
  version="$(jq -r '.[] | select(.name == "lean") | .known' "$BERCAIL_DEPS_JSON")" || return 1
  # shellcheck disable=SC2016 # node code.
  spec="$(node --disable-warning=ExperimentalWarning --input-type=module -e '
    const t = await import(process.argv[1]);
    const platform = t.platformKeyOf(process);
    const tool = platform && t.miseLeanTool({ version: `v${process.argv[2]}`, platform });
    if (!tool) process.exit(1);
    console.log(tool);' "$(install_src_dir)/skills/statechart/scripts/lean/toolchain.ts" "$version")" \
    || { warn "statechart: upstream's statechart has no Lean $version for this machine"; return 1; }
  if ! root="$(mise where "$spec" 2>/dev/null)"; then
    info "installing Lean $version with mise (about 3 GB)" >&2
    [[ "$DRY_RUN" -eq 0 ]] || return 0
    mise install "$spec" >&2 && root="$(mise where "$spec")" || return 1
  fi
  # The archive's own folder, or its contents, as mise unpacked it.
  for bin in "$root/bin" "$root"/*/bin; do
    if [[ -x "$bin/lean" && -x "$bin/lake" ]]; then
      printf '%s' "${bin%/bin}"
      return 0
    fi
  done
  return 1
}

# [bstack] statechart on: tla-ts and Lean 4, and where each is in STATECHART_ENV.
# Lean is only for proofs: without it, a warning, and the TLA+ check still runs.
# Off: no file and no tla-ts, so the skill's command says how to turn it on.
ensure_statechart_tools() {
  local cli lean=""
  if ! statechart_enabled; then
    [[ ! -e "$STATECHART_ENV" ]] || run rm -f "$STATECHART_ENV"
    [[ ! -e "$STATECHART_DIR" ]] || run rm -rf "$STATECHART_DIR"
    return 0
  fi
  dep_present npm \
    || { warn "statechart: no npm on PATH: install Node.js 22.18 or later (it brings npm), then run bercail reconfigure"; return 1; }
  cli="$(_statechart_tla_ts)" \
    || { warn "statechart: npm could not install tla-ts: fix what npm says above, then run bercail reconfigure"; return 1; }
  if ! has_mise; then
    warn "statechart: no mise, so no Lean 4 for proofs (the TLA+ check works without it): install mise (https://mise.jdx.dev), then run bercail reconfigure"
  elif ! lean="$(_statechart_lean)"; then
    warn "statechart: mise could not install Lean 4 (the TLA+ check works without it): fix what mise says above, then run bercail reconfigure"
    lean=""
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would write $STATECHART_ENV"
    return 0
  fi
  ensure_dir "$(dirname "$STATECHART_ENV")"
  {
    printf 'TLA_TS=%s\n' "$cli"
    [[ -z "$lean" ]] || printf 'LEAN_SYSROOT=%s\n' "$lean"
  } >"$STATECHART_ENV"
  info "statechart: tla-ts $cli${lean:+, Lean $lean}"
}

# Only when [bstack] statechart is on: the tla-ts and the Lean the skill's
# command will use, and the node that runs it.
_doctor_statechart() {
  local cli lean
  statechart_enabled || return 0
  cli="$(sed -n 's/^TLA_TS=//p' "$STATECHART_ENV" 2>/dev/null)"
  lean="$(sed -n 's/^LEAN_SYSROOT=//p' "$STATECHART_ENV" 2>/dev/null)"
  if [[ ! -r "$cli" ]]; then
    log "  missing  statechart's tla-ts ([bstack] statechart = true; run bercail reconfigure)"
    return 1
  fi
  if ! dep_present node; then
    log "  missing  node, which runs statechart's tla-ts (install Node.js 22.18 or later)"
    return 1
  fi
  if [[ -z "$lean" || ! -x "$lean/bin/lean" || ! -x "$lean/bin/lake" ]]; then
    log "  missing  statechart's Lean 4, for proofs; the TLA+ check works without it (install mise, then run bercail reconfigure)"
    return 1
  fi
  log "  ok  statechart (tla-ts $cli; Lean $lean)"
}

# The tools lib/deps.json lists, by the compiled install (src/commands/install.ts)
# when mise is here and this tree's compiled bercail runs. A curl install without
# node cannot run its bercail.mjs, and without mise the compiled install has no
# way to most tools: both take the bash cascade below.
install_dependencies() {
  info "checking dependencies..."
  # Herdr's installer puts hc there, and the compiled install looks for it after.
  [[ "${DRY_RUN:-0}" -eq 1 ]] || mkdir -p "$HOME/.local/bin"
  # Homebrew first (macOS fallback), then mise shims so they win on PATH.
  ensure_brew_on_path || true
  ensure_mise_shims

  if has_mise && run_compiled version </dev/null >/dev/null 2>&1; then
    install_dependencies_compiled
    return
  fi
  info "installing with bash: the compiled install needs mise, and node for a curl install's bercail"
  install_herdr_app || true
  install_dep git || true
  install_worktrunk_binary || true
  install_beads_binary || true
  install_dep fzf || true
  install_dep jq || true
}

# Its questions are read from the terminal, never stdin: under curl | bash,
# stdin is the rest of the script. No terminal, or the post-update hook, is no.
# A tool still missing is reported there, and the install goes on, as in bash.
install_dependencies_compiled() {
  local tty=/dev/null
  local -a args=()
  [[ "${YES:-0}" -ne 1 ]] || args+=(--yes)
  [[ "${DRY_RUN:-0}" -ne 1 ]] || args+=(--dry-run)
  if [[ "${BERCAIL_NO_PROMPT:-0}" != 1 ]] && { : </dev/tty; } 2>/dev/null; then
    tty=/dev/tty
  fi
  run_compiled install "${args[@]}" <"$tty" || true
  BERCAIL_DEPS_ASKED=1
  # mise's shims, made by its first install, for the deploy after it.
  ensure_mise_shims
  hash -r 2>/dev/null || true
}

# A client runs only the Herdr app and the mods; jq merges their keys.
install_client_dependencies() {
  info "checking dependencies..."
  ensure_brew_on_path || true
  ensure_mise_shims
  install_herdr_app || true
  install_dep jq || true
}

_doctor_configured_bin() {
  local cmd="$1" role="$2"
  local path
  [[ -n "$cmd" ]] || return 0
  if ! dep_present "$cmd"; then
    log "  missing  $cmd (configured $role command)"
    return 1
  fi
  path="$(command -v "$cmd")"
  log "  ok  $cmd ($path) (configured $role)"
}

# $3, when given, is what the config names this command for (review).
_doctor_versioned_bin() {
  local cmd="$1" min="$2" role="${3:-}"
  local path output found
  [[ -n "$cmd" ]] || return 0
  if ! dep_present "$cmd"; then
    log "  missing  $cmd${role:+ (configured $role command)}"
    return 1
  fi
  path="$(command -v "$cmd")"
  output="$("$cmd" --version 2>/dev/null || true)"
  if found="$(parse_version "$output")" && [[ -n "$found" ]]; then
    if version_at_least "$found" "$min"; then
      log "  ok  $cmd ($path; found $found, required >=$min)${role:+ (configured $role)}"
      return 0
    fi
    log "  outdated  $cmd ($path; found $found, required >=$min)${role:+ (configured $role)}"
    return 1
  fi
  log "  ok  $cmd ($path)${role:+ (configured $role)}"
}

doctor_dependencies() {
  local missing=0 cmd
  for cmd in herdr-app hc git wt bd fzf jq bgrep; do
    if [[ "$cmd" == wt ]]; then
      _doctor_versioned_bin wt "$(dep_min worktrunk)" || missing=$((missing + 1))
    elif dep_present "$cmd"; then
      log "  ok  $cmd ($(command -v "$cmd"))"
    else
      log "  missing  $cmd"
      missing=$((missing + 1))
    fi
  done
  if ! dep_present herdr-app && dep_present herdr; then
    log "  wrong  herdr is the Herdr terminal; bercail needs the Herdr app (herdr-app) from https://herdr.dev"
  fi
  local review_bin
  review_bin="$(_layout_review_bin)"
  case "$review_bin" in
    tuicr|"")
      _doctor_versioned_bin tuicr "$(dep_min tuicr)" review || missing=$((missing + 1))
      ;;
    *)
      _doctor_configured_bin "$review_bin" review || missing=$((missing + 1))
      ;;
  esac
  if dep_present pi; then
    log "  ok  pi ($(command -v pi))"
  else
    log "  missing  pi (the desk agent; mise use -g pi)"
    missing=$((missing + 1))
  fi
  _doctor_statechart || missing=$((missing + 1))
  return "$missing"
}
