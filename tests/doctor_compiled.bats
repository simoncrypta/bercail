#!/usr/bin/env bats
# The compiled doctor (src/commands/doctor.ts) against bash's on the same host:
# it prints what bash prints, line for line, with bash's exit status.
# Each case is its own HOME, and PATH holds
# only the stand-ins and the shell utilities bash needs, never the host's tools.

setup() {
  # No holder but one this file's case starts, never one inherited, even when setup fails.
  HOLDER=""
  load test_helper
  isolate
  need node jq
  BIN="$BATS_TEST_TMPDIR/tools" UTIL="$BATS_TEST_TMPDIR/util"
  mkdir -p "$BIN" "$UTIL" "$HOME/.config/bercail" "$HOME/.local/share/bercail"
  local cmd
  for cmd in bash sh env cat sed grep awk jq mktemp dirname basename uname cmp sort head tail tr wc cut \
    date rm mkdir ls readlink find stat id sleep touch chmod ln cp mv; do
    ! command -v "$cmd" >/dev/null || ln -s "$(command -v "$cmd")" "$UTIL/$cmd"
  done
  ln -s "$BATS_TEST_TMPDIR/bin/node" "$UTIL/node"
}

# The case that leaves a process holding a scratch folder, a test slot or the routine loop's lock ends it here.
teardown() {
  [[ -z "$HOLDER" ]] || kill "$HOLDER" 2>/dev/null || true
}

assert_eq() { [[ "$1" == "$2" ]] || fail "$3: expected '$1' got '$2'"; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "$3: '$2' not in: $1"; }

# A stand-in for CMD that prints OUT for --version.
tool() {
  printf '#!/bin/sh\necho "%s"\n' "${2:-}" >"$BIN/$1"
  chmod +x "$BIN/$1"
}

# doctor_runtime's lines in a doctor's output: its header, then what it prints.
runtime_block() {
  awk '$0 == "Runtime identity (read-only):" { p = 1; print; next }
    p && /^  (source revision|installed revision|sha256|loaded)  |^  UNKNOWN  runtime evidence unavailable/ { print; next }
    p { exit }'
}

# Compare all Bash prints, for the tree it runs for, and its exit status, with
# the compiled doctor's.
same_as_bash() {
  bash_full="$(PATH="$BIN:$UTIL" SHELL=/bin/bash bash_doctor 2>/dev/null)" && bash_rc=0 || bash_rc=$?
  out="$(BERCAIL_ROOT="$ROOT" PATH="$BIN:$UTIL" SHELL=/bin/bash node "$ROOT/src/main.ts" doctor 2>&1)" && rc=0 || rc=$?
  assert_eq "$bash_full" "$out" "the compiled doctor prints what bash prints" || return
  assert_eq "$bash_rc" "$rc" "the compiled doctor exits as bash does"
}

# A tree install.sh records as the source (install.sh and config/), at $1,
# its herdr-layout.sh $2 with its escapes expanded.
source_tree() {
  mkdir -p "$1/config/worktrunk"
  : >"$1/install.sh"
  printf '%b' "$2" >"$1/config/worktrunk/herdr-layout.sh"
}

# bstack's minimum Pi, from lib/deps.json.
pi_min() {
  jq -r '.[] | select(.name == "pi") | .min' "$ROOT/lib/deps.json"
}

# The declared pin must also agree with the independent Bash doctor.
bridge_pin() {
  jq -r '.[] | select(.name == "pi-claude-bridge") | "\(.source)@\(.known)"' "$ROOT/lib/deps.json"
}

# An offline status command that checks the three overrides are absent, not empty.
claude_login() {
  export FAKE_STATUS_EXIT="$1" FAKE_STATUS_METHOD=claude.ai
  cat >"$BIN/claude" <<'SH'
#!/bin/sh
[ "$*" = 'auth status --json' ] && [ "$BERCAIL_CANARY" = kept ] || exit 9
[ -z "${ANTHROPIC_API_KEY+x}${ANTHROPIC_BASE_URL+x}${ANTHROPIC_AUTH_TOKEN+x}" ] || exit 9
printf '{"loggedIn":true,"authMethod":"%s","email":"synthetic@example.invalid"}\n' "$FAKE_STATUS_METHOD"
echo synthetic-stderr >&2
exit "$FAKE_STATUS_EXIT"
SH
  chmod +x "$BIN/claude"
  export ANTHROPIC_API_KEY=synthetic-key ANTHROPIC_BASE_URL=https://synthetic.invalid ANTHROPIC_AUTH_TOKEN="" BERCAIL_CANARY=kept
}

# Pi's user settings declaring the bridge.
bridge_settings() {
  mkdir -p "$HOME/.pi/agent"
  jq -n --arg pin "$(bridge_pin)" '{packages: [$pin]}' >"$HOME/.pi/agent/settings.json"
}

# worktrunk's herdr-layout.sh: $1 with its escapes expanded.
installed_helper() {
  mkdir -p "$HOME/.config/worktrunk"
  printf '%b' "$1" >"$HOME/.config/worktrunk/herdr-layout.sh"
}

# bercail's keys.json at $1: the shipped one, its layout:bercail section
# merged with $2.
shipped_keys() {
  mkdir -p "$(dirname "$1")"
  jq --argjson more "$2" '.["layout:bercail"] += $more' "$ROOT/bercail/keys.json" >"$1"
}

# Herdr's update notes in $1: its cached changelog's text $2, with its escapes
# expanded, and update-notes.json's text $3.
update_notes() {
  mkdir -p "$1"
  printf '%b' "$2" >"$1/update-notes-cache.md"
  printf '%s' "$3" >"$1/update-notes.json"
}

# Herdr's installed.json in $1: JSON text $2.
installed_mods() {
  mkdir -p "$1"
  printf '%s' "$2" >"$1/installed.json"
}

# Install each shipped skill in the fixture and link it where Pi discovers it.
installed_skills() (
  source "$ROOT/lib/common.sh"
  mkdir -p "$HOME/.pi/agent/skills"
  for id in "${BERCAIL_SKILL_IDS[@]}"; do
    mkdir -p "$HOME/.agents/skills/$id"
    cp "$ROOT/skills/$id/SKILL.md" "$HOME/.agents/skills/$id/"
    ln -s "$HOME/.agents/skills/$id" "$HOME/.pi/agent/skills/$id"
  done
)

# bstack's deployed Pi profile: each file doctor_bstack wants.
deployed_profile() (
  source "$ROOT/lib/common.sh"
  source "$ROOT/lib/bstack.sh"
  for rel in "${BSTACK_PI_RENDERED[@]}" extensions/fallback.ts extensions/provider-error.ts extensions/guard.ts \
    guard-ask.ts extensions/siblings.ts extensions/actor.ts extensions/review.ts "$BSTACK_PI_EMPHASIS" models lead.json review.json roles.json; do
    mkdir -p "$(dirname "$BSTACK_PI_DIR/$rel")"
    : >"$BSTACK_PI_DIR/$rel"
  done
  # What a deploy writes with no model in Pi's catalog.
  printf 'claude=\nfable=\ngpt=\n' >"$BSTACK_PI_DIR/models"
)

# A host where nothing is missing, its config.toml one with problems. It sets
# dead and guard, the fallback's and the guard's records, and early and late,
# the times in them.
healthy_host() {
  local cmd
  for cmd in hc git bd fzf bgrep my-review; do tool "$cmd"; done
  # pi prints bstack's minimum for --version and lists the bridge's models.
  cat >"$BIN/pi" <<SH
#!/bin/sh
case "\$*" in
  --version) echo '$(pi_min)';;
  '--offline -e $(bridge_pin) --list-models') printf 'provider model context max-out thinking\nclaude-bridge sample 1 1 no\nopenai gpt-6.10-astra 1 1 yes\n';;
  '--offline --list-models') printf 'provider model context max-out thinking\nopenai gpt-6.3-astra 1 1 yes\nopenai gpt-6.2-sol 1 1 yes\n';;
  'auth check --provider openai --no-refresh --json') printf '%s\n' "\${FAKE_OPENAI_STATUS:-null}";;
  *) exit 1;;
esac
SH
  chmod +x "$BIN/pi"
  bridge_settings
  claude_login 0
  tool wt "wt v0.83.0"
  tool herdr-app "herdr-app 9007199254740992.9 (build 9007199254740994.0)"
  printf '# >>> bercail\n# <<< bercail\n' >"$HOME/.bashrc"
  source_tree "$HOME/.local/share/bercail/release" 'helper\n'
  installed_helper 'helper\n'
  mkdir -p "$HOME/.config/herdr-app/layouts"
  printf '{ not json' >"$BATS_TEST_TMPDIR/layout.json"
  ln -s "$BATS_TEST_TMPDIR/layout.json" "$HOME/.config/herdr-app/layouts/bercail.json"
  cp -R "$ROOT/bercail/mods" "$HOME/.config/herdr-app/"
  ln -sf "$ROOT/bercail/mods/bercail-pane/LICENSE" "$HOME/.config/herdr-app/mods/bercail-pane/LICENSE"
  cp "$ROOT/bercail/keys.json" "$HOME/.config/herdr-app/"
  shipped_keys "$HOME/.local/share/bercail/herdr-app/keys.json" \
    '{"ctrl-shift-c":"x","new-key":"a\nb\r","ctrl-shift-r":{"was":[1]}}'
  update_notes "$HOME/.config/herdr-app" '## [9007199254740993.1] - a\n## [9007199254740993.01]\n' '{"last_run":"9007199254740993.0"}'
  installed_mods "$HOME/.config/herdr-app" '{"spaces":{"main.js":"new"},"agents":{"main.js":"1cf79c0c5f578fcd"}}'
  installed_skills
  deployed_profile
  # The fallback's dead providers: the last appended per provider in the last day, by provider.
  dead="$XDG_STATE_HOME/bercail/fallback-dead.jsonl"
  early="$(jq -nr 'now - 7200 | todate')" late="$(jq -nr 'now - 60 | todate')"
  mkdir -p "$(dirname "$dead")"
  {
    printf '{"at":"%s","provider":"claude-bridge","model":"m","reason":"expired"}\nnot json\n' "$(jq -nr 'now - 86460 | todate')"
    printf '{"at":"%s","provider":"openai","model":"openai/a","reason":"newest"}\n' "$late"
    printf '{"at":"%s","provider":"openai","model":"openai/b","reason":"402 out of credits"}\n' "$early"
    printf '{"at":"%s","provider":"anthropic","model":"anthropic/c","reason":"no credits"}\n' "$late"
  } >"$dead"
  # The guard's week: warnings and refusals counted, every recent reason grouped.
  guard="$XDG_STATE_HOME/bercail/guard-warnings.jsonl"
  {
    printf '{"at":"%s","kind":"refusal","reasons":["old"]}\nnot json\n' "$(jq -nr 'now - 604860 | todate')"
    printf '{"at":"%s","kind":"warning","reasons":["ran","lost track"]}\n' "$late"
    printf '{"at":"%s","kind":"warning","reasons":["ran"]}\n' "$early"
    printf '{"at":"%s","kind":"refusal","reasons":["blocked"]}\n' "$late"
  } >"$guard"
  # Only this case's PATH has realpath: Pi's links are ours only through it.
  ln -s "$(command -v realpath)" "$UTIL/realpath"
  rm "$HOME/.pi/agent/skills/why" "$HOME/.pi/agent/skills/how"
  ln -s ../../../.agents/skills/why "$HOME/.pi/agent/skills/why"
  mkdir "$HOME/.pi/agent/skills/how"
  # Hyprland, whatever this host's Omarchy: herdr-app in a comment binds it.
  mkdir -p "$HOME/.config/hypr"
  printf -- '-- herdr-app\n' >"$BATS_TEST_TMPDIR/bindings.lua"
  ln -s "$BATS_TEST_TMPDIR/bindings.lua" "$HOME/.config/hypr/bindings.lua"
  cat >"$HOME/.config/bercail/config.toml" <<'EOF'
[layout]
review = "my-review --flag"
colour = "red"
[git]
"~/Work/a" = "gh"
"~/Work/b" = "svn"
[policy."~/Work/a"]
push = "main"
merge_style = "squash"
[broken
EOF
}

# Both whole doctors with HC_BIN=$1 (set, even empty): their output and statuses.
both_doctors() {
  bash_out="$(HC_BIN="$1" PATH="$BIN:$UTIL" SHELL=/bin/bash bash_doctor 2>/dev/null)" && bash_rc=0 || bash_rc=$?
  out="$(BERCAIL_ROOT="$ROOT" HC_BIN="$1" PATH="$BIN:$UTIL" SHELL=/bin/bash node "$ROOT/src/main.ts" doctor 2>/dev/null)" && rc=0 || rc=$?
}

@test "the runtime identity prints as bash prints it, before hc's warning, and changes neither doctor's status" {
  [[ "$(uname)" == Linux ]] || skip "a live startup record needs /proc"
  local cmd stat runtime bash_out out bash_rc rc rcs rev=0123456789abcdef0123456789abcdef01234567
  local state="$XDG_STATE_HOME/bercail"
  for cmd in herdr-app bd fzf pi; do tool "$cmd"; done
  tool hc "hc 0.1.23"
  export FIXTURE_OID="$rev"
  cat >"$BIN/git" <<'SH'
#!/bin/sh
printf '%s\n' "$*" >>"$0.argv"
if [ "$#" = 6 ] && [ "$1" = -C ] && [ "$2" = "$ROOT" ] && [ "$3" = rev-parse ] &&
   [ "$4" = --is-inside-work-tree ] && [ "$5" = --show-prefix ] && [ "$6" = HEAD ]; then
  printf 'true\n\n%s\n' "$FIXTURE_OID"
else
  echo 'git version 2.47.0'
fi
SH
  chmod +x "$BIN/git"
  stat="$(<"/proc/$$/stat")"
  mkdir -p "$state/runtime" "$state/desk-sessions" "$HOME/.local/share/bercail/shep"
  jq -n --argjson pid $$ --arg t "$(awk '{ print $20 }' <<<"${stat##*)}")" \
    '{pid: $pid, start_ticks: $t, desk: "t1", session: "secret-canary", generation: "shep-workflow-2", guard_generation: "UNKNOWN"}' \
    >"$state/runtime/$$.json"
  jq -n --argjson pid $$ '{pid: $pid, address: "t9", session: "secret-canary"}' >"$state/desk-sessions/t9.json"
  printf 'old rules\n' >"$HOME/.local/share/bercail/shep/SHEP.md"
  same_as_bash
  assert_contains "$out" $'\n\nRuntime identity (read-only):\n  source revision  '"$rev"$'\n  installed revision  UNKNOWN (resource fingerprints below)\n  sha256  lib/shep.sh source='"$(sha256sum <"$ROOT/lib/shep.sh" | cut -d' ' -f1)"$' installed=UNKNOWN\n  sha256  shep/SHEP.md source='"$(sha256sum <"$ROOT/shep/SHEP.md" | cut -d' ' -f1)"' installed='"$(printf 'old rules\n' | sha256sum | cut -d' ' -f1)"$'\n' \
    "the tree Bash runs for is the source, at the revision git names for it, and different bytes both show"
  assert_contains "$out" $'\n  loaded  t1 generation=shep-workflow-2 guard=UNKNOWN\n  loaded  t9 generation=UNKNOWN guard=UNKNOWN\n  --  todos: no target ' \
    "the live record, then the legacy desk, end the block"
  [[ "$out" != *secret-canary* ]] || fail "a record's session is never shown"
  assert_eq 2 "$(grep -Fxc -- "-C $ROOT rev-parse --is-inside-work-tree --show-prefix HEAD" "$BIN/git.argv")" "each doctor asks git once"
  tool hc "hc 0.1.22"
  both_doctors ""
  assert_contains "$out" $'\n  loaded  t9 generation=UNKNOWN guard=UNKNOWN\n  warning  installed hc 0.1.22 predates' "hc's warning follows the block"
  rcs="$bash_rc $rc"
  # A snapshot that fails (the runtime folder a file) or dies (a number JSON
  # cannot hold) is unavailable to both, and the rest still runs.
  rm -r "$state/runtime"
  for runtime in file huge; do
    if [[ "$runtime" == file ]]; then
      printf 'not a folder\n' >"$state/runtime"
    else
      rm "$state/runtime" && mkdir "$state/runtime"
      printf '{"pid":1e999}\n' >"$state/runtime/huge.json"
    fi
    both_doctors ""
    assert_eq "$(runtime_block <<<"$bash_out")" "$(runtime_block <<<"$out")" "$runtime: the compiled block is bash's"
    assert_contains "$out" $'\n\nRuntime identity (read-only):\n  UNKNOWN  runtime evidence unavailable (Node and the compiled bercail are required)\n  warning  installed hc 0.1.22 predates' \
      "$runtime: unavailable, then hc's warning"
    assert_eq "$rcs" "$bash_rc $rc" "$runtime: neither doctor's status changes"
  done
  assert_eq "1 1" "$rcs" "the stand-ins' earlier failures fail both"
}

@test "a repo's desk secret prints as bash prints it, usable or not, with bash's status, and never its token" {
  local cmd i bash_full bash_rc out rc repo="$BATS_TEST_TMPDIR/work/repo" secret="$BATS_TEST_TMPDIR/secrets/repo.op"
  local shim="$HOME/.local/share/bercail/pi/op-shim/op" token="ops_canary-$RANDOM$RANDOM"
  for cmd in herdr-app hc bd fzf pi; do tool "$cmd"; done
  # No folder is a checkout: this git fails the one question desk_secret_problem asks.
  printf '#!/bin/sh\n[ "$#" = 3 ] && [ "$3" = rev-parse ] && exit 128\necho "git version 2.47.0"\n' >"$BIN/git"
  chmod +x "$BIN/git"
  mkdir -p "$repo" "${shim%/*}"
  mkdir -m 700 "${secret%/*}"
  printf '%s\n' "$token" >"$secret"
  chmod 600 "$secret"
  printf '[desk_secrets."%s"]\nop_service_account = "%s"\n' "$repo" "$secret" >"$HOME/.config/bercail/config.toml"
  # The shim's stand-in: asked for whoami on that file, it answers as these say.
  export FAKE_OP_SECRET="$secret" FAKE_OP_TYPE=SERVICE_ACCOUNT FAKE_OP_EXIT=0
  cat >"$shim" <<'SH'
#!/bin/sh
[ "$*" = 'whoami --format json' ] && [ "$BERCAIL_OP_SERVICE_ACCOUNT" = "$FAKE_OP_SECRET" ] || exit 9
printf '{"user_type":"%s"}\n' "$FAKE_OP_TYPE"
exit "$FAKE_OP_EXIT"
SH
  chmod +x "$shim"
  local -a want=(
    "  ok  desk secret for $repo: present, 0600, service account"
    "  unusable  desk secret for $repo: $secret is readable by others; chmod 600 it. Its desks ask the 1Password app instead"
    "  missing  op shim $shim, which the desk secret for $repo needs (run: bercail update)"
    "  missing  op (the 1Password CLI) in /usr/bin, /usr/local/bin or /opt/homebrew/bin, where you cannot write it, which the desk secret for $repo needs"
    "  failing  desk secret for $repo: op whoami through the shim is not a service account (an expired or revoked token?)"
    # A folder where the shim goes: a broken deploy, not a revoked token.
    "  missing  op shim $shim, which the desk secret for $repo needs (run: bercail update)"
  )
  for i in "${!want[@]}"; do
    case "$i" in
      1) chmod 640 "$secret" ;;
      2) chmod 600 "$secret" && chmod -x "$shim" ;;
      3) chmod +x "$shim" && FAKE_OP_EXIT=127 ;;
      4) FAKE_OP_EXIT=0 FAKE_OP_TYPE=HUMAN ;;
      5) rm "$shim" && mkdir "$shim" ;;
    esac
    same_as_bash
    assert_contains "$out" $'\n'"${want[i]}"$'\n  --  todos: no target ' "case $i: its line, the last before the todos"
    assert_eq "$bash_rc" "$rc" "case $i: the compiled doctor's status is bash's"
    [[ "$bash_full$out" != *"$token"* ]] || fail "case $i: a doctor shows the token"
  done
}

# todo.json as `bercail todo target add home <the list's URL>` writes it, for backend $1 on account $2.
todo_target() {
  jq -n --arg b "$1" --arg a "$2" '{targets: {home: {backend: $b, account: $a, project: "222", todolist: "333",
    url: "https://3.basecamp.com/111/buckets/222/todolists/333", label: "to-do list"}}}' >"$HOME/.config/bercail/todo.json"
}

@test "todo targets print as bash prints them, whatever their list answers, with bash's status, and never basecamp's token" {
  local cmd i bash_full bash_rc out rc targets="$HOME/.config/bercail/todo.json" token="bc_canary-$RANDOM$RANDOM"
  local was="basecamp, logged in; to-do list \"bercail\" in Home"
  for cmd in herdr-app hc git bd fzf pi; do tool "$cmd"; done
  # basecamp's stand-in: its login and the one list, as these files say.
  export FAKE_BC="$BATS_TEST_TMPDIR/basecamp"
  mkdir "$FAKE_BC"
  printf '{"ok":true,"data":{"authenticated":false,"token":"%s"}}\n' "$token" >"$FAKE_BC/auth"
  printf '{"ok":true,"data":{"id":333,"title":"bercail","bucket":{"name":"Home"}}}\n' >"$FAKE_BC/list"
  cat >"$BATS_TEST_TMPDIR/basecamp.sh" <<'SH'
#!/bin/sh
printf '%s\n' "$*" >>"$FAKE_BC/argv"
case "$*" in
  'auth status --json') cat "$FAKE_BC/auth" ;;
  'todolists show 333 --in 222 --account 111 --json') cat "$FAKE_BC/list" && [ ! -e "$FAKE_BC/err" ] || { cat "$FAKE_BC/err" >&2; exit 1; } ;;
  *) exit 9 ;;
esac
SH
  chmod +x "$BATS_TEST_TMPDIR/basecamp.sh"
  local -a want=(
    "  --  todos: no target (bercail todo target add <name> <to-do list URL>; docs/config.md#todos)"
    "  broken  todos: $targets is not the JSON bercail todo writes; fix it, or move it away and add the targets again"
    # The backends bercail has are lib/todo/'s: the compiled doctor's list is Bash's.
    "  unknown  todos home: todo target \"home\" names backend \"trello\", which bercail does not have (it has: basecamp)"
    "  missing  todos home: basecamp, the basecamp CLI is not installed (https://github.com/basecamp/basecamp-cli)"
    "  incomplete  todos home: basecamp, account, project and todolist are not all numbers ($targets; docs/config.md#todos)"
    "  --  todos home: basecamp, not logged in (you run: basecamp auth login --device-code)"
    "  ok  todos home: $was"
    "  unreachable  todos home: basecamp, logged in, but to-do list 333 does not answer: basecamp todolists show failed: Error: no list 333   try again"
    "  ok  todos config: $was"$'\n'"  hint  todos: \"config\" is [todo] in config.toml; move it: bercail todo target add <name> <its URL>, bercail todo route --default <name>, then delete [todo] and [todo.basecamp] from config.toml"
  )
  for i in "${!want[@]}"; do
    case "$i" in
      1) printf '[]\n' >"$targets" ;;
      2) todo_target trello 111 ;;
      3) todo_target basecamp 111 ;;
      4) todo_target basecamp 1x1 && ln -s "$BATS_TEST_TMPDIR/basecamp.sh" "$BIN/basecamp" ;;
      5) todo_target basecamp 111 ;;
      6) sed -i.bak 's/false/true/' "$FAKE_BC/auth" ;;
      7) printf 'Error: no list 333\n  try again \n\n' >"$FAKE_BC/err" ;;
      # The old [todo] list, a number as config.toml writes one or as text.
      8) rm "$targets" "$FAKE_BC/err" &&
        printf '[todo]\nbackend = "basecamp"\n[todo.basecamp]\naccount = 111\nproject = "222"\ntodolist = 333\n' >"$HOME/.config/bercail/config.toml" ;;
    esac
    same_as_bash
    assert_contains "$out" $'\n'"${want[i]}"$'\n\nScratch (' "case $i: its lines, the last before Scratch's header"
    assert_eq "$bash_rc" "$rc" "case $i: the compiled doctor's status is bash's"
    [[ "$bash_full$out" != *"$token"* ]] || fail "case $i: a doctor shows basecamp's token"
    [[ "$i" -gt 4 || ! -e "$FAKE_BC/argv" ]] || fail "case $i: basecamp ran before its target was complete"
  done
  assert_eq "8 6 14" "$(grep -cx 'auth status --json' "$FAKE_BC/argv") $(grep -cx 'todolists show 333 --in 222 --account 111 --json' "$FAKE_BC/argv") $(wc -l <"$FAKE_BC/argv" | tr -d ' ')" \
    "each doctor asks for the login, then for the list once logged in, and nothing else"
  # Targets that are no object: no target line and no hint, and Bash's doctor goes on.
  : >"$HOME/.config/bercail/config.toml"
  printf '{"targets":"abc"}\n' >"$targets"
  same_as_bash
  assert_eq "$bash_rc" "$rc" "targets that are no object: the compiled doctor's status is bash's"
  [[ "$out" != *"todos"* ]] || fail "targets that are no object print a todos line: $out"
  # A BOM jq prints before a number keeps it from being one.
  printf '{"targets":{"home":{"backend":"basecamp","account":"\\ufeff111","project":"222","todolist":"333"}}}\n' >"$targets"
  same_as_bash
  assert_contains "$out" "  incomplete  todos home: basecamp, account" "a BOM before the account"
  # A list of targets: jq's own error on looking one up prints with it.
  printf '{"targets":[{"backend":"basecamp"}]}\n' >"$targets"
  same_as_bash
  assert_contains "$out" "  unknown  todos 0: jq: error" "jq's words on a list of targets"
  # The hint's jq fails on a second value: what it printed before is no hint.
  printf '%s\n' '{"targets":{"config":{"backend":"basecamp","from":"config.toml"}}}' '{"targets":"abc"}' >"$targets"
  same_as_bash
}

@test "a todo list whose basecamp is killed by a signal is unreachable with 128 and the signal, as bash's \$? reads it" {
  local cmd bash_full bash_rc out rc
  for cmd in herdr-app hc git bd fzf pi; do tool "$cmd"; done
  todo_target basecamp 111
  # Logged in; asked for the list, it is killed by TERM before it prints anything.
  cat >"$BIN/basecamp" <<'SH'
#!/bin/sh
case "$*" in
  'auth status --json') echo '{"ok":true,"data":{"authenticated":true}}' ;;
  'todolists show 333 --in 222 --account 111 --json') kill -TERM "$$" ;;
  *) exit 9 ;;
esac
SH
  chmod +x "$BIN/basecamp"
  same_as_bash
  assert_contains "$out" $'\n'"  unreachable  todos home: basecamp, logged in, but to-do list 333 does not answer: basecamp todolists show failed: exit 143"$'\n' "the list's line"
}

@test "an Entire repo prints as bash prints it, whatever entire, Brain, Pi, the settings and gh say, with bash's status" {
  local cmd hook i bash_full bash_rc out rc repo="$BATS_TEST_TMPDIR/work/repo" plugins="$HOME/.local/share/entire/plugins/bin"
  local trust="$HOME/.pi/agent/trust.json" extension=.pi/extensions/entire/index.ts
  local good='{enabled: true, telemetry: false, commit_linking: "always", redaction: {pii: {enabled: true}}}'
  need git
  for cmd in herdr-app hc bd fzf pi; do tool "$cmd"; done
  # The real git, for this case only, in a repo that is both doctors' folder,
  # set up as bercail recommends: the five hooks, the extension committed.
  ln -s "$(command -v git)" "$UTIL/git"
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
  git_init "$repo"
  cd "$repo"
  mkdir -p .entire "${extension%/*}" "${trust%/*}" "$plugins"
  : >"$extension"
  for hook in prepare-commit-msg commit-msg post-commit post-rewrite pre-push; do
    printf '#!/bin/sh\n# Entire CLI hooks\n' >".git/hooks/$hook"
  done
  jq -n "$good"' + {strategy_options: {checkpoint_remote: {provider: "github", repo: "acme/checkpoints"}}}' >.entire/settings.json
  git add .entire .pi && git commit -qm entire
  git remote add origin git@github.com:acme/widgets.git
  printf '{"%s": true}\n' "${repo%/*}" >"$trust"
  # entire, and Brain or Graph: a version, a login and a status, as the
  # variables say. gh: GH_SAYS, for the repo it logs.
  printf '#!/bin/sh\ncase "$1 $2" in "version ") echo "Entire CLI $ENTIRE_IS" && exit "${ENTIRE_EXIT:-0}" ;; "auth status") [ -z "$ENTIRE_OUT" ] ;; *) exit 2 ;; esac\n' >"$BATS_TEST_TMPDIR/entire"
  printf '#!/bin/sh\ncase "$1" in version) echo "$BRAIN_IS" ;; status) echo "$BRAIN_STATUS" ;; *) exit 2 ;; esac\n' >"$BATS_TEST_TMPDIR/brain"
  printf '#!/bin/sh\necho "$*" >>"$0.log"\necho "$GH_SAYS"\n' >"$BIN/gh"
  chmod +x "$BATS_TEST_TMPDIR/entire" "$BATS_TEST_TMPDIR/brain" "$BIN/gh"
  export ENTIRE_IS=0.13.3 ENTIRE_OUT=1 GH_SAYS=PUBLIC BRAIN_IS=0.6.0
  export BRAIN_STATUS='{"hosted":{"repo_state":"connected"},"onboarding":{"daemon":{"installed":true}}}'
  # Each step's lines under the Entire header, by their status.
  local -a want=(
    "ok"
    "missing"
    "old missing warning warning hint hint hint hint warning"
    "ok ok missing warning ok ok"
    "ok ok ok ok ok warning"
    "ok ok ok ok ok ok"
    "ok ok ok ok ok unknown"
    "ok ok ok ok ok ok missing hint hint warning warning"
    "ok ok ok ok ok old old warning ok"
    "ok ok ok ok ok ok ok ok"
    "old ok ok ok ok ok ok ok"
    "ok ok ok ok ok ok ok ok"
    "ok ok ok ok ok old old ok ok"
    "ok ok ok ok ok ok ok unknown"
    "ok ok ok ok ok ok ok unknown"
    "ok ok ok ok ok ok ok unknown"
    "ok ok ok ok ok ok ok unknown"
    "ok unknown ok ok ok ok ok unknown"
    "ok ok ok ok ok unknown"
  )
  for i in "${!want[@]}"; do
    case "$i" in
      0) printf '{"enabled": false}\n' >.entire/settings.local.json ;;
      # No entire.
      1) rm .entire/settings.local.json ;;
      # An old one, logged out; a hook gone; the extension and Pi's trust
      # withdrawn; no setting bercail recommends; checkpoints to a public origin.
      2) ln -s "$BATS_TEST_TMPDIR/entire" "$BIN/entire" && rm .git/hooks/pre-push && git rm -q --cached "$extension" &&
        printf '{"%s": false}\n' "$repo" >"$trust" && printf '{"telemetry": true}\n' >.entire/settings.json ;;
      # A current one, logged in; no extension, no saved trust; local settings
      # that recommend the rest and keep checkpoints here.
      3) export ENTIRE_IS=0.14.1 ENTIRE_OUT="" && cp .git/hooks/commit-msg .git/hooks/pre-push && rm "$extension" "$trust" &&
        jq -n "$good"' + {strategy_options: {push_sessions: false}}' >.entire/settings.local.json ;;
      # As recommended, to a checkpoint repo that is public, private, then unknown.
      4) rm .entire/settings.local.json && git checkout -q HEAD -- .entire .pi && printf '{"%s": true}\n' "${repo%/*}" >"$trust" ;;
      # Pi's default, with no saved decision, trusts it too.
      5) export GH_SAYS=PRIVATE && rm "$trust" && printf '{"defaultProjectTrust": "always"}\n' >"${trust%/*}/settings.json" ;;
      6) export GH_SAYS="" ;;
      # Brain 0.6.0 with no Graph, not set up, its watcher in and its sync on, of a public origin.
      7) export GH_SAYS=PUBLIC && ln -s "$BATS_TEST_TMPDIR/brain" "$plugins/entire-brain" &&
        git remote set-url origin https://github.com/acme/widgets ;;
      # An old Brain and Graph, quiet, with setup's files not committed, then current and committed.
      8) export GH_SAYS=INTERNAL BRAIN_IS=0.4.9 BRAIN_STATUS='{}' && ln -s "$BATS_TEST_TMPDIR/brain" "$plugins/entire-graph" &&
        printf 'guide\n' >.entire/agent-guide.md && printf '<!-- entire-agent:begin -->\n' >AGENTS.md ;;
      9) export BRAIN_IS=0.6.0 && git add .entire AGENTS.md && git commit -qm brain ;;
      # Where Bash's doctor used to stop: an entire, then a Brain and Graph, with
      # no version; an entire that prints one and fails; a checkpoint_remote that
      # is no object.
      10) export ENTIRE_IS=nightly ;;
      11) export ENTIRE_IS=0.14.2 ENTIRE_EXIT=3 ;;
      12) export ENTIRE_EXIT=0 BRAIN_IS=dev ;;
      13) export BRAIN_IS=0.6.0 && printf '{"strategy_options": {"checkpoint_remote": "github:acme/x"}}\n' >.entire/settings.local.json ;;
      # An AGENTS.md bigger than a pipe is committed all the same. Checkpoints
      # to an origin that is not GitHub's: gh is not asked.
      14) printf '{"strategy_options": {"checkpoint_remote": null}}\n' >.entire/settings.local.json &&
        git remote set-url origin https://gitlab.com/acme/widgets.git &&
        { echo '<!-- entire-agent:begin -->' && head -c 400000 /dev/zero | tr '\0' x; } >AGENTS.md && git commit -qam big ;;
      # A path with github.com in it is no GitHub repo; a git that cannot name
      # its hooks folder; a folder where Brain's program goes is no Brain.
      15) git remote set-url origin file:///srv/repos/github.com/acme/widgets.git ;;
      16) git remote set-url origin https://example.org/mirror/@github.com/acme/widgets.git ;;
      17) printf '#!/bin/sh\ncase "$*" in *"--git-path hooks") exit 17 ;; esac\nexec "%s" "$@"\n' "$UTIL/git" >"$BIN/git" &&
        chmod +x "$BIN/git" ;;
      18) rm "$BIN/git" "$plugins/entire-brain" && mkdir "$plugins/entire-brain" ;;
    esac
    same_as_bash
    assert_eq "${want[i]}" "$(awk '/^Entire \(/ { p = 1; next } p && !NF { exit } p { print $1 }' <<<"$out" | paste -sd ' ' -)" \
      "step $i: the lines under Entire's header"
    assert_eq "$bash_rc" "$rc" "step $i: the compiled doctor's status is bash's"
  done
  assert_eq $'repo view acme/checkpoints --json visibility --jq .visibility\nrepo view acme/widgets --json visibility --jq .visibility' \
    "$(sort -u "$BIN/gh.log")" "gh is asked about the checkpoint repo and origin's, and nothing else"
}

@test "scratch and the temp dir print as bash prints them: an odd root, leases live, gone, held and odd, df's use and the last sweep, with bash's status" {
  local cmd i bash_full bash_rc out rc gone root="$BERCAIL_SCRATCH_ROOT" record="$XDG_STATE_HOME/bercail/tmp-sweep.json"
  [[ -d /proc/self ]] || skip "a folder's holder is read from /proc"
  need ps du numfmt
  for cmd in ps du numfmt; do ln -s "$(command -v "$cmd")" "$UTIL/$cmd"; done
  # A pid whose run has ended.
  true &
  gone=$!
  wait "$gone"
  # Each step's lines from the Scratch header on, by their first word.
  local -a want=(
    "Scratch ok Temp none"
    "Scratch invalid Temp ok none"
    "Scratch invalid Temp ok none"
    "Scratch ok Temp ok none"
    "Scratch leftover Temp high none"
    "Scratch ok Temp high none"
    "Scratch leftover Temp high ok"
  )
  for i in "${!want[@]}"; do
    case "$i" in
      # No root, no df, no sweep yet.
      0) ;;
      # A root that is a link, then one its group can write; df's use under 80%.
      1) mkdir "$root.real" && ln -s "$root.real" "$root" && export DF_SAYS="79 100" &&
        printf '#!/bin/sh\necho "Used 1K-blocks"\necho "$DF_SAYS"\n' >"$BIN/df" && chmod +x "$BIN/df" ;;
      2) rm "$root" && mkdir -m 770 "$root" ;;
      # A lease whose run is alive: this test's.
      3) chmod 700 "$root" && mkdir "$root/$$" && : >"$root/.$$" ;;
      # One whose run has ended, beside a lease that is a link and one that is
      # no pid, each with a folder; df's use at 80%.
      4) mkdir "$root/$gone" "$root/99999999" "$root/1x" && echo left >"$root/$gone/file" && : >"$root/.$gone" &&
        ln -s ".$gone" "$root/.99999999" && : >"$root/.1x" && export DF_SAYS="80 100" ;;
      # A live process has the ended run's folder as TMPDIR, once it is sleep.
      5) TMPDIR="$root/$gone" sleep 300 &
        HOLDER=$!
        for _ in $(seq 1 100); do [[ "$(cat "/proc/$HOLDER/comm" 2>/dev/null)" != sleep ]] || break; sleep 0.05; done ;;
      # It ends; a sweep left its record.
      6) kill "$HOLDER" && { wait "$HOLDER" || true; } && HOLDER="" && mkdir -p "${record%/*}" &&
        printf '{"at":"2026-12-06T10:00:00Z","root":"/tmp","days":2,"removed":3}\n' >"$record" ;;
    esac
    same_as_bash
    assert_eq "${want[i]}" "$(awk '/^Scratch \(/ { p = 1 } p && NF { print $1 }' <<<"$out" | paste -sd ' ' -)" \
      "step $i: the lines from Scratch's header on"
    assert_eq "$bash_rc" "$rc" "step $i: the compiled doctor's status is bash's"
  done
  assert_contains "$out" "  leftover  $root/$gone ($(du -sh "$root/$gone" | cut -f1); bercail scratch sweep removes it)" "the leftover's size is du's"
  assert_contains "$out" "  high  80K used of 100K (80%); " "the use is df's, as numfmt writes it"
  assert_contains "$out" "  ok  last sweep 2026-12-06T10:00:00Z: removed 3 entries older than 2 days" "the last sweep is its record's"
  # Where Bash's doctor used to stop: a leftover du cannot read all of, then a df use that is no number.
  mkdir -m 0 "$root/$gone/locked"
  same_as_bash
  assert_eq "$bash_rc" "$rc" "a leftover du cannot read all of: the compiled doctor's status is bash's"
  assert_contains "$out" "  leftover  $root/$gone (" "a leftover du cannot read all of is named"
  chmod 700 "$root/$gone/locked"
  export DF_SAYS="x 100"
  same_as_bash
  assert_eq "$bash_rc" "$rc" "a df use that is no number: the compiled doctor's status is bash's"
  [[ "$out" != *" used of "* ]] || fail "a df use that is no number prints a use line"
  # Numbers with a leading 0 are decimal, as df means them.
  export DF_SAYS="080 0100"
  same_as_bash
  assert_contains "$out" "  high  80K used of 100K (80%); " "padded numbers are decimal"
  assert_eq "$bash_rc" "$rc" "padded df numbers: the compiled doctor's status is bash's"
}

@test "test slots print as bash prints them: no folder, an invalid count, no flock, all free, a held slot and a waiter, with bash's status" {
  local i bash_full bash_rc out rc dir="$XDG_STATE_HOME/bercail/test-slots" config="$HOME/.config/bercail/config.toml"
  need flock
  # Each step's lines from the Test slots header on, by their first word.
  local -a want=("" "Test invalid" "Test off" "Test ok" "Test held" "Test held waiting" "Test waiting")
  for i in "${!want[@]}"; do
    case "$i" in
      # No folder: no test run here yet.
      0) ;;
      # [tests] slots that is no count, then one that is, where there is no flock.
      1) mkdir -p "$dir" && printf '[tests]\nslots = 0\n' >"$config" ;;
      2) printf '[tests]\nslots = 3\n' >"$config" ;;
      # flock, and a slot file nobody locks: free, whatever it says. No kill
      # program: Bash's is a builtin.
      3) ln -s "$(command -v flock)" "$BIN/flock" &&
        echo "an ended run in /old, pid 1, since 09:00:00" >"$dir/slot.1" ;;
      # A slot a live process holds: sleep, on the lock this shell took for it.
      4) echo "tests/run.sh in /w, pid 4242, since 10:00:00" >"$dir/slot.2" && exec 9<"$dir/slot.2" && flock -n 9 &&
        { sleep 300 <&9 9<&- & } && HOLDER=$! && exec 9<&- ;;
      # A run waiting for one, its pid alive: this test's.
      5) echo "tests/run.sh in /v, pid $$, waiting since 10:00:01" >"$dir/wait.$$" ;;
      # The holder ends; its file still names it.
      6) kill "$HOLDER" && { wait "$HOLDER" || true; } && HOLDER="" ;;
    esac
    same_as_bash
    assert_eq "${want[i]}" "$(awk '/^Test slots/ { p = 1 } p && NF { print $1 }' <<<"$out" | paste -sd ' ' -)" \
      "step $i: the lines from the Test slots header on"
    assert_eq "$bash_rc" "$rc" "step $i: the compiled doctor's status is bash's"
    # The section is doctor's last: $(...) dropped its last line break.
    case "$i" in
      1) assert_contains "$out"$'\n' $'\nTest slots:\n  invalid  [tests] slots = 0 (a whole number above 0)\n' "the count is named as written" ;;
      2) assert_contains "$out" "; [tests] slots = 3):"$'\n  off  no flock here' "the header names the count" ;;
      5) assert_contains "$out"$'\n' $'\n  held  tests/run.sh in /w, pid 4242, since 10:00:00\n  waiting  tests/run.sh in /v, pid '"$$, waiting since 10:00:01"$'\n' \
        "the holder's line, then the waiter's" ;;
    esac
  done
  # A live waiter's file that cannot be read: no line for it, and Bash's doctor
  # goes on. Root reads any file, so this needs another user.
  ((EUID != 0)) || return 0
  chmod 000 "$dir/wait.$$"
  same_as_bash
  chmod 644 "$dir/wait.$$"
  assert_eq "$bash_rc" "$rc" "an unreadable waiter file: the compiled doctor's status is bash's"
  assert_contains "$out"$'\n' $'\n  ok  all free\n' "an unreadable waiter file has no line"
}

@test "routines print as bash prints them: none, valid and invalid ones, every built-in, no flock, the loop running or not and its last tick in the local zone, what a dispatch left out, with bash's status" {
  local i f bash_full bash_rc out rc dead guard early late dir="$XDG_STATE_HOME/bercail/routines" config="$HOME/.config/bercail/config.toml"
  local head=$'[layout]\nreview = "my-review --flag"\n' loop="routine loop: not running (never ticked); the desk mod starts it while Herdr is open, or run bercail routine start"
  local valid=$'[routine.morning]\ncommand = ["~/bin/check", "--json"]\nat = "Mon 08:00"\n[routine.deps]\nrun = "deps"\nevery = "2h"\n'
  need flock
  healthy_host
  local -a builtins=("$ROOT"/lib/routine/*.sh)
  # Each step's lines from the Routines header on, by their first word, and its status.
  local -a want=("" "Routines missing missing ok ok" "Routines missing missing$(printf ' ok%.0s' "${builtins[@]}")"
    "Routines missing invalid invalid invalid invalid invalid" "Routines missing ok ok" "Routines ok ok ok" "Routines ok ok ok"
    "Routines missing ok ok" "Routines missing ok warning" "Routines missing ok")
  local -a status=(0 1 1 1 1 0 0 1 1 1)
  for i in "${!want[@]}"; do
    case "$i" in
      # No routine: no section, and nothing else is missing.
      0) printf '%s' "$head" >"$config" ;;
      # One at a time of day and one every so often, where there is no flock.
      1) printf '%s' "$head$valid" >"$config" ;;
      # Each built-in lib/routine/ has: the compiled doctor's list is Bash's.
      2) { printf '%s' "$head" && for f in "${builtins[@]}"; do f="${f##*/}" &&
        printf '[routine.%s]\nrun = "%s"\nevery = "1h"\n' "${f%.sh}" "${f%.sh}"; done; } >"$config" ;;
      # flock, the true it runs, and no loop yet. Each entry is wrong its own way; a number prints as written.
      3) ln -s "$(command -v flock)" "$BIN/flock" && ln -s "$(type -P true)" "$UTIL/true" && { printf '%s' "$head" &&
        printf '[routine.%s]\n%s\n' '"bad name"' $'run = "deps"\nat = "08:00"' nope $'run = "nope"\nevery = "1h"' \
          both $'run = "deps"\ncommand = ["x"]\nevery = "1h"' nolist $'command = "x"\nevery = "1h"' \
          late $'run = "deps"\nevery = 12345678901234567890'; } >"$config" ;;
      # The loop ticked and ended: its lock is there and nobody holds it. The tick prints in the local zone.
      4) printf '%s' "$head$valid" >"$config" && mkdir -p "$dir" && : >"$dir/.loop.lock" &&
        printf '{"at":1765000000}\n' >"$dir/tick.json" && export TZ=Asia/Kolkata ;;
      # The loop runs: sleep, on the lock this shell took for it.
      5) exec 9<"$dir/.loop.lock" && flock -n 9 && { sleep 300 <&9 9<&- & } && HOLDER=$! && exec 9<&- ;;
      # A tick that is no time.
      6) printf '{"at":"soon"}\n' >"$dir/tick.json" ;;
      # The loop ends.
      7) kill "$HOLDER" && { wait "$HOLDER" || true; } && HOLDER="" ;;
      # An entire-dispatch routine whose last run left repos out, then none.
      8) printf '%s[routine.disp]\nrun = "entire-dispatch"\nat = "08:00"\n' "$head" >"$config" &&
        mkdir -p "$dir/disp" && printf 'gh/o/e (in eu, not us)\n' >"$dir/disp/left-out" ;;
      9) : >"$dir/disp/left-out" ;;
    esac
    same_as_bash
    assert_eq "${want[i]}" "$(awk '/^Routines \(/ { p = 1 } p && NF { print $1 }' <<<"$out" | paste -sd ' ' -)" \
      "step $i: the lines from the Routines header on"
    assert_eq "${status[i]}" "$rc" "step $i: both doctors' status"
    case "$i" in
      1) assert_contains "$out" $'\n\nRoutines ([routine.<name>] in '"$config"$'):\n  missing  flock: no routine runs without it; install it (util-linux on Linux, brew install flock on macOS)\n  missing  '"$loop"$'\n  ok  routine morning: at Mon 08:00\n  ok  routine deps: every 2h' \
        "the header, no flock, no loop, then each routine and when it runs" ;;
      3) assert_contains "$out" $'\n  missing  '"$loop"$'\n  invalid  routine "bad name": a name is letters, digits, - and _, at most 64 of them\n  invalid  routine nope: no built-in nope (lib/routine/<name>.sh)\n  invalid  routine both: run and command are both set\n  invalid  routine nolist: command must be a list of strings, like ["~/bin/check", "--json"]\n  invalid  routine late: every must be <n>m, <n>h or <n>d, at least 1m, not 12345678901234567890' \
        "each invalid routine says what is wrong with it" ;;
      4) assert_contains "$out" "  missing  routine loop: not running (last tick 2025-12-06 11:16); " "the last tick, in the local zone" ;;
      5) assert_contains "$out" $'\n  ok  routine loop: running, last tick 2025-12-06 11:16\n' "the loop holds its lock" ;;
      6) assert_contains "$out" $'\n  ok  routine loop: running, never ticked\n' "a tick that is no time is no tick" ;;
      8) assert_contains "$out" $'\n  ok  routine disp: at 08:00\n  warning  routine disp: its last dispatch left out gh/o/e (in eu, not us); a dispatch takes at most 5 repos, in one jurisdiction' \
        "what the last dispatch left out" ;;
    esac
  done
}

@test "the first pi of a shell that never finishes: both doctors wait their 10 s, and the compiled one, on a terminal, gives its shell none and ends its job" {
  [[ "$(uname)" == Linux ]] || skip "script -c and /dev/tty as on Linux"
  need script setsid timeout
  local out bash_out started job pty
  pty="$(command -v script)"
  ln -s "$(command -v setsid)" "$BIN/setsid"
  ln -s "$(command -v timeout)" "$BIN/timeout"
  # A bash -p stand-in for the person's shell: it reads only the fixture rc.
  mkdir -p "$HOME/shells"
  printf '#!/bin/bash -p\n[ "$1" = -ic ] || exit 9\n. "$HOME/.bashrc"\neval "$2"\n' >"$HOME/shells/bash"
  chmod +x "$HOME/shells/bash"
  cat >"$HOME/.bashrc" <<'SH'
for fd in 0 1 2; do [ -t "$fd" ] && echo "$fd" >>"$HOME/tty"; done
(: </dev/tty) 2>/dev/null && echo ctty >>"$HOME/tty"
sleep 60 & echo $! >>"$HOME/jobs"
wait
SH
  export DESK_SHELL="$HOME/shells/bash"
  bash_out="$(PATH="$BIN:$UTIL" SHELL="$DESK_SHELL" bash_doctor 2>/dev/null || :)"
  rm -f "$HOME/tty"
  started="$SECONDS"
  # script(1) runs this with $SHELL -c, a terminal as its stdin and stdout.
  out="$(BERCAIL_ROOT="$ROOT" PATH="$BIN:$UTIL" SHELL=/bin/sh "$pty" -qec \
    '[ -t 0 ] && [ -t 1 ] && echo doctor-on-a-tty; SHELL="$DESK_SHELL" exec node "$BERCAIL_ROOT/src/main.ts" doctor' /dev/null 2>&1 | tr -d '\r')" || :
  (( SECONDS - started >= 10 && SECONDS - started < 20 )) || fail "the compiled doctor took $((SECONDS - started))s"
  assert_contains "$out" "doctor-on-a-tty" "doctor itself ran on a terminal"
  assert_eq "$(grep -F "  unchecked  an interactive bash's pi:" <<<"$bash_out")" \
    "$(grep -F "  unchecked  an interactive bash's pi:" <<<"$out")" "the compiled doctor says what bash says"
  assert_contains "$out" "  unchecked  an interactive bash's pi: $DESK_SHELL -ic gave no answer within 10 s" "no answer in 10 s"
  [[ ! -e "$HOME/tty" ]] || fail "the shell had a terminal: $(<"$HOME/tty")"
  while read -r job; do
    ! kill -0 "$job" 2>/dev/null || fail "the rc's job $job outlived its doctor"
  done <"$HOME/jobs"
}
