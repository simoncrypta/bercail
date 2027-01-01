#!/usr/bin/env bash
# shellcheck shell=bash
# A grep that stops early can give any writer SIGPIPE and fail the pipeline
# under pipefail (ledger key pipefail-grep-q). Check even files that inherit
# pipefail from their caller, where ShellCheck misses it.
# tests/lint.sh runs this on every tracked shell file.
set -euo pipefail

# Keep awk from taking a name like generated=lint.sh for an assignment.
files=()
for path; do
  [[ $path == /* ]] || path="./$path"
  files+=("$path")
done

hits="$(awk '
  # In both `grep -- -q` and `grep -Fe -q`, -q is a pattern.
  function stops_early(args,    opt, takes_arg) {
    # Keep quoted parts of a word together, including --regexp="two words".
    while (match(args, /^([^[:space:]|;&<>()"\047\\]|\\.|"([^"\\]|\\.)*"|\047[^\047]*\047)+/)) {
      opt = substr(args, 1, RLENGTH)
      args = substr(args, RLENGTH + 1)
      sub(/^[[:space:]]+/, "", args)
      if (takes_arg) {
        takes_arg = 0
        continue
      }
      if (opt !~ /^-/ || opt == "--") return 0
      if (opt ~ /^--/) {
        if (opt ~ /^--(quiet|silent|max-count)([^[:alnum:]-]|$)/) return 1
        takes_arg = opt ~ /^--(regexp|file|label|binary-files|directories|devices|include|exclude|exclude-from|exclude-dir|after-context|before-context|context|group-separator)$/
      } else {
        # A short option taking an argument consumes the rest of its cluster.
        sub(/[ABCdDef].+$/, "", opt)
        if (opt ~ /[qm]/) return 1
        takes_arg = opt ~ /[ABCdDef]$/
      }
    }
  }
  /^[[:space:]]*#/ { next }
  {
    # Match the pipe (| or |&, not ||), regardless of what feeds it.
    line = $0
    while (match(line, /(^|[^|])\|&?[[:space:]]*grep[[:space:]]+/)) {
      line = substr(line, RSTART + RLENGTH)
      if (stops_early(line)) {
        print FILENAME ":" FNR ":" $0
        next
      }
    }
  }
' "${files[@]}")"
[[ -n "$hits" ]] || exit 0
printf '%s\n' "$hits" >&2
printf 'lint: piping into grep -q or -m can kill the writer with SIGPIPE and fail under pipefail. For a match test, use grep PATTERN >/dev/null to drain the pipe, or grep -q PATTERN FILE.\n' >&2
exit 1
