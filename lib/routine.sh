#!/usr/bin/env bash
# shellcheck shell=bash
# Routines: a model-free query you declare as [routine.<name>] in config.toml,
# run outside Shep's session. It prints findings, one JSON object a line, and
# only new or changed ones count (docs/routines.md). src/routineSchedule.ts
# schedules src/routineRun.ts; tests/statechart/routine-run/RoutineRun.tla models it.
#
# routines/<name>/ in the state dir holds state.json (next due, failures in a
# row, paused, the hash sent per key, the emitted runs whose outputs are kept,
# and the outbox: events for Shep not yet in its inbox), runs.jsonl (a line per
# run), outputs/ (what each emitted run found), lock, which flock -n holds
# while a run lasts, and tried.json: the slot a scheduled run last let its
# query run for, and when.
# routines/.slots/slot.N are the 2 slots: at most 2 routines run at once.
# The scheduler, bercail routine loop, holds routines/.loop.lock while it
# runs, and each tick writes routines/tick.json: when it last ticked.
# Every write to state.json and runs.jsonl is under state.lock, and the end of
# a run reads state.json again there, so a pause made meanwhile holds.

# shellcheck source=lib/toml.sh
source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"

ROUTINE_LOOP=bercail-routines
# As the desk mod starts it: hc's login shell may not have bercail on PATH.
# shellcheck disable=SC2016 # expanded by that shell
ROUTINE_LOOP_RUN='command -v bercail >/dev/null || PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"; exec bercail routine loop'

# The wall clock, in epoch seconds. date, so a test can stand in for it.
_routine_now() { date +%s; }

routine_dir() {
  printf '%s/bercail/routines' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

# The built-ins, one name a line: lib/routine/<name>.sh.
routine_builtins() {
  local f
  for f in "$(dirname "${BASH_SOURCE[0]}")"/routine/*.sh; do
    [[ -f "$f" ]] || continue
    f="${f##*/}"
    printf '%s\n' "${f%.sh}"
  done
}

# Each [routine.<name>] in config.toml, a JSON line each in file order:
# {name, run, command, at, every, errors}. errors says what is wrong, in words.
# run = "issues" adds {repo, label, source, source_command}, with their defaults;
# run = "night" adds {repo, hours, review_budget_mode}.
# The compiled bercail reads them the same way (src/routines.ts): a change here
# goes there too, with its row in tests/routines.test.ts.
routine_entries() {
  [[ -f "$BERCAIL_USER_CONFIG" ]] || return 0
  toml_records "$BERCAIL_USER_CONFIG" | jq -sc --arg builtins "$(routine_builtins)" '
    def argv: type == "array" and length > 0 and all(.[]; type == "string");
    def given($k; $d): if has($k) then .[$k] else $d end;
    ($builtins | split("\n")) as $builtins
    | reduce (.[] | select(has("key") and (.section | length) == 2 and .section[0] == "routine")) as $r
        ({}; .[$r.section[1]][$r.key] = ($r.value // $r.raw))
    | to_entries[]
    | .key as $name | .value as $v
    | ($v | given("review_budget_mode"; "blocking")) as $budget_mode
    | [ if ($name | test("^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$") | not) then "a name is letters, digits, - and _, at most 64 of them"
        else
          (if $v | has("run") and has("command") then "run and command are both set"
           elif ($v | has("run") or has("command")) | not then "no run or command"
           elif $v | has("run") then
             if ($v.run | type) != "string" or ($v.run | IN($builtins[]) | not)
             then "no built-in \($v.run) (lib/routine/<name>.sh)" else empty end
           elif $v.command | argv | not
           then "command must be a list of strings, like [\"~/bin/check\", \"--json\"]"
           else empty end),
          (if $v.run | IN("issues", "night") then
             if $v | has("repo") and ($v.repo | type != "string" or . == "")
             then "repo must be a path, like \"~/Work/bercail\"" else empty end
           elif $v | has("repo") then "repo is read only with run = \"issues\" or \"night\""
           else empty end),
          (if $v.run == "night" then
             (if $v | has("hours") and ($v.hours | type != "string"
                 or ((. == "all" or (test("^([01][0-9]|2[0-3])-([01][0-9]|2[0-3])$") and .[0:2] != .[3:5])) | not))
              then "hours must be all or two different hours, like 22-08, not \($v.hours)" else empty end),
             (if $budget_mode | IN("blocking", "advisory") | not
              then "review_budget_mode must be blocking or advisory, not \($budget_mode)" else empty end)
           else
             ("hours", "review_budget_mode") as $k
             | select($v | has($k)) | "\($k) is read only with run = \"night\""
           end),
          (if $v.run == "issues" then
             (if $v | has("label") and ($v.label | type != "string" or . == "")
              then "label must be a label, like \"routine\"" else empty end),
             (if $v | given("source"; "beads") | IN("beads", "command") | not
              then "source must be beads or command, not \($v.source)"
              elif $v.source == "command" then
                if $v | has("source_command") | not
                then "source = \"command\" needs source_command, like [\"~/bin/issues\", \"--json\"]"
                elif $v.source_command | argv | not
                then "source_command must be a list of strings, like [\"~/bin/issues\", \"--json\"]"
                else empty end
              elif $v | has("source_command") then "source_command is read only with source = \"command\""
              else empty end)
           else
             ("label", "source", "source_command") as $k
             | select($v | has($k)) | "\($k) is read only with run = \"issues\""
           end),
          (if $v | has("at") and has("every") then "at and every are both set"
           elif ($v | has("at") or has("every")) | not then "no at or every"
           elif $v | has("at") then
             if ($v.at | type) == "string" and ($v.at | test("^((Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?([01][0-9]|2[0-3]):[0-5][0-9]$")) then empty
             else "at must be HH:MM, or a day and HH:MM such as Mon 08:00, not \($v.at)" end
           elif ($v.every | type) == "string" and ($v.every | test("^[1-9][0-9]*[mhd]$")) then empty
           else "every must be <n>m, <n>h or <n>d, at least 1m, not \($v.every)" end)
        end ] as $errors
    | {name: $name, run: $v.run, command: $v.command, at: $v.at, every: $v.every, errors: $errors}
      + if $v.run == "issues" then
          $v | {repo: given("repo"; "~/Work/bercail"), label: given("label"; "routine"), source: given("source"; "beads"),
                source_command}
        elif $v.run == "night" then
          $v | {repo: given("repo"; "~/Work/bercail"), hours: given("hours"; "22-08"), review_budget_mode: $budget_mode}
        else {} end'
}

# The routine's name as config.toml writes it.
_routine_label() {
  if [[ "$1" =~ ^[A-Za-z0-9_-]+$ ]]; then printf '%s' "$1"; else jq -nj --arg n "$1" '$n | tojson'; fi
}

# NAME's entry, or an error with the fix. --valid: a valid one.
routine_entry() {
  local name="$1" valid="${2:-}" entry
  entry="$(routine_entries | jq -c --arg n "$name" 'select(.name == $n)')"
  [[ -n "$entry" ]] || die "no routine $name in $BERCAIL_USER_CONFIG; declare [routine.$name] with command or run, and at or every (docs/routines.md)"
  if [[ -n "$valid" ]] && jq -e '.errors != []' <<<"$entry" >/dev/null; then
    die "routine $(_routine_label "$name"): $(jq -r '.errors | join("; ")' <<<"$entry"); fix [routine.$name] in $BERCAIL_USER_CONFIG"
  fi
  printf '%s' "$entry"
}

_routine_schedule() {
  jq -r 'if .at then "at \(.at)" else "every \(.every)" end' <<<"$1"
}

_routine_local() { printf '%(%Y-%m-%d %H:%M)T' "$1"; }

# state.json, with what a routine that never ran has. One that cannot be read
# is an error: writing over it would lose what was sent and the events waiting.
# outputs lists the emitted runs whose findings are kept, oldest first. A
# state.json from before it has none: it gets the files in outputs/, by id.
routine_state() {
  local file f
  local -a ids=()
  file="$(routine_dir)/$1/state.json"
  for f in "$(routine_dir)/$1"/outputs/*.jsonl; do
    [[ -f "$f" ]] || continue
    f="${f##*/}"
    ids+=("${f%.jsonl}")
  done
  if [[ -e "$file" ]]; then
    jq -ce '{next_due: null, failures: 0, paused: false, sent: {}, outbox: [], outputs: $ARGS.positional} + .' "$file" \
      --args "${ids[@]}" 2>/dev/null \
      || { printf 'error: routine %s: cannot read %s; fix it, or move it aside to start the routine over\n' "$1" "$file" >&2; return 1; }
  else
    jq -nc '{next_due: null, failures: 0, paused: false, sent: {}, outbox: [], outputs: $ARGS.positional}' --args "${ids[@]}"
  fi
}

# Write FILE whole (tmp, then mv) with JSON, an object.
_routine_write() {
  local tmp
  jq -e 'type == "object"' <<<"$2" >/dev/null 2>&1 || return 1
  tmp="$(mktemp "$1.XXXXXX")" || return 1
  printf '%s\n' "$2" >"$tmp" && mv -f "$tmp" "$1" || { rm -f "$tmp"; return 1; }
}

# The public command execs the runner
# so a signal to bercail reaches the owner of the query's process group.
routine_run() {
  local arg="${3:-}"
  [[ "${2:-0}" != 1 ]] || arg=--dry-run
  _compiled "${4:-}" routine run -- "${BASH_SOURCE[0]%/*}/routine" "$1" ${arg:+"$arg"}
}

_routine_unheld() { [[ ! -e "$1" ]] || flock -n "$1" true; }

# The loop in one line: running or not, and when it last ticked. Status 1
# when it is not running.
routine_loop_status() {
  local dir at last
  dir="$(routine_dir)"
  at="$(jq -r '.at // empty' "$dir/tick.json" 2>/dev/null || true)"
  [[ -n "$at" ]] && last="last tick $(_routine_local "$at")" || last="never ticked"
  if command -v flock >/dev/null 2>&1 && ! _routine_unheld "$dir/.loop.lock"; then
    log "routine loop: running, $last"
    return 0
  fi
  log "routine loop: not running ($last); the desk mod starts it while Herdr is open, or run bercail routine start"
  return 1
}

# For Shep's board: one line when a routine failed or is paused, else nothing.
routine_board_line() {
  local entry name state n
  local -a parts=()
  while IFS= read -r entry; do
    name="$(jq -r .name <<<"$entry")"
    if ! state="$(routine_state "$name" 2>/dev/null)"; then
      parts+=("$name's state cannot be read (bercail routine show $name)")
      continue
    fi
    n="$(jq -r .failures <<<"$state")"
    if jq -e .paused <<<"$state" >/dev/null; then
      if ((n > 0)); then
        parts+=("$name is paused after $n failures in a row (bercail routine resume $name once it is fixed)")
      else
        parts+=("$name is paused (bercail routine resume $name)")
      fi
    elif ((n > 0)); then
      parts+=("$name failed $n time$( ((n == 1)) || printf s) in a row (bercail routine show $name)")
    fi
  done < <(routine_entries | jq -c 'select(.errors == [])')
  ((${#parts[@]})) || return 0
  printf 'Routines: %s' "${parts[0]}"
  for ((n = 1; n < ${#parts[@]}; n++)); do printf '; %s' "${parts[n]}"; done
  printf '\n'
}

_routine_backend() { toml_value "$BERCAIL_USER_CONFIG" herdr backend "" 2>/dev/null || true; }

# The address of the loop's live terminal on MACHINE ("" for this one), or
# status 1.
_routine_loop_address() {
  "${HC_BIN:-hc}" ls --json 2>/dev/null </dev/null | jq -er --arg n "$ROUTINE_LOOP" --arg m "$1" '
    [.terminals[]? | select(.name == $n and .state == "live"
      and (if $m == "" then (.address | contains("/") | not) else (.address | startswith($m + "/")) end))
    ][0].address // empty' 2>/dev/null
}

# bercail routine start: the loop as the hidden hc terminal bercail-routines,
# on [herdr] backend when set, unless one is live there. Kept where that core
# resumes it (herdr-core 0.1.23 and later), so Herdr brings it back after a
# reboot; an older core would bring back a bare shell under its name, which
# every start takes for the loop. The desk mod does the same every minute; an
# update calls this.
routine_start_loop() {
  local backend
  local -a on=() keep_flag=()
  backend="$(_routine_backend)"
  [[ -z "$backend" ]] || on=(--on "$backend")
  ! _routine_loop_address "$backend" >/dev/null || return 0
  # shellcheck source=/dev/null # not followed: its globals would shadow the routine scripts' own
  declare -F _desk_core_resumes >/dev/null || source "$(dirname "${BASH_SOURCE[0]}")/desk.sh"
  [[ "$(_desk_core_resumes "$backend")" != yes ]] || keep_flag=(--keep)
  "${HC_BIN:-hc}" run --bg --no-parent --no-notify --rm "${keep_flag[@]}" "${on[@]}" --name "$ROUTINE_LOOP" \
    --label bercail.role=routines bash -lc "$ROUTINE_LOOP_RUN" </dev/null >/dev/null
}

# A live loop keeps running the bercail it started with. After an update, end
# it and start the new one; the runs it started keep going. None live: none
# starts, as with the notify follower.
routine_restart_loop() {
  local backend address i
  backend="$(_routine_backend)"
  address="$(_routine_loop_address "$backend")" || return 0
  "${HC_BIN:-hc}" kill "$address" >/dev/null 2>&1 </dev/null || true
  for ((i = 0; i < 25; i++)); do
    _routine_loop_address "$backend" >/dev/null || break
    sleep 0.2
  done
  if _routine_loop_address "$backend" >/dev/null || ! routine_start_loop; then
    printf 'could not restart the routine loop; run: hc kill %s, then bercail routine start\n' "$address" >&2
  else
    printf 'restarted the routine loop (hc terminal %s)\n' "$ROUTINE_LOOP"
  fi
  return 0
}

# enable and disable are compiled (src/commands/routine.ts); bin/bercail sends
# them there, and the usage below still lists them for bercail help. list,
# show, pause, resume and ask are compiled too, sent from here.
cmd_routine() {
  local sub="${1:-}" name="${2:-}"
  local usage="usage: bercail routine list [--json] | show <name> [--run <id>] | run <name> [--dry-run] | pause <name> | resume <name> | enable <name> [--at <when>] [--dry-run] | disable <name> [--dry-run] | ask <name> [<request>] (else on stdin) | tick | loop | start"
  case "$sub" in
    list) run_compiled routine list -- "${@:2}" ;;
    ask) run_compiled routine ask -- "${@:2}" ;;
    show) run_compiled routine show -- "${@:2}" ;;
    run)
      if [[ $# -eq 2 ]]; then routine_run "$name" 0 '' exec
      elif [[ $# -eq 3 && "$3" == --dry-run ]]; then routine_run "$name" 1 '' exec
      else usage "error: $usage"; fi
      ;;
    pause | resume) run_compiled routine "$sub" -- "${@:2}" ;;
    tick | loop)
      [[ $# -eq 1 ]] || usage "error: $usage"
      local +x token="${OSC7577_TOKEN:-}"
      unset OSC7577_TOKEN
      if [[ "$sub" == loop ]]; then
        exec_compiled routine loop -- "${BASH_SOURCE[0]%/*}/routine" "$ROUTINE_LOOP_RUN" <<<"$token"
      else
        exec_compiled routine tick -- "${BASH_SOURCE[0]%/*}/routine"
      fi
      ;;
    start) [[ $# -eq 1 ]] || usage "error: $usage"; routine_start_loop; log "the routine loop runs as hc terminal $ROUTINE_LOOP" ;;
    *) usage "error: $usage" ;;
  esac
}

# doctor: each routine, and what is wrong with a bad one. Without flock no
# routine can run, so that fails; a bad entry is named, not a failure.
doctor_routines() {
  local entries entry line left failures=0
  entries="$(routine_entries)"
  [[ -n "$entries" ]] || return 0
  log ""
  log "Routines ([routine.<name>] in $BERCAIL_USER_CONFIG):"
  if ! command -v flock >/dev/null 2>&1; then
    log "  missing  flock: no routine runs without it; install it (util-linux on Linux, brew install flock on macOS)"
    failures=1
  fi
  if line="$(routine_loop_status)"; then
    log "  ok  $line"
  else
    log "  missing  $line"
    failures=1
  fi
  while IFS= read -r entry; do
    if jq -e '.errors == []' <<<"$entry" >/dev/null; then
      log "  ok  routine $(jq -r .name <<<"$entry"): $(_routine_schedule "$entry")"
      # What an entire-dispatch run could not fit in its dispatch.
      if [[ "$(jq -r .run <<<"$entry")" == entire-dispatch ]] \
        && left="$(cat "$(routine_dir)/$(jq -r .name <<<"$entry")/left-out" 2>/dev/null)" && [[ -n "$left" ]]; then
        log "  warning  routine $(jq -r .name <<<"$entry"): its last dispatch left out $left; a dispatch takes at most 5 repos, in one jurisdiction"
      fi
    else
      log "  invalid  routine $(_routine_label "$(jq -r .name <<<"$entry")"): $(jq -r '.errors | join("; ")' <<<"$entry")"
    fi
  done <<<"$entries"
  return "$failures"
}
