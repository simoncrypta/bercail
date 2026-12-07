#!/usr/bin/env bash
# shellcheck shell=bash

# An update that replaces the CLI running it is the old release's code copying
# the new release's files: old steps, and old lists that do not name what the
# new release added. Start again on the new CLI, whose update runs the source
# tree's own bercail (update_from_tree in bin/bercail). Once per update. Only a
# tree whose bin/bercail links to the installed one gets here: update_from_tree
# does not exec it, and the installed CLI copies that tree's libs.
restart_update() {
  [[ -z "${BERCAIL_UPDATE_RESTARTED:-}" ]] || return 0
  local -a args=(update)
  local lib rel
  # The libs v0.14.0's list leaves out, which the new ones load. Fetched with its
  # own deploy_install_file, so a restart whose download fails still runs.
  lib="$(dirname "${BASH_SOURCE[0]}")"
  for rel in skills/handoff/scripts/toml.sh skills/handoff/scripts/pi-log.sh lib/shep-context.sh lib/describe.sh lib/desk-secret.sh lib/deps.json; do
    deploy_install_file "$rel" "$lib/${rel##*/}" || warn "could not fetch $rel; run bercail update again"
  done
  [[ "${FORCE:-0}" -ne 1 ]] || args+=(--force)
  # The release v0.14.0 already resolved, so both halves read the same one.
  if [[ -z "${BERCAIL_REF:-}" && "${GITHUB_RAW_BASE:-}" == https://raw.githubusercontent.com/simoncrypta/bercail/?* ]]; then
    export BERCAIL_REF="${GITHUB_RAW_BASE#https://raw.githubusercontent.com/simoncrypta/bercail/}"
  fi
  info "restarting the update on the new bercail"
  BERCAIL_UPDATE_RESTARTED=1 exec bash "$LOCAL_BIN/bercail" "${args[@]}"
}

# deploy_configs loads this file again once the lib/ on disk is no longer the
# one it runs from. v0.14.0 does it on every update, right after copying lib/.
# Nothing below this line may run in that process: its names are the old release's.
if [[ "${FUNCNAME[1]:-}" == deploy_configs ]]; then
  restart_update
fi

default_user_config() {
  cat <<'EOF'
[layout]
review = "tuicr"
# Open Review when the desk agent finishes (`tuicr -w`: uncommitted changes
# only, watching; agents stage and do not commit). Someone else's PR uses `tuicr pr`.
# Set false to open Review only with Ctrl+Shift+R.
auto_review = true

[bstack]
# Pi with your own logins. `bercail bstack setup` shows what's missing.
# A model per provider. Empty: auto, the newest model of each connected plan
# (re-picked on bercail update). Set a provider/model id to pin one; :high sets its level.
claude = ""
gpt = ""
# Reasoning effort of auto models: low, medium, high, xhigh, max, or none (the
# provider's default). A model without that level gets the next one down.
effort = "high"
# Which provider each role uses: claude, gpt, or a full model id. The judge on
# gpt takes claude until ChatGPT is connected.
lead = "claude"
build = "claude"
judge = "gpt"
# true: the statechart skill, with the tla-ts (npm) and Lean 4 (mise, about 3 GB) it
# needs, installed on the next bercail reconfigure or update. It checks TLA+ models
# of stateful changes, and proves them in Lean.
statechart = false
EOF
}

# [layout] review, or tuicr. toml.sh is sourced here, not at the top: a v0.14.0
# updater sources this file before lib/toml.sh is on disk.
read_layout_review() {
  local review="tuicr"
  if [[ -r "$BERCAIL_USER_CONFIG" ]]; then
    # shellcheck source=lib/toml.sh
    source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
    review="$(toml_value "$BERCAIL_USER_CONFIG" layout review tuicr)"
  fi
  [[ "$review" == hunk ]] && review="hunk diff"
  printf '%s' "$review"
}

# [bstack] statechart = true: the statechart skill, its tla-ts and Lean.
statechart_enabled() {
  [[ -r "$BERCAIL_USER_CONFIG" ]] || return 1
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  [[ "$(toml_value "$BERCAIL_USER_CONFIG" bstack statechart false)" == true ]]
}

# Every key bercail reads in config.toml, one "section key" a line; the example
# in docs/config.md shows the same ones, and so does src/platform/config.ts's
# Schema (tests/config.test.ts). [git] takes a repo path as its key,
# and each [policy."<repo>"] and [desk_secrets."<repo>"] takes its own keys.
BERCAIL_CONFIG_KEYS='layout review
layout auto_review
layout focus_follows_mouse
bstack claude
bstack fable
bstack gpt
bstack effort
bstack lead
bstack build
bstack judge
bstack statechart
shep compact_at
shep keep_recent
shep rollover
shep spawn_timeout
shep decision_timeout
tests slots
todo backend
todo.basecamp account
todo.basecamp project
todo.basecamp todolist
herdr backend
policy push
policy integrate
policy pr_draft
policy release
policy agent_may_release
policy merge_reversible
policy rebase_keeps_pick
policy rules
desk_secrets op_service_account
routine run
routine command
routine at
routine every
routine repo
routine label
routine source
routine source_command'

# The name BERCAIL_CONFIG_KEYS lists a section's keys under, from its JSON path: a
# bare [policy] names no repo, nor a bare [routine] a routine, so nothing reads their keys.
# shellcheck disable=SC2016 # jq, not the shell
CONFIG_TABLE_JQ='def table: if IN(["policy"], ["desk_secrets"], ["routine"]) then ""
  elif length == 2 and (.[0] | IN("policy", "desk_secrets", "routine")) then .[0]
  else join(".") end;'

# bercail config set and unset change one key (_config_edit). get is compiled
# (src/commands/config.ts); bin/bercail sends it there.
cmd_config() {
  local usage="usage: bercail config get <section> <key> | set <section> <key> <value> [--dry-run] | unset <section> <key> [--dry-run]"
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  [[ "${1:-}" == set || "${1:-}" == unset ]] || die "$usage"
  config_flags "$usage" "$@"
  case "${CONFIG_ARGS[0]}:${#CONFIG_ARGS[@]}" in
    set:4 | unset:3) ;;
    *) die "$usage" ;;
  esac
  config_copy
  _config_edit "$CONFIG_COPY" "${CONFIG_ARGS[@]}"
  config_keep
}

# A config edit's flags, after its verb: --dry-run anywhere, as the guard reads it
# (never a value), and last, --expect SHA, which a guard card's worker adds.
# CONFIG_ARGS: the rest.
config_flags() {
  local usage="$1" arg
  local -a words=("${@:2}")
  local n=${#words[@]}
  CONFIG_DRY=0 CONFIG_EXPECT="" CONFIG_ARGS=()
  if ((n >= 2)) && [[ "${words[n - 2]}" == --expect ]]; then
    [[ "${words[n - 1]}" =~ ^[0-9a-f]{64}$ ]] || die "$usage"
    CONFIG_EXPECT="${words[n - 1]}"
    words=("${words[@]:0:n-2}")
  fi
  for arg in "${words[@]}"; do
    case "$arg" in
      --dry-run) CONFIG_DRY=1 ;;
      --expect) die "$usage" ;;
      *) CONFIG_ARGS+=("$arg") ;;
    esac
  done
}

# CONFIG_TARGET, the file config.toml is through any links; CONFIG_COPY, to edit,
# and CONFIG_WAS, as it was read (empty when there is none yet), gone when the
# command ends. Unless a dry run, one writer at a time from this read to its
# write, under flock; a card's write (--expect) does not go without it.
config_copy() {
  local fd
  if [[ "$CONFIG_DRY" -eq 0 ]] && command -v flock >/dev/null 2>&1; then
    mkdir -p "$BERCAIL_CONFIG_DIR"
    exec {fd}>>"$BERCAIL_CONFIG_DIR/config.lock"
    flock -x "$fd"
  elif [[ "$CONFIG_DRY" -eq 0 && -n "$CONFIG_EXPECT" ]]; then
    die "a card's config change needs flock, so no other bercail writes between its check and its write (util-linux on Linux, brew install flock on macOS)"
  fi
  # Nothing there, nor its folder: no link to follow yet.
  CONFIG_TARGET="$BERCAIL_USER_CONFIG"
  if [[ -e "$BERCAIL_USER_CONFIG" || -L "$BERCAIL_USER_CONFIG" ]]; then
    CONFIG_TARGET="$(realpath "$BERCAIL_USER_CONFIG" 2>/dev/null)" ||
      die "could not tell which file $BERCAIL_USER_CONFIG is through its links; nothing written"
  elif [[ -d "$BERCAIL_CONFIG_DIR" ]]; then
    CONFIG_TARGET="$(cd -P "$BERCAIL_CONFIG_DIR" && pwd -P)/config.toml"
  fi
  CONFIG_COPY="$(mktemp)" CONFIG_WAS="$(mktemp)" CONFIG_EXISTED=0
  # shellcheck disable=SC2064 # the copies' names now
  trap "rm -f '$CONFIG_COPY' '$CONFIG_WAS'" EXIT
  if [[ -f "$CONFIG_TARGET" ]]; then
    CONFIG_EXISTED=1
    cat "$CONFIG_TARGET" >"$CONFIG_WAS"
  fi
  cp "$CONFIG_WAS" "$CONFIG_COPY"
}

# Print how the edit changes config.toml, and write it unless a dry run. With
# --expect, only when the lines it adds and removes (or its unchanged line), under
# the file's name and the one it is through its links, hash to the ones a guard
# card showed (guard.ts pinConfigEdit). Not when the file changed or went since it
# was read; an editor that saves in the instant between that check and the write
# still loses its save. In place, not a rename: a link stays one, the mode stays.
config_keep() {
  local label="$BERCAIL_USER_CONFIG" out lines rc=0
  [[ "$CONFIG_TARGET" == "$label" ]] || label+=" -> $CONFIG_TARGET"
  if cmp -s "$CONFIG_WAS" "$CONFIG_COPY"; then
    out="unchanged: $label"
  else
    out="$(diff -u -L "$label" -L "$label" "$CONFIG_WAS" "$CONFIG_COPY")" || rc=$?
    [[ "$rc" -eq 1 ]] || die "could not diff the edit of $label"
  fi
  lines="$(grep '^[-+]' <<<"$out")" || lines="$out"
  [[ -z "$CONFIG_EXPECT" || "$(printf '%s' "$lines" | _skill_sha256 /dev/stdin)" == "$CONFIG_EXPECT" ]] ||
    die "$BERCAIL_USER_CONFIG changed since its card: this edit is now $lines; nothing written"
  log "$out"
  [[ "$CONFIG_DRY" -eq 0 ]] && ! cmp -s "$CONFIG_WAS" "$CONFIG_COPY" || return 0
  # A write comes from the person's terminal or a card's worker, never an agent's shell:
  # an agent's guard can predate the rule that puts its write on a card.
  [[ -n "$CONFIG_EXPECT" || -t 0 ]] ||
    die "config.toml is the person's: bercail changes it only from their terminal or on Shep's Decisions card, and this has no terminal; nothing written. An agent says in its report what should change, and Shep asks."
  if [[ -f "$CONFIG_TARGET" ]] && ! cmp -s "$CONFIG_TARGET" "$CONFIG_WAS" ||
    [[ "$CONFIG_EXISTED" -eq 1 && ! -f "$CONFIG_TARGET" ]]; then
    die "$BERCAIL_USER_CONFIG changed while bercail edited it; nothing written, run it again"
  fi
  mkdir -p "$(dirname "$CONFIG_TARGET")"
  cat "$CONFIG_COPY" >"$CONFIG_TARGET"
}

# Rewrite FILE's lines: delete LINE, put TEXT in its place, or add TEXT after it.
# TEXT through ENVIRON, since awk -v reads its backslashes.
_config_lines() {
  local file="$1" op="$2" line="$3" new
  new="$(mktemp)"
  CONFIG_TEXT="${4-}" awk -v op="$op" -v at="$line" '
    NR == at && op == "delete" { next }
    NR == at && op == "replace" { print ENVIRON["CONFIG_TEXT"]; next }
    { print }
    NR == at && op == "after" { print ENVIRON["CONFIG_TEXT"] }
  ' "$file" >"$new"
  cat "$new" >"$file"
  rm -f "$new"
}

# Drop the empty table whose header is line H (N: the next header's, 0 at the end):
# the header and the blank lines under it, and at the end the blank lines above
# it too, which a set put there. A comment in it, or on its header, keeps it.
_config_drop_table() {
  local file="$1" new
  new="$(mktemp)"
  awk -v h="$2" -v n="$3" '
    { l[NR] = $0 }
    END {
      to = n ? n - 1 : NR
      keep = l[h] ~ /#/
      for (i = h + 1; i <= to; i++) if (l[i] ~ /[^ \t]/) keep = 1
      from = h
      if (!n) while (from > 1 && l[from - 1] !~ /[^ \t]/) from--
      for (i = 1; i <= NR; i++) if (keep || i < from || i > to) print l[i]
    }' "$file" >"$new"
  cat "$new" >"$file"
  rm -f "$new"
}

# One line's key and value, as toml_records reads it alone; status 1 when it is
# no key = value line (a multi-line string's first line).
_config_line_record() {
  local got
  got="$(printf '%s\n' "$1" | _toml_awk records /dev/stdin | jq -c 'select(has("key")) | del(.line, .section)')"
  [[ -n "$got" ]] && printf '%s' "$got"
}

# What follows the value on LINE: the # comment the person wrote, and the space before it.
_config_comment() {
  local line="$1" whole i
  whole="$(_config_line_record "$line")" || return 0
  for ((i = 1; i < ${#line}; i++)); do
    [[ "${line:i:1}" == "#" ]] || continue
    if [[ "$(_config_line_record "${line:0:i}")" == "$whole" ]]; then
      [[ "${line:0:i}" =~ [[:blank:]]*$ ]]
      printf '%s' "${BASH_REMATCH[0]}${line:i}"
      return 0
    fi
  done
}

# Set (VALUE given) or unset one key of FILE, a copy of config.toml: only a key
# bercail reads, and only its line. true, false and whole numbers go in bare,
# anything else as a string. A new key goes at the end of its table, a new table
# at the end of the file; an unset drops a table left with nothing in it. It
# dies, naming the fix, on a key it cannot place, or when the file would read
# differently anywhere else.
_config_edit() {
  local file="$1" op="$2" section="$3" key="$4" value="${5-}"
  local path name want="" keytext valtext before after headers lines text last next
  path="$(toml_section "$section")" && [[ "$path" != "[]" ]] ||
    die "$section is not a table name; write it as a header names it: shep, routine.deps, 'policy.\"~/Work/a\"'"
  name="$(jq -r --arg key "$key" "$CONFIG_TABLE_JQ"' if . == ["git"] then "git" else "\(table) \($key)" end' <<<"$path")"
  [[ "$name" == git ]] || grep -qxF -- "$name" <<<"$BERCAIL_CONFIG_KEYS" ||
    die "bercail reads no [$section] $key; docs/config.md lists the keys it reads"
  if [[ "$key" =~ ^[A-Za-z0-9_-]+$ ]]; then keytext="$key"; else keytext="$(jq -nj --arg k "$key" '$k | tojson')"; fi
  if [[ "$op" == set ]]; then
    if [[ "$value" =~ ^(true|false|-?(0|[1-9][0-9]*))$ ]]; then valtext="$value"; else valtext="$(jq -nj --arg v "$value" '$v | tojson')"; fi
    want="$valtext"
  fi
  before="$(toml_records "$file" | jq -c --argjson s "$path" --arg k "$key" 'select(.section != $s or .key != $k) | del(.line)')"
  headers="$(toml_tables "$file" | jq -r --argjson s "$path" 'select(.section == $s) | .line')"
  lines="$(toml_records "$file" | jq -r --argjson s "$path" --arg k "$key" 'select(.section == $s and .key == $k) | .line')"
  [[ "$(wc -l <<<"$headers")" -le 1 && "$(wc -l <<<"$lines")" -le 1 ]] ||
    die "[$section] or its $key appears twice in $BERCAIL_USER_CONFIG; remove one by hand first"
  if [[ -n "$lines" ]]; then
    text="$(sed -n "${lines}p" "$file")"
    [[ "$(_config_line_record "$text" | jq -r .key)" == "$key" ]] ||
      die "[$section] $key is a multi-line value in $BERCAIL_USER_CONFIG; change it by hand"
    [[ "$op" == unset ]] || ! _config_line_record "$text" | jq -e '.value | type == "array"' >/dev/null ||
      die "[$section] $key is an array in $BERCAIL_USER_CONFIG; change it by hand"
    if [[ "$op" == set ]]; then
      [[ "$text" =~ ^[[:blank:]]* ]]
      _config_lines "$file" replace "$lines" "${BASH_REMATCH[0]}$keytext = $valtext$(_config_comment "$text")"
    else
      _config_lines "$file" delete "$lines"
    fi
  elif [[ "$op" == set && -n "$headers" ]]; then
    last="$(toml_records "$file" | jq -r --argjson s "$path" 'select(.section == $s) | .line' | tail -n 1)"
    _config_lines "$file" after "${last:-$headers}" "$keytext = $valtext"
  elif [[ "$op" == set ]]; then
    [[ ! -s "$file" || -z "$(tail -c 1 "$file")" ]] || printf '\n' >>"$file"
    [[ ! -s "$file" ]] || printf '\n' >>"$file"
    printf '[%s]\n%s = %s\n' "$(jq -r 'map(if test("^[A-Za-z0-9_-]+$") then . else tojson end) | join(".")' <<<"$path")" \
      "$keytext" "$valtext" >>"$file"
  fi
  if [[ "$op" == unset && -n "$headers" ]] &&
    ! toml_records "$file" | jq -e --argjson s "$path" 'select(.section == $s)' >/dev/null; then
    next="$(toml_tables "$file" | jq -r --argjson h "$headers" 'select(.line > $h) | .line' | head -n 1)"
    _config_drop_table "$file" "$headers" "${next:-0}"
  fi
  after="$(toml_records "$file" | jq -c --argjson s "$path" --arg k "$key" 'select(.section != $s or .key != $k) | del(.line)')"
  [[ "$before" == "$after" && "$(toml_get "$file" "$section" "$key" 2>/dev/null)" == "$want" ]] ||
    die "could not change [$section] $key alone in $BERCAIL_USER_CONFIG; change it by hand"
}

# config.toml keys that nothing reads (a key from an older release, a typo),
# [git] values that are no backend, and lines the reader cannot take. Each one
# changes nothing without a word, so doctor names it; it is not a failure.
doctor_config() {
  local line
  [[ -f "$BERCAIL_USER_CONFIG" ]] || return 0
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  while IFS= read -r line; do
    log "  $line"
  done < <(toml_records "$BERCAIL_USER_CONFIG" | jq -r --arg known "$BERCAIL_CONFIG_KEYS" "$CONFIG_TABLE_JQ"'
    def name: if test("^[A-Za-z0-9_-]+$") then . else tojson end;
    ($known | split("\n")) as $known
    | if has("error") then "unread  config.toml line \(.line): \(.error)"
      elif .section == ["git"] then
        (.value // .raw) as $v
        | select($v | IN("gh", "gt", "origin", "entire") | not)
        | "unknown  [git] \(.key | name) = \($v) (use gh, gt, origin, or entire)"
      else
        "\(.section | table) \(.key)" as $name
        | select($known | index($name) | not)
        | "unknown  [\(.section | map(name) | join("."))] \(.key) (nothing reads it)"
      end' | awk '!seen[$0]++')
}

# shellcheck disable=SC2034 # Read by the installer that sources this library.
RECONFIGURE=0

# The Herdr app half of bercail: the bercail layout, its mods (the desk, Shep's
# view, the spaces list that switches to a space, the agents list, which also
# lists each desk and opens agents in a dialog, and the pane header that can make
# focus follow the mouse), and its keys.
# Paths are relative to bercail/ (the shared layout folder) in the source and to the app's home.
HERDR_APP_LAYOUT="layouts/bercail.json"
HERDR_APP_MODS=(bercail-desk bercail-shep bercail-spaces bercail-agents bercail-review bercail-pane)
HERDR_APP_MOD_FILES=(mods/bercail-desk/main.js mods/bercail-desk/mod.json
  mods/bercail-shep/main.js mods/bercail-shep/mod.json
  mods/bercail-spaces/main.js mods/bercail-spaces/mod.json mods/bercail-spaces/LICENSE-APACHE
  mods/bercail-agents/main.js mods/bercail-agents/mod.json mods/bercail-agents/LICENSE-APACHE
  mods/bercail-review/main.js mods/bercail-review/mod.json
  mods/bercail-pane/main.js mods/bercail-pane/mod.json mods/bercail-pane/follow.js mods/bercail-pane/LICENSE mods/bercail-pane/LICENSE-APACHE)
HERDR_APP_KEYS_SECTION="layout:bercail"

# The app rewrites its layout file (the desk mod adds a block per desk with
# layout.set), so the layout is copied only when missing or when bercail ships
# a new one. The last shipped copy is kept to tell the two apart.
_herdr_app_shipped_layout() {
  printf '%s/herdr-app/%s' "$BERCAIL_SHARE_DIR" "$HERDR_APP_LAYOUT"
}

# The layout without what the app changes at run time: the desks' and Shep's blocks
# (and the shared agent block of older layouts), which stack child shows, which view
# shows, and column weights.
_herdr_app_layout_shape() {
  jq -S 'walk(if type == "object" then
      del(.active)
      | if .id == "shep" or .id == "work" then del(.hidden) else . end
      | if .id == "agent-stack" then .children |= map(select(.id != "agent" and (.id | startswith("desk-") | not))) else . end
      | if .id == "shep-stack" then .children |= map(select(.id == "shep-empty")) else . end
      | if (.size | type) == "object" then del(.size.weight) else . end
    else . end)' "$1" 2>/dev/null
}

# The shipped layout ($1) with the desk blocks of the app's copy ($2) in its agent
# stack, and the desk it showed: a running desk mod doesn't add a block it added before.
_herdr_app_layout_with_desks() {
  jq --slurpfile live "$2" '
    [$live[0] | .. | objects | select(.id == "agent-stack")][0] as $old
    | [$old.children[]? | select(.id // "" | startswith("desk-"))] as $desks
    | $old.active as $shown
    | walk(if type == "object" and .id == "agent-stack" then
        .children += $desks
        | if any(.children[]; .id == $shown) then .active = $shown else . end
      else . end)' "$1" 2>/dev/null
}

deploy_herdr_app_layout() {
  local dest="$HERDR_APP_CONFIG_DIR/$HERDR_APP_LAYOUT" shipped new
  shipped="$(_herdr_app_shipped_layout)"
  new="$(mktemp)"
  if ! DRY_RUN=0 deploy_install_file "bercail/$HERDR_APP_LAYOUT" "$new" >/dev/null; then
    rm -f "$new"
    warn "could not read the shipped bercail layout"
    return 1
  fi
  if [[ "$FORCE" -ne 1 && -f "$dest" ]]; then
    if [[ -f "$shipped" ]] && cmp -s "$new" "$shipped"; then
      info "unchanged: $dest (layout changes made in the app stay)"
      rm -f "$new"
      return 0
    fi
    if [[ ! -f "$shipped" ]] && ! cmp -s "$new" "$dest"; then
      if [[ "$(_herdr_app_layout_shape "$new")" == "$(_herdr_app_layout_shape "$dest")" ]]; then
        # bercail's layout as the app left it: adopt it, keep the app's values.
        info "unchanged: $dest (layout changes made in the app stay)"
        [[ "$DRY_RUN" -eq 1 ]] || DRY_RUN=0 copy_file "$new" "$shipped" >/dev/null
      else
        info "keeping existing $dest (bercail update --force replaces it)"
      fi
      rm -f "$new"
      return 0
    fi
  fi
  local out="$new" merged
  merged="$(mktemp)"
  if [[ -f "$dest" ]] && _herdr_app_layout_with_desks "$new" "$dest" >"$merged"; then
    out="$merged"
  fi
  copy_file "$out" "$dest"
  [[ "$DRY_RUN" -eq 1 ]] || copy_file "$new" "$shipped" >/dev/null
  rm -f "$new" "$merged"
}

# keys.json is the person's, and Herdr adds no new default keys to one that was edited:
# bercail owns only the keys it ships (layout:bercail, and Herdr's own defaults) that are
# still as it last shipped them. The last shipped file is kept to tell the two apart; with
# none kept, every section is the person's own.
_herdr_app_shipped_keys() {
  printf '%s/herdr-app/keys.json' "$BERCAIL_SHARE_DIR"
}

# The keys bercail ships: Herdr's defaults for this OS, copied from herdr-app's
# defaults/keys*.json, under bercail's own (layout:bercail, and terminal Ctrl+Shift+C/V,
# which macOS's defaults lack). Herdr reads keys.json as the whole keymap, so without
# them a file bercail starts has no Ctrl+Shift+T or Ctrl+Shift+L.
_herdr_app_keys_ours() {
  local src defaults=keys.json
  src="$(install_src_dir)"
  [[ "$(detect_os)" != macos ]] || defaults=keys.macos.json
  jq -s '.[0] * .[1]' "$src/bercail/herdr-keys/$defaults" "$src/bercail/keys.json"
}

# The keys bercail ships now and the ones it shipped last, compact, one per line. With no
# keys.json (never made, or set aside by Herdr's reset), nothing was shipped to it.
_herdr_app_keys_sections() {
  local ours="$1" shipped
  shipped="$(_herdr_app_shipped_keys)"
  jq -c . "$ours" || return 1
  if [[ -f "$shipped" && -f "$HERDR_APP_CONFIG_DIR/keys.json" ]]; then
    jq -c . "$shipped" || return 1
  else
    printf '{}\n'
  fi
}

# Merge each section bercail ships into keys.json (stdin), per key:
# - still as bercail last shipped it: bercail's now (or gone, when bercail dropped it);
# - changed or added by the person: theirs;
# - removed by the person: stays removed, unless bercail binds it to something new;
#   a section removed after bercail shipped it stays removed.
# A missing layout:bercail comes back whole. bercail adds no key the section already
# binds under another spelling (shift-ctrl-t, ctrl-T: Herdr reads both as ctrl-shift-t),
# or as the first keystroke of a sequence (ctrl-insert x).
# To terminal, it adds no key another section binds, in the file or in what it ships:
# terminal wins over them all, so it would take it (Herdr's ctrl-shift-f search would
# take layout:bercail's files).
_herdr_app_keys_merge() {
  local mac=false
  [[ "$(detect_os)" != macos ]] || mac=true
  jq --arg layout "$HERDR_APP_KEYS_SECTION" --argjson new "$1" --argjson old "$2" --argjson mac "$mac" '
    # A key as Herdr reads it (gpui Keystroke::parse): modifiers in any order and case.
    def chord: [scan("\\S+")] | map(
        (if endswith("-") then [(.[:-1] | split("-") | map(select(. != ""))), "-"]
         else split("-") | [.[:-1], .[-1]] end) as [$mods, $key]
        | ($mods | map(ascii_downcase | if . == "secondary" then (if $mac then "cmd" else "ctrl" end)
            elif . == "super" or . == "win" then "cmd" else . end)) as $m
        | if ($key | test("^[A-Z]$")) then ($m + ["shift"] | unique) + [$key | ascii_downcase]
          else ($m | unique) + [$key | ascii_downcase] end
        | join("-")) | join(" ");
    # Whether a chord is one of $chords, or the first keystrokes of one.
    def clash($chords): . as $c | any($chords[]; . == $c or startswith($c + " "));
    . as $file
    | reduce ($new | keys_unsorted[]) as $s (.;
      $new[$s] as $n | ($old[$s] // {}) as $o
      | if $s == $layout and .[$s] == null then .[$s] = $n
        elif .[$s] == null and ($old | has($s)) then .
        else
          (.[$s] // {}) as $mine
          | ([$mine | keys[] | chord]
            + if $s != "terminal" then [] else [$file, $new | to_entries[] | select(.key != $s) | .value | objects | keys[] | chord] end) as $taken
          | (reduce (($n + $o + $mine) | keys_unsorted[]) as $k ({};
              if ($mine | has($k)) then
                if ($o | has($k)) and $mine[$k] == $o[$k] then
                  if ($n | has($k)) then .[$k] = $n[$k] else . end
                else .[$k] = $mine[$k] end
              elif ($n | has($k)) and (($o | has($k) | not) or $o[$k] != $n[$k]) and ($k | chord | clash($taken) | not) then
                .[$k] = $n[$k]
              else . end)) as $merged
          | if .[$s] == null and $merged == {} then . else .[$s] = $merged end
        end)'
}

deploy_herdr_app_keys() {
  local keys="$HERDR_APP_CONFIG_DIR/keys.json" ours tmp base new old
  ours="$(mktemp)"
  tmp="$(mktemp)"
  base="$keys"
  if [[ ! -f "$keys" ]]; then
    base="$(mktemp)"
    printf '{}\n' >"$base"
  fi
  if ! _herdr_app_keys_ours >"$ours" \
    || ! { read -r new && read -r old; } < <(_herdr_app_keys_sections "$ours") \
    || ! _herdr_app_keys_merge "$new" "$old" <"$base" >"$tmp"; then
    warn "could not merge bercail's keys into $keys; copy its sections from bercail/keys.json and bercail/herdr-keys"
    rm -f "$ours" "$tmp"
    [[ "$base" == "$keys" ]] || rm -f "$base"
    return 0
  fi
  [[ "$base" == "$keys" ]] || rm -f "$base"
  if [[ -f "$keys" ]] && jq -e --slurpfile new "$tmp" '. == $new[0]' "$keys" >/dev/null 2>&1; then
    info "unchanged: $keys (bercail's keys)"
  else
    info "install: $keys (bercail's keys)"
    [[ "$DRY_RUN" -eq 1 ]] || cp "$tmp" "$keys"
  fi
  [[ "$DRY_RUN" -eq 1 ]] || DRY_RUN=0 copy_file "$ours" "$(_herdr_app_shipped_keys)" >/dev/null
  [[ "$DRY_RUN" -eq 1 ]] || _herdr_app_keys_conflicts "$keys" "$ours" | while IFS= read -r line; do warn "$line"; done
  rm -f "$ours" "$tmp"
}

# What keeps a bercail key from doing bercail's thing in the bercail layout, one per
# line: the person's own value in the section, a key missing from it, or a `terminal`
# key (that section wins whenever a terminal has the keyboard). $2: bercail's keys.json.
_herdr_app_keys_conflicts() {
  local keys="$1" ours="$2"
  [[ -f "$keys" && -f "$ours" ]] || return 0
  jq -r --arg s "$HERDR_APP_KEYS_SECTION" --slurpfile ours "$ours" '
    ($ours[0][$s] // {}) as $new | (.[$s] // {}) as $mine | (.terminal // {}) as $term
    | $new | to_entries[] | .key as $k | .value as $v
    | if ($term | has($k)) then "key \($k): the terminal section binds it to \($term[$k]) (bercail: \($v))"
      elif ($mine | has($k) | not) then "key \($k): not in \($s) (bercail: \($v))"
      elif $mine[$k] != $v then "key \($k): yours is \($mine[$k]) (bercail: \($v))"
      else empty end' "$keys" 2>/dev/null
}

# herdr-app check loads each mod once, and the spaces mod asks hc for machines
# as it loads, which starts a core when none runs. So the check runs with an
# hc that answers nothing: a link to false in a folder of its own, put first on
# PATH. Where that cannot be made, or PATH would not find it first, the check
# is skipped: a deploy never starts or asks a core. A subshell, so the folder
# goes on any exit.
check_herdr_app_mods() (
  local nohc rel
  nohc="$(mktemp -d)" || { warn "skipped checking the Herdr mods: no folder for a private hc"; exit 0; }
  trap 'rm -rf "$nohc"' EXIT
  if [[ "$nohc" == *:* ]] || ! ln -s "$(type -P false)" "$nohc/hc" \
    || [[ "$(PATH="$nohc:$PATH" command -v hc)" != "$nohc/hc" ]]; then
    warn "skipped checking the Herdr mods: no private hc to give them in $nohc"
    exit 0
  fi
  for rel in "${HERDR_APP_MODS[@]}"; do
    PATH="$nohc:$PATH" herdr-app check "$HERDR_APP_CONFIG_DIR/mods/$rel" >/dev/null 2>&1 \
      || warn "herdr-app check failed for the $rel mod: this Herdr app may not load it; update Herdr, then run bercail update"
  done
)

deploy_herdr_app() {
  local rel
  if ! command -v herdr-app >/dev/null 2>&1; then
    warn "Herdr app not found: install it from https://herdr.dev, then run: bercail update"
    return 0
  fi
  ensure_dir "$HERDR_APP_CONFIG_DIR"
  deploy_herdr_app_layout || true
  for rel in "${HERDR_APP_MOD_FILES[@]}"; do
    deploy_install_file "bercail/$rel" "$HERDR_APP_CONFIG_DIR/$rel"
  done
  deploy_herdr_app_keys || true
  [[ "$DRY_RUN" -eq 1 ]] || check_herdr_app_mods
  info "Herdr app: switch to the bercail layout with Ctrl+Shift+L"
}

# No install-time picker. The desk runs bstack's Pi lead.
prompt_user_config() {
  if [[ -f "$BERCAIL_USER_CONFIG" ]]; then
    info "using existing config: $BERCAIL_USER_CONFIG (review: $(read_layout_review))"
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would write default $BERCAIL_USER_CONFIG"
    return 0
  fi
  ensure_dir "$BERCAIL_CONFIG_DIR"
  default_user_config >"$BERCAIL_USER_CONFIG"
  info "saved default config to $BERCAIL_USER_CONFIG"
}

deploy_tree() {
  local src="$1"
  local dest="$2"
  [[ -d "$src" ]] || return 0
  ensure_dir "$dest"
  while IFS= read -r -d '' file; do
    local sub="${file#"$src"/}"
    copy_file "$file" "$dest/$sub"
  done < <(find "$src" -type f -print0)
}

deploy_install_file() {
  copy_file "$(install_src_dir)/$1" "$2"
}

deploy_bercail_config() {
  local src file sub
  src="$(install_src_dir)"
  while IFS= read -r -d '' file; do
    sub="${file#"$src/config/bercail"/}"
    [[ "$sub" == "config.toml" ]] && continue
    copy_file "$file" "$BERCAIL_CONFIG_DIR/$sub"
  done < <(find "$src/config/bercail" -type f -print0 2>/dev/null)
  # The webhook sink example went with the sinks; a user's notify.d stays.
  run rm -f "$BERCAIL_CONFIG_DIR/notify.sink.example"
}

deploy_lib() {
  deploy_tree "$(install_src_dir)/lib" "${BERCAIL_SHARE_DIR}/lib"
  # Installed lib/ has no adjacent skills tree.
  deploy_install_file "skills/handoff/scripts/git-backend.sh" "${BERCAIL_SHARE_DIR}/lib/git-backend.sh"
  deploy_install_file "skills/handoff/scripts/pi-log.sh" "${BERCAIL_SHARE_DIR}/lib/pi-log.sh"
  deploy_install_file "skills/handoff/scripts/toml.sh" "${BERCAIL_SHARE_DIR}/lib/toml.sh"
  deploy_build_id
  deploy_compiled
}

# The commit the tree just copied is, beside the installed lib/ that
# bercail_build_id reads. Every deploy writes it, unknown included, so none
# keeps an earlier one's.
deploy_build_id() {
  local tmp
  tmp="$(mktemp)" || return 1
  tree_build_id "$(install_src_dir)" >"$tmp"
  copy_file "$tmp" "${BERCAIL_SHARE_DIR}/build-id" || { rm -f "$tmp"; return 1; }
  rm -f "$tmp"
}

# The compiled bercail run_compiled finds beside the installed lib/: a release's
# libexec/ as it is, else from a clone a bundle of src/ (vp pack, after npm ci).
# A tree with neither leaves none, never an older one.
deploy_compiled() {
  local src dest="${BERCAIL_SHARE_DIR}/libexec" out log node files rel
  local -a rels=()
  src="$(install_src_dir)"
  if [[ -d "$src/libexec" ]]; then
    # Only what this release has: an earlier install's binary would run first.
    # A listing that fails is not an empty release: keep what runs now.
    # Not its bash for macOS: that one goes to BERCAIL_BASH_DIR (deploy_bash_runtime).
    if ! files="$(cd "$src/libexec" && find . -type f ! -path './bash/*')"; then
      warn "cannot list $src/libexec, so the compiled bercail was not updated; fix its permissions and install again"
      return 1
    fi
    [[ -z "$files" ]] || mapfile -t rels <<<"$files"
    rels=("${rels[@]#./}")
    prune_for_deploy "$dest" "${rels[@]}"
    for rel in "${rels[@]}"; do copy_file "$src/libexec/$rel" "$dest/$rel"; done
    return 0
  fi
  if [[ ! -f "$src/src/main.ts" || ! -x "$src/node_modules/.bin/vp" ]] || ! node="$(node --version 2>/dev/null)"; then
    run rm -rf "$dest"
    if [[ "$src" -ef "$BERCAIL_RELEASE_DIR" ]]; then
      # GitHub's source archive: what v0.15.0 to v0.21.0 update from, and a branch or sha in BERCAIL_REF.
      warn "$src has no compiled bercail, so bercail job, notify, shep task, shep runtime and, on Linux, doctor will not run: run bercail update again without BERCAIL_REF or BERCAIL_ARCHIVE_URL, which downloads the latest release's bercail.tar.gz with it"
    else
      warn "$src has no compiled bercail, and no node and npm ci to bundle one, so bercail job, notify, shep task, shep runtime and, on Linux, doctor will not run: npm ci in $src, then install again, or install a release with mise use -g packslip:github.com/simoncrypta/bercail"
    fi
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would bundle $src/src/main.ts into $dest/bercail.mjs"
    return 0
  fi
  out="$(mktemp -d)"
  # A host release's binary from an earlier install would run before the bundle,
  # and a bundle of older code is worse than none.
  prune_for_deploy "$dest" bercail.mjs
  # vp can leave missing dependencies as external imports and still exit 0.
  if log="$(cd "$src" && node_modules/.bin/vp pack src/main.ts --no-config -f esm --platform node \
    --target "node${node#v}" -d "$out" 2>&1)" &&
    log="$(node "$out/main.mjs" --version 2>&1)"; then
    copy_file "$out/main.mjs" "$dest/bercail.mjs"
  else
    run rm -rf "$dest"
    warn "could not bundle $src/src/main.ts into a bercail that starts, so bercail job, notify, shep task, shep runtime and, on Linux, doctor will not run (npm ci in $src, then install again): $(grep -m1 '^Error' <<<"$log" || tail -n 3 <<<"$log")"
  fi
  rm -rf "$out"
}

# Validate a release's runtime before an update replaces the files that need it.
deploy_bash_runtime() {
  local src bash
  # shellcheck source=lib/bash-runtime.sh
  source "$(dirname "${BASH_SOURCE[0]}")/bash-runtime.sh"
  src="$(install_src_dir)"
  bash="$(bash_runtime_bundled "$src")" || return 0
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would copy $bash to $BERCAIL_BASH_DIR"
    return 0
  fi
  bash_runtime_install "$src"
}

# The tree the installed files were copied from: the recorded clone or package,
# else a curl install's release.
_recorded_install_source() {
  local src="$BERCAIL_RELEASE_DIR"
  [[ ! -f "$BERCAIL_SOURCE_PATH_FILE" ]] || src="$(<"$BERCAIL_SOURCE_PATH_FILE")"
  [[ -n "$src" && -d "$src" && -f "$src/install.sh" && -d "$src/config" ]] || return 1
  printf '%s' "$src"
}

# Say what this install or update deploys from. A clone off master (or off a
# release tag) is a dev build: warn, since its version number still reads as the release.
describe_install_source() {
  local src branch sha tag
  src="$(install_src_dir)"
  if ! git -C "$src" rev-parse --git-dir >/dev/null 2>&1; then
    info "source: $src (v${BERCAIL_VERSION})"
    return 0
  fi
  branch="$(git -C "$src" symbolic-ref --quiet --short HEAD 2>/dev/null || printf 'detached')"
  sha="$(git -C "$src" rev-parse --short HEAD 2>/dev/null)"
  tag="$(git -C "$src" describe --tags --exact-match HEAD 2>/dev/null || true)"
  info "source: $src ($branch @ $sha${tag:+, $tag})"
  if [[ -z "$tag" && "$branch" != master && "$branch" != main ]]; then
    warn "installing from branch '$branch', not master or a release tag: this is a dev build of v${BERCAIL_VERSION} (git -C $src switch master to go back)"
  fi
}

record_install_source() {
  local src
  src="$(install_src_dir)"
  # A curl install's release is found without a record, and bercail update replaces it.
  # -ef: with HOME behind a symlink, src is the physical path.
  [[ ! "$src" -ef "$BERCAIL_RELEASE_DIR" && -f "$src/install.sh" && -d "$src/config" ]] || return 0
  ensure_dir "$BERCAIL_SHARE_DIR"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would record install source $src"
    return 0
  fi
  printf '%s\n' "$src" >"$BERCAIL_SOURCE_PATH_FILE"
  info "recorded install source: $src"
}

# Remove the old switch. An off install (including --no-bstack, which wrote no
# [bstack]) needs to know its next desk will run the guarded lead, not plain Pi.
migrate_bstack_switch() {
  local dest="$BERCAIL_USER_CONFIG" tmp was
  [[ -f "$dest" ]] || return 0
  tmp="$(mktemp)"
  was="$(awk -v out="$tmp" '
    /^[[:space:]]*\[/ {
      sec = $0; sub(/#.*/, "", sec); gsub(/[[:space:]]/, "", sec)
      if (sec == "[bstack]") print "section"
    }
    sec == "[bstack]" && /^[[:space:]]*enabled[[:space:]]*=/ {
      sub(/^[^=]*=[[:space:]]*/, ""); sub(/[[:space:]]*(#.*)?$/, "")
      print ($0 == "true" ? "on" : "off")
      next
    }
    sec == "[bstack]" && $0 == "# `bercail bstack off` turns bstack off." { next }
    sec == "[bstack]" && /^# Pi with your own logins\. `bercail bstack setup` shows what\047s missing;$/ { sub(/;$/, ".") }
    { print > out }' "$dest")"
  if grep -qx off <<<"$was" \
    || { [[ -z "$was" && ! -e "${BSTACK_PI_DIR:-$BERCAIL_SHARE_DIR/pi}/lead.json" ]]; }; then
    warn "bstack has no switch from this release on. This update sets up its Pi profile, and the desk runs bstack's lead with bercail's guard, not plain pi (bercail bstack status)"
  fi
  if ! grep -qx -e on -e off <<<"$was"; then
    rm -f "$tmp"
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    rm -f "$tmp"
    info "[dry-run] would remove enabled from [bstack] in $dest"
    return 0
  fi
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "removed enabled from [bstack] in $dest: nothing reads it"
}

# In kept worktrunk config $1, each line that is exactly $2 becomes $3; $4 says what changed.
_migrate_worktrunk_line() {
  local dest="$1" old="$2" new="$3" what="$4" tmp line
  grep -Fxq "$old" "$dest" || return 0
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would migrate worktrunk $what in $dest"
    return 0
  fi
  tmp="$(mktemp)"
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == "$old" ]]; then printf '%s\n' "$new"; else printf '%s\n' "$line"; fi
  done <"$dest" >"$tmp"
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "migrated worktrunk $what in $dest"
}

# A kept worktrunk config's post-remove closed the space by label only, which
# misses it once the checkout's branch changed. Pass the worktree path too.
migrate_worktrunk_close_by_path() {
  local dest="$WORKTRUNK_CONFIG_DIR/config.toml"
  [[ -f "$dest" ]] || return 0
  # shellcheck disable=SC2016 # the hook's own "$S", not ours
  _migrate_worktrunk_line "$dest" 'wt_herdr_layout_close "$S"' 'wt_herdr_layout_close "$S" "{{ worktree_path }}"' \
    "post-remove to close by worktree path"
}

# wt reads $1 as its user config with no parse error. wt 0.67 prints the error
# and still exits 0, so the message counts too.
_worktrunk_config_parses() {
  local err
  err="$(cd / && wt --config "$1" config show 2>&1 >/dev/null)" && ! grep -q 'failed to parse' <<<"$err"
}

# A kept config that runs bercail's hooks names spaces as
# _wt_generate_session_name does (a slash in the branch is a dash), and keeps
# the main checkout's beads store and .bercail evidence out of new worktrees.
# A config without bercail's hooks is the person's own and stays as it is.
migrate_worktrunk_names_and_copy() {
  local dest="$WORKTRUNK_CONFIG_DIR/config.toml" tmp
  local hint="add \".beads/*\" and \".bercail/*\" to [step.copy-ignored] exclude in $dest so new worktrees leave them out"
  [[ -f "$dest" ]] && grep -Fq 'herdr-layout.sh' "$dest" || return 0
  _migrate_worktrunk_line "$dest" 'S="{{ branch | capitalize }}_{{ repo | capitalize }}"' \
    'S="{{ branch | sanitize | capitalize }}_{{ repo | capitalize }}"' "space names to sanitize the branch"
  # A file that mentions copy-ignored beyond bercail's hook line may set it
  # already; one that does not still gets the table only if wt reads the
  # result, since a second table makes the file invalid and wt drops all of it.
  if grep -F 'copy-ignored' "$dest" | grep -Fvxq 'copy-ignored = "wt step copy-ignored"'; then
    grep -Fq '".beads/*"' "$dest" && grep -Fq '".bercail/*"' "$dest" || info "bercail left $dest as it is; $hint"
    return 0
  fi
  tmp="$(mktemp)"
  { cat "$dest"; printf '\n# The beads store and .bercail evidence belong to the main checkout.\n[step.copy-ignored]\nexclude = [".beads/*", ".bercail/*"]\n'; } >"$tmp"
  if ! _worktrunk_config_parses "$dest" || ! _worktrunk_config_parses "$tmp"; then
    rm -f "$tmp"
    info "bercail could not check that wt reads $dest with a new table, so it left it as it is; $hint"
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    rm -f "$tmp"
    info "[dry-run] would keep .beads/ and .bercail/ out of worktrunk's copy in $dest"
    return 0
  fi
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "kept .beads/ and .bercail/ out of worktrunk's copy in $dest"
}

# wt 0.83 rejects an unguarded branch in post-remove after deleting the
# detached checkout. Guard only the stock Herdr hook, not custom commands.
migrate_worktrunk_detached_remove() {
  local dest="$WORKTRUNK_CONFIG_DIR/config.toml" body end tmp
  [[ -f "$dest" ]] || return 0
  # The subset reader can mistake escaped triple quotes for a closing delimiter.
  grep -Fq '\"""' "$dest" && return 0
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  # shellcheck disable=SC2016 # the hook's own "$S" and $HOME, not ours
  body="$(printf '%s\n' 'S="{{ branch | sanitize | capitalize }}_{{ repo | capitalize }}"' \
    'source "$HOME/.config/worktrunk/herdr-layout.sh"' 'wt_herdr_layout_close "$S" "{{ worktree_path }}"')"
  # An opener the reader cannot parse could make string contents look like a table.
  # On a clean read, a multi-line string's record carries its closing line.
  end="$(toml_records "$dest" | jq -rs --arg body "$body"$'\n' '
    select(all(.[]; (has("error") or has("raw")) | not))
    | map(select(.section == ["post-remove"] and .key == "herdr"))
    | select(length == 1 and .[0].value == $body) | .[0].line')"
  [[ -n "$end" ]] || return 0
  [[ "$(sed -n "$((end - 4))p" "$dest")" == 'herdr = """' && "$(sed -n "${end}p" "$dest")" == '"""' ]] || return 0
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would migrate worktrunk post-remove to skip detached checkouts in $dest"
    return 0
  fi
  tmp="$(mktemp)"
  awk -v first="$((end - 4))" -v last="$end" '
    NR == last { print "{% endif %}" }
    { print }
    NR == first { print "{% if branch %}" }' "$dest" >"$tmp"
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "migrated worktrunk post-remove to skip detached checkouts in $dest"
}

# [graphite] "<repo>" = true|false chose Graphite until v1; [git] names the
# backend now. Move each entry there once. A repo [git] already names keeps
# that entry: [git] won when a repo was in both.
migrate_graphite_config() {
  local dest="$BERCAIL_USER_CONFIG" tmp
  [[ -f "$dest" ]] || return 0
  grep -Eq '^[[:space:]]*\[[[:space:]]*["\047]?graphite["\047]?[[:space:]]*\]' "$dest" || return 0
  tmp="$(mktemp)"
  awk '
    function section(line) {
      sub(/#.*/, "", line)
      gsub(/[[:space:]"\047]/, "", line)
      return line
    }
    # "<repo>" = true|false as a [git] line, else "". Sets key to the repo of
    # any entry.
    function as_git(line,   q, i, rest, v) {
      key = ""
      sub(/^[[:space:]]*/, "", line)
      q = substr(line, 1, 1)
      if (q != "\"" && q != "\047") return ""
      i = index(substr(line, 2), q)
      if (!i) return ""
      key = substr(line, 2, i - 1)
      rest = substr(line, i + 2)
      v = rest
      sub(/^[[:space:]]*=[[:space:]]*/, "", v)
      sub(/[[:space:]]*(#.*)?$/, "", v)
      if (v != "true" && v != "false") return ""
      sub(/=[[:space:]]*(true|false)/, (v == "true" ? "= \"gt\"" : "= \"gh\""), rest)
      return substr(line, 1, i + 1) rest
    }
    function flush_git(   i) {
      for (i = 1; i <= moved; i++) print entries[i]
      printf "%s", blanks
      blanks = ""
      moved = 0
    }
    NR == FNR {
      if ($0 ~ /^[[:space:]]*\[/) { sec = section($0); if (sec == "[git]") has_git = 1; next }
      line = as_git($0)
      if (sec == "[git]" && key != "") in_git[key] = 1
      if (sec != "[graphite]") next
      if (line != "") { repo[++found] = key; entry[found] = line }
      else if ($0 !~ /^[[:space:]]*(#.*)?$/) other = 1
      next
    }
    FNR == 1 {
      for (i = 1; i <= found; i++) if (!(repo[i] in in_git)) entries[++moved] = entry[i]
      sec = ""
    }
    /^[[:space:]]*\[/ {
      if (sec == "[git]") flush_git()
      sec = section($0)
      if (sec == "[graphite]") {
        if (!has_git) print "[git]"
        else if (other) print
        next
      }
    }
    sec == "[graphite]" && as_git($0) != "" {
      if (!has_git) print as_git($0)
      next
    }
    # Hold the blank lines that end [git], so the moved entries go above them.
    sec == "[git]" && has_git {
      if ($0 ~ /^[[:space:]]*$/) { blanks = blanks $0 "\n"; next }
      printf "%s", blanks
      blanks = ""
    }
    { print }
    END { if (sec == "[git]" && has_git) flush_git() }
  ' "$dest" "$dest" >"$tmp"
  if cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    rm -f "$tmp"
    info "[dry-run] would move the [graphite] entries of $dest under [git]"
    return 0
  fi
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "moved the [graphite] entries of $dest under [git]"
}

# A checksum of the installed CLI when it is the one running, else nothing: a
# clone's bin/bercail and install.sh run the tree they deploy.
_running_install_sum() {
  [[ "$(script_dir)" -ef "${BERCAIL_SHARE_DIR}/lib" ]] || return 0
  { cat "$LOCAL_BIN/bercail" "${BERCAIL_SHARE_DIR}/lib"/*.sh 2>/dev/null || true; } | cksum
}

deploy_finalize_permissions() {
  deploy_install_file "config/pi/extensions/bercail-desk.ts" \
    "${BERCAIL_SHARE_DIR}/pi-extensions/bercail-desk.ts"
  remove_desk_restore
  run chmod +x "$LOCAL_BIN/bercail" "$LOCAL_BIN/bercail-desk-agent" \
    "$WORKTRUNK_CONFIG_DIR/herdr-layout.sh" \
    "$BERCAIL_SHELL_DIR/bercail.sh" \
    "$BERCAIL_SHELL_DIR/bercail.zsh" \
    "$BERCAIL_SHELL_DIR/bercail.inc.sh" 2>/dev/null || true
  find "${BERCAIL_SHARE_DIR}/lib" -name '*.sh' -exec chmod +x {} + 2>/dev/null || true
}

# A name hc machine ls shows, and nothing that would break the TOML string or the
# box/<id> prefix the mods put on that machine's ids.
valid_machine_name() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]
}

# Set [herdr] backend in config.toml to $1, keeping every other line: the old
# backend line goes, the new one goes right under [herdr], or a new [herdr] ends the file.
set_herdr_backend() {
  local dest="$BERCAIL_USER_CONFIG" src=/dev/null tmp
  [[ ! -f "$dest" ]] || src="$dest"
  tmp="$(mktemp)"
  awk -v v="$1" '
    function section(line) {
      sub(/#.*/, "", line)
      gsub(/[[:space:]"\047]/, "", line)
      return line
    }
    /^[[:space:]]*\[/ {
      sec = section($0)
      print
      if (sec == "[herdr]" && !done) { print "backend = \"" v "\""; done = 1 }
      next
    }
    sec == "[herdr]" && /^[[:space:]]*backend[[:space:]]*=/ { next }
    { print }
    END { if (!done) { if (NR) print ""; print "[herdr]"; print "backend = \"" v "\"" } }
  ' "$src" >"$tmp"
  # Hand-written TOML the scan does not follow (a [herdr] inside a multi-line
  # string) reads back otherwise: leave the file as it is.
  if [[ "$(toml_value "$tmp" herdr backend "" 2>/dev/null)" != "$1" ]]; then
    rm -f "$tmp"
    warn "could not set [herdr] backend in $dest; set backend = \"$1\" under [herdr] by hand"
    return 1
  fi
  if [[ -f "$dest" ]] && cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    info "unchanged: $dest ([herdr] backend = \"$1\")"
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    rm -f "$tmp"
    info "[dry-run] would set [herdr] backend = \"$1\" in $dest"
    return 0
  fi
  ensure_dir "$BERCAIL_CONFIG_DIR"
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "set [herdr] backend = \"$1\" in $dest"
}

# The client install: the bercail CLI, so update and doctor run here, and the
# Herdr app's layout, mods and keys. None of the shell, worktrunk, skills, Pi,
# Shep, tuicr or Omarchy parts: they run on the backend. $1: the backend to set,
# or empty to keep the one config.toml names.
deploy_client() {
  local backend="${1:-}"
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  describe_install_source
  if [[ -n "$backend" ]]; then
    set_herdr_backend "$backend" || return 1
  else
    backend="$(toml_value "$BERCAIL_USER_CONFIG" herdr backend "" 2>/dev/null || true)"
    [[ -n "$backend" ]] || warn "no [herdr] backend in $BERCAIL_USER_CONFIG: the mods run bercail on this computer, which has none. Set it with: bercail install --client <machine>"
  fi
  ensure_dir "$BERCAIL_SHARE_DIR"
  if [[ "${BERCAIL_PACKAGED:-0}" == 1 ]]; then
    info "keeping bercail from mise/packslip on PATH; not copying $LOCAL_BIN/bercail"
  else
    deploy_install_file bin/bercail "$LOCAL_BIN/bercail"
    run chmod +x "$LOCAL_BIN/bercail"
  fi
  deploy_lib
  find "${BERCAIL_SHARE_DIR}/lib" -name '*.sh' -exec chmod +x {} + 2>/dev/null || true
  deploy_herdr_app
  record_install_source
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would record a client install in $BERCAIL_INSTALL_MODE_FILE"
  else
    printf 'client\n' >"$BERCAIL_INSTALL_MODE_FILE"
  fi
}

deploy_configs() {
  local -a files=(
    "config/shell/bercail.inc.sh|${BERCAIL_SHELL_DIR}/bercail.inc.sh"
    "config/bash/bercail.sh|${BERCAIL_SHELL_DIR}/bercail.sh"
    "config/zsh/bercail.zsh|${BERCAIL_SHELL_DIR}/bercail.zsh"
    "config/worktrunk/herdr-layout.sh|${WORKTRUNK_CONFIG_DIR}/herdr-layout.sh"
    "bin/bercail|${LOCAL_BIN}/bercail"
    "bin/bercail-desk-agent|${LOCAL_BIN}/bercail-desk-agent"
  )
  local entry rel dest running

  describe_install_source
  prompt_user_config
  migrate_graphite_config
  migrate_bstack_switch

  ensure_dir "$BERCAIL_CONFIG_DIR"
  ensure_dir "$BERCAIL_SHELL_DIR"
  ensure_dir "$WORKTRUNK_CONFIG_DIR"
  ensure_dir "$BERCAIL_SHARE_DIR"

  running="$(_running_install_sum)"
  for entry in "${files[@]}"; do
    rel="${entry%%|*}"
    dest="${entry#*|}"
    if [[ "$rel" == bin/bercail && "${BERCAIL_PACKAGED:-0}" == 1 ]]; then
      info "keeping bercail from mise/packslip on PATH; not copying $dest"
      continue
    fi
    deploy_install_file "$rel" "$dest"
    # Executable now, not only in deploy_finalize_permissions: a later step
    # can fail and leave the CLI unusable otherwise.
    if [[ "$rel" == bin/* ]]; then
      run chmod +x "$dest"
    fi
  done

  deploy_bercail_config
  deploy_lib
  # This update replaced the CLI that is running it: the new lib/config.sh
  # takes over as it loads (restart_update, at its top).
  if [[ "$(_running_install_sum)" != "$running" ]]; then
    # shellcheck source=/dev/null
    source "${BERCAIL_SHARE_DIR}/lib/config.sh"
  fi
  deploy_herdr_app
  deploy_skills
  deploy_bstack || true
  deploy_shep
  if [[ ! -f "$WORKTRUNK_CONFIG_DIR/config.toml" ]] || [[ "$FORCE" -eq 1 ]]; then
    deploy_install_file "config/worktrunk/config.toml" "$WORKTRUNK_CONFIG_DIR/config.toml"
  else
    info "keeping existing worktrunk config: $WORKTRUNK_CONFIG_DIR/config.toml"
    migrate_worktrunk_close_by_path
    migrate_worktrunk_names_and_copy
    migrate_worktrunk_detached_remove
  fi

  deploy_finalize_permissions
  record_install_source
  ensure_pi
  ensure_tuicr
  ensure_statechart_tools || true
  sync_omarchy_default_agent
}
