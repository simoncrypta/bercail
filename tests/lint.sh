#!/usr/bin/env bash
# shellcheck shell=bash
# What the unit suite cannot see: a shellcheck warning in any tracked shell
# file (the .bats files too); `printf | grep -q`, which shellcheck misses and
# pipefail turns into a rare failure (tests/lint_grep_q.sh); probes that dump
# core on the host, even from a sandbox; the format, lint and types of the
# TypeScript and JavaScript (vp check); the compiled
# bercail's stricter pass, Cloudflare's lint preset and Effect's diagnostics on
# src/ (src/lint.config.ts, src/tsconfig.json); and the Herdr mods' lint,
# syntax errors included, which `herdr-app check` would catch but CI cannot
# run. CI runs this.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Scan all text: a shell command can follow a literal \n in a TypeScript string.
# Names in Linux signal number order.
signal='(SIG)?(QUIT|ILL|TRAP|ABRT|BUS|FPE|SEGV|XCPU|XFSZ|SYS)|[3-8]|11|24|25|31'
quote="['\"]?"
option="[[:space:]]+${quote}-"
kill_re="kill${option}((s|n|-signal)${quote}[[:space:]=]+)?${quote}($signal)([^[:alnum:]_]|$)"
limit_re="ulimit(${option}[HS]+${quote})*${option}[HS]*[fvc]"
if LC_ALL=C grep -rInEi '(^|[^[:alnum:]_]|\\[nt])'"($kill_re|$limit_re)" tests .agents/skills/verify-bercail >&2; then
  printf 'lint: these probes can dump core on the host. Use SIGKILL or SIGTERM, a failing stand-in, or check the signal disposition in /proc/PID/status.\n' >&2
  exit 1
else
  [[ $? -eq 1 ]] # No matches. A read error must fail lint.
fi

vp=node_modules/.bin/vp
[[ -x "$vp" ]] || { printf 'tests/lint.sh: vp is missing; run npm ci\n' >&2; exit 1; }
# shellcheck source=lib/slots.sh
source lib/slots.sh
slot_enter tests/lint.sh

# Resolve the executable for xargs after BASH_ENV sets PATH on re-exec.
if ! pin=$(sed -n 's/^[[:space:]]*SHELLCHECK_VERSION:[[:space:]]*//p' .github/workflows/ci.yml) ||
   [[ ! $pin =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  printf 'tests/lint.sh: check SHELLCHECK_VERSION in .github/workflows/ci.yml\n' >&2
  exit 1
fi
if ! shellcheck_bin=$(type -P shellcheck) ||
   ! version=$("$shellcheck_bin" --version | sed -n 's/^version: //p') || [[ $version != "$pin" ]]; then
  printf 'tests/lint.sh: put shellcheck %s first on PATH or run:\n' "$pin" >&2
  printf '  env -u BASH_ENV MISE_ACTIVATE_AGGRESSIVE=1 mise x shellcheck@%s -- bash tests/lint.sh\n' "$pin" >&2
  exit 1
fi

# Another vp than the lockfile's formats differently from CI's.
tests/node_modules_fresh.sh
node tests/skill_hashes.mjs

# Shell files by name, or by a bash or sh shebang.
files=()
while IFS= read -r f; do
  [[ -f "$f" ]] || continue
  case "$f" in
    *.sh|*.bash|*.bats) files+=("$f") ;;
    *)
      IFS= read -r first <"$f" || true
      [[ "$first" =~ ^'#!'.*[/\ ](ba)?sh($|\ ) ]] && files+=("$f")
      ;;
  esac
done < <(git ls-files)
# One file a process, a core each. -x follows what a file sources, as one run
# over every file did: alone, install.sh would not see lib/common.sh read YES.
printf '%s\0' "${files[@]}" |
  xargs -0 -n 1 -P "$(nproc 2>/dev/null || echo 2)" "$shellcheck_bin" -x -S warning
tests/lint_grep_q.sh "${files[@]}"

"$vp" check
"$vp" lint -c src/lint.config.ts src
node_modules/.bin/effect-tsgo tsrs --noEmit -p src/tsconfig.json
# Herdr loads the mods as plain JS: no type-aware pass (bercail/mods/lint.config.ts).
"$vp" lint -c bercail/mods/lint.config.ts bercail/mods
printf 'lint: %d shell files, vp check, src/ strict, %d mods\n' "${#files[@]}" "$(printf '%s\n' bercail/mods/*/main.js | wc -l)"
