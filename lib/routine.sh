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

# As the desk mod starts it: hc's login shell may not have bercail on PATH.
# shellcheck disable=SC2016 # expanded by that shell
ROUTINE_LOOP_RUN='command -v bercail >/dev/null || PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"; exec bercail routine loop'

# The wall clock, in epoch seconds. date, so a test can stand in for it.
_routine_now() { date +%s; }

routine_dir() {
  printf '%s/bercail/routines' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

# The built-ins, one name a line: lib/routine/<name>.sh, and those whose
# query is compiled (COMPILED_QUERIES in src/routines.ts).
routine_builtins() {
  local f
  printf 'deps\nentire-dispatch\nmistakes\nnight\nrules\n'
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

# For Shep's board: one line when a routine failed or is paused, else nothing.
routine_board_line() { run_compiled routine board; }

# After an update, end a live loop and start the new one (src/routineLoop.ts).
# It says what went wrong itself, and never stops the update.
routine_restart_loop() { run_compiled routine restart -- "$ROUTINE_LOOP_RUN" || true; }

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
    start) [[ $# -eq 1 ]] || usage "error: $usage"; run_compiled routine start -- "$ROUTINE_LOOP_RUN" ;;
    *) usage "error: $usage" ;;
  esac
}
