#!/usr/bin/env bats
# The compiled doctor (src/commands/doctor.ts) against bash's on the same host:
# it prints what bash prints, line for line, with bash's exit status, a
# client's doctor too. Each case is its own HOME, and PATH holds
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

# The first desk check's line where this PATH has no setsid or timeout.
NO_SETSID=$'\n  unchecked  an interactive bash\'s pi: starting one off the terminal needs setsid and timeout'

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

# The Hyprland line $1 on Linux; no other system checks the binding.
on_linux() {
  if [[ "$(uname)" == Linux ]]; then printf '%s' "$1"; fi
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

# bstack's deployed Pi profile and Herdr templates: each file doctor_bstack wants.
deployed_profile() (
  source "$ROOT/lib/common.sh"
  source "$ROOT/lib/bstack.sh"
  for rel in "${BSTACK_PI_RENDERED[@]}" extensions/fallback.ts extensions/provider-error.ts extensions/guard.ts \
    guard-ask.ts extensions/siblings.ts extensions/actor.ts extensions/review.ts "$BSTACK_PI_EMPHASIS" models lead.json review.json; do
    mkdir -p "$(dirname "$BSTACK_PI_DIR/$rel")"
    : >"$BSTACK_PI_DIR/$rel"
  done
  # What a deploy writes with no model in Pi's catalog.
  printf 'claude=\nfable=\ngpt=\n' >"$BSTACK_PI_DIR/models"
  mkdir -p "$BSTACK_PI_TEMPLATES"
  for rel in bstack-builder.md bstack-judge.md bstack-autopilot.md; do
    printf '# synthetic\n# %s\n' "$BSTACK_MARKER" >"$BSTACK_PI_TEMPLATES/$rel"
  done
)

# The pi-emphasis line, its revision from lib/deps.json.
emphasis_ok() {
  printf '  ok  pi-emphasis %s (reply pills and icons)' \
    "$(jq -r '.[] | select(.name == "pi-emphasis") | .known[0:12]' "$ROOT/lib/deps.json")"
}

# Pi's default app.* keys, as lib/doctor.sh lists them.
pi_defaults() (
  source "$ROOT/lib/doctor.sh"
  printf '%s\n' "$PI_APP_KEYS"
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

@test "a healthy host and a config.toml with problems print as bash prints them" {
  local dead guard early late
  healthy_host
  same_as_bash
  assert_eq 0 "$rc" "nothing missing passes"
  assert_contains "$out" "unknown  [git] \"~/Work/b\" = svn" "a [git] value that is no backend is named"
  assert_contains "$out" $'\n  ok  herdr-layout.sh\n' "the helper matches the release"
  assert_contains "$out" $'\n  ok  skill link for pi ['"$HOME/.pi/agent/skills/why]" "a relative link is ours through realpath"
  assert_contains "$out" $'\n  warning  skill path exists but is not our symlink ['"$HOME/.pi/agent/skills/how]" \
    "a folder of Pi's own only warns"
  assert_contains "$out" $'\n  ok  skill link for pi ['"$HOME/.pi/agent/skills/describe]$(on_linux $'\n  ok  hypr SUPER+ALT+RETURN launches the Herdr app')"$'\n  ok  pi '"$(pi_min)"$'\n  ok  bridge '"$(bridge_pin)"$'\n  ok  Claude auth (claude auth status --json)\n'"$(emphasis_ok)"$'\n  dead  bstack anthropic (anthropic/c) at '"$late"$': no credits (add credits or a subscription)\n  dead  bstack openai (openai/b) at '"$early"$': 402 out of credits (add credits or a subscription)\n  guard  2 warning(s) and 1 refusal(s) in the last 7 days; most often (2): ran\n        (jq . '"$guard"$')\n  --  bstack gpt: not logged in (/login openai (inside pi))\n  ok  bstack (lead=)'"$NO_SETSID"$'\n\nRuntime identity (read-only):\n' \
    "Pi's links follow every canonical skill, then the Hyprland binding, Pi at bstack's minimum, its bridge, a Claude login, the deployed profile, the dead providers, the guard's week and Claude's empty pick as the lead"
  [[ "$out" != *synthetic* ]] || fail "nothing claude prints or its environment holds is shown"
  rm "$dead"
  # A record jq cannot filter: no counts, so the guard line is ok.
  printf '{"at":5,"kind":"warning"}\n' >"$guard"
  assert_contains "$out" 'Herdr key ctrl-shift-r: yours is bercail-desk.review (bercail: {"was":[1]})' \
    "a conflict with the saved keys prints in jq's rendering"
  assert_contains "$out" $'Herdr key new-key: not in layout:bercail (bercail: a\n  conflict  Herdr b\r)\n  shadowed  ' \
    "a line break in a value starts a conflict line; a carriage return stays"
  assert_contains "$out" "  shadowed  Pi app.models.reorderUp (alt+up): the bercail layout takes alt-up for bercail-desk.space-prev; bind it to another key in $HOME/.pi/agent/keybindings.json" \
    "a Pi key the shipped layout takes is named after the conflicts"
  assert_contains "$out" $'\n  hint  Herdr 9007199254740993.1 is downloaded (running 9007199254740992.9); restart' \
    "a newer download is hinted, by sort -V past a Number's digits"
  assert_contains "$out" $'restart the Herdr window to apply it\n  hint  Herdr\'s spaces mod changed after 0.1.18; bercail-spaces' \
    "a copy whose Herdr mod moved on follows the update hint, and the others are silent"

  # All three families pinned: the models file, through a link, as $(...) reads both sides.
  local config="$HOME/.config/bercail/config.toml" models_file="$BATS_TEST_TMPDIR/models"
  cp "$config" "$BATS_TEST_TMPDIR/config.toml"
  { printf '[bstack]\nclaude = "claude-bridge/sample\\n"\nfable = "synthetic/f:high"\ngpt = " synthetic/g"\n'
    cat "$BATS_TEST_TMPDIR/config.toml"; } >"$config"
  printf 'claude=claude-bridge/sample\nfable=synthetic/f:high\0\ngpt= synthetic/g\n\n' >"$models_file"
  ln -sf "$models_file" "$HOME/.local/share/bercail/pi/models"
  same_as_bash
  assert_eq 0 "$rc" "models that match the pins pass"
  assert_contains "$out" $'\n  ok  bstack (lead=claude-bridge/sample)\n' "the lead is Claude's listed pin"
  printf 'claude=claude-bridge/sample\nfable=synthetic/f:high\ngpt= synthetic/g\r\n' >"$models_file"
  same_as_bash
  assert_eq 1 "$rc" "models that differ from the pins fail"
  assert_contains "$out" $'the last 7 days\n  stale  bstack models (a login or model changed since the last deploy; bercail update)\n  --  bstack gpt: not logged in (/login openai (inside pi))'"$NO_SETSID"$'\n\nRuntime identity (read-only):\n' \
    "a CR is no line break to drop, the stale line follows the guard's week, and no lead follows a failure"
  [[ "$out" != *synthetic* ]] || fail "no unlisted pin or models text is shown"
  cp "$BATS_TEST_TMPDIR/config.toml" "$config"

  # With no pins, the exact same deployed file goes stale when a login disappears.
  printf 'claude=\nfable=\ngpt=openai/gpt-6.10-astra#high\n' >"$models_file"
  export FAKE_OPENAI_STATUS='{"status":"ready","token":"synthetic"}'
  same_as_bash
  assert_eq 0 "$rc" "the ready provider's automatic pick matches deploy"
  unset FAKE_OPENAI_STATUS
  same_as_bash
  assert_eq 1 "$rc" "losing the only GPT login makes the same file stale"
  assert_contains "$out" '  stale  bstack models (' "the models report explains the failure"

  # Each ready family's model must be in Pi's catalog, Claude's first; the lead resolves as Bash's.
  export FAKE_OPENAI_STATUS='{"status":"ready"}'
  local lead
  for lead in gpt grok 'custom/model#a#b'; do
    { printf '[bstack]\nlead = "%s"\n' "$lead"; cat "$BATS_TEST_TMPDIR/config.toml"; } >"$config"
    same_as_bash
    assert_eq 0 "$rc" "the lead $lead passes"
  done
  assert_contains "$out" '  ok  bstack (lead=custom/model:a#b)' "a Pi model id as the lead changes its first # only"
  { printf '[bstack]\nclaude = "claude-bridge/gone#high"\ngpt = "openai/gone:max"\nlead = "gpt"\n'
    cat "$BATS_TEST_TMPDIR/config.toml"; } >"$config"
  printf 'claude=claude-bridge/gone#high\nfable=\ngpt=openai/gone:max\n' >"$models_file"
  same_as_bash
  assert_eq 1 "$rc" "unlisted models fail even when the deployment is current"
  assert_contains "$out" $'\n  unknown  bstack claude model claude-bridge/gone#high is not in pi --list-models\n  unknown  bstack gpt model openai/gone:max is not in pi --list-models'"$NO_SETSID"$'\n\nRuntime identity (read-only):\n' \
    "each unknown model is named in family order, and no lead follows"
  unset FAKE_OPENAI_STATUS
  cp "$BATS_TEST_TMPDIR/config.toml" "$config"
  printf 'claude=\nfable=\ngpt=\n' >"$models_file"
  FAKE_STATUS_METHOD=api_key same_as_bash
  assert_eq 1 "$rc" "no ready login fails even with a current deployment"

  # A folder, a dangling link and a gone file are not deployed; a link to a file is.
  local share="$HOME/.local/share/bercail/pi"
  rm "$share/models" "$share/extensions/guard.ts" "$share/agents/bstack-headless.md" "$share/instructions.md"
  mkdir "$share/models"
  ln -s "$BATS_TEST_TMPDIR/gone" "$share/extensions/guard.ts"
  ln -s "$BATS_TEST_TMPDIR/layout.json" "$share/instructions.md"
  same_as_bash
  assert_eq 1 "$rc" "a profile file that is not deployed fails"
  assert_contains "$out" $'claude auth status --json)\n  missing  bstack '"$share/agents/bstack-headless.md (bercail update)"$'\n  missing  bstack '"$share/extensions/guard.ts (bercail update)"$'\n  missing  bstack '"$share/models (bercail update)"$'\n'"$(emphasis_ok)"$'\n  ok  guard: no warnings or refusals in the last 7 days\n  --  bstack gpt: not logged in (/login openai (inside pi))'"$NO_SETSID"$'\n\nRuntime identity (read-only):\n' \
    "each file that is not deployed is named in order, and pi-emphasis still reported"
  rm -r "$share"
  deployed_profile

  # A folder and a dangling link are missing; a file without the marker is yours, and passes.
  local templates="$XDG_CONFIG_HOME/herdr-core/templates"
  rm "$templates/bstack-builder.md" "$templates/bstack-judge.md"
  mkdir "$templates/bstack-builder.md"
  ln -s "$BATS_TEST_TMPDIR/gone" "$templates/bstack-judge.md"
  printf '# synthetic\n' >"$templates/bstack-autopilot.md"
  same_as_bash
  assert_eq 1 "$rc" "a template that is not deployed fails"
  assert_contains "$out" "$(emphasis_ok)"$'\n  missing  bstack '"$templates/bstack-builder.md (bercail update)"$'\n  missing  bstack '"$templates/bstack-judge.md (bercail update)"$'\n  yours  '"$templates/bstack-autopilot.md (not managed by bstack)"$'\n  ok  guard: no warnings or refusals in the last 7 days\n  --  bstack gpt: not logged in (/login openai (inside pi))'"$NO_SETSID"$'\n\nRuntime identity (read-only):\n' \
    "each template is named in order, a folder or a dangling link missing and one without the marker yours"
  [[ "$out" != *synthetic* ]] || fail "no template text is shown"
  rm -r "$templates/bstack-builder.md" "$templates/bstack-judge.md"
  : >"$templates/bstack-builder.md"
  ln -s "$BATS_TEST_TMPDIR/layout.json" "$templates/bstack-judge.md"
  same_as_bash
  assert_eq 0 "$rc" "a template bstack does not manage only reports"
  rm -r "$templates"
  deployed_profile

  # A working bridge and an API-key login are not a Claude subscription.
  export FAKE_STATUS_METHOD=api_key
  # A byte pathname and its UTF-8 replacement-character alias name different trees.
  export LC_ALL=C
  local src="$BATS_TEST_TMPDIR/src"$'\377'
  source_tree "$BATS_TEST_TMPDIR/src"$'\357\277\275' 'helper\n'
  printf '%s\n' "$src" >"$HOME/.local/share/bercail/source-path"
  if mkdir "$src" 2>/dev/null; then
    source_tree "$src" 'stale\n'
    mkdir -p "$src/bercail/mods/bercail-desk"
    printf 'stale\n' >"$src/bercail/mods/bercail-desk/mod.json"
    shipped_keys "$src/bercail/keys.json" '{"from-src":1}'
    mkdir -p "$src/skills/why"
    printf 'stale\n' >"$src/skills/why/SKILL.md"
    # A byte name and its U+FFFD alias are different targets; a dangling link fails.
    mkdir "$BATS_TEST_TMPDIR/u"$'\377' "$BATS_TEST_TMPDIR/u"$'\357\277\275'
    mv "$HOME/.agents/skills/unslop" "$BATS_TEST_TMPDIR/u"$'\377/unslop'
    ln -s "$BATS_TEST_TMPDIR/u"$'\377/unslop' "$HOME/.agents/skills/unslop"
    mkdir "$BATS_TEST_TMPDIR/u"$'\357\277\275/unslop'
    ln -sfn "$BATS_TEST_TMPDIR/u"$'\357\277\275/unslop' "$HOME/.pi/agent/skills/unslop"
    ln -sfn "$BATS_TEST_TMPDIR/gone" "$HOME/.pi/agent/skills/bstack"
    same_as_bash
    assert_eq 1 "$rc" "stale helper fails"
    assert_contains "$out" "  hint  Herdr 9007199254740993.1" "the update hint stays beside a failure"
    assert_contains "$out" "  hint  Herdr's spaces mod changed" "the mod copy hint stays beside a failure"
    assert_contains "$out" "  stale  herdr-layout.sh (run ./install.sh from $src)" "the name's bytes are printed unchanged"
    assert_contains "$out" $'\n  stale  skill why (run ./install.sh from '"$src)"$'\n  ok  skill unslop' \
      "a stale skill names the source's bytes, in order"
    assert_contains "$out" "  warning  skill path exists but is not our symlink [$HOME/.pi/agent/skills/unslop]" \
      "realpath's bytes are compared, not their text"
    assert_contains "$out" "  missing  skill link for pi [$HOME/.pi/agent/skills/bstack]" "a dangling link fails"
    assert_contains "$out" "conflict  Herdr key from-src: not in layout:bercail (bercail: 1)" "the source's keys.json comes first"
    [[ "$out" != *"new-key"* ]] || fail "the saved keys.json is not read when the source has one"
  else
    [[ "$(uname)" != Linux ]] || fail "Linux refused a directory named in bytes" || return
    same_as_bash
    assert_eq 1 "$rc" "with neither login ready, bstack fails"
  fi
  assert_contains "$out" $'  ok  bridge '"$(bridge_pin)"$'\n  --  Claude auth: no subscription login' \
    "a listed bridge does not certify a plan login"
}

@test "on Linux, bin/bercail doctor is the compiled doctor, in bin/bercail's own process, with its whole output and status" {
  [[ "$(uname)" == Linux ]] || skip "bin/bercail runs Bash's doctor off Linux"
  local cmd pid rc out want want_rc
  for cmd in herdr-app hc git bd fzf; do tool "$cmd"; done
  # pi names the process that asks its version: the doctor's.
  printf '#!/bin/sh\necho "$PPID $(basename "$(readlink /proc/$PPID/exe)")" >>"$HOME/asked"\n' >"$BIN/pi"
  chmod +x "$BIN/pi"
  PATH="$BIN:$UTIL" SHELL=/bin/bash "$ROOT/bin/bercail" doctor >"$BATS_TEST_TMPDIR/out" 2>/dev/null &
  pid=$!
  wait "$pid" && rc=0 || rc=$?
  out="$(<"$BATS_TEST_TMPDIR/out")"
  mv "$HOME/asked" "$BATS_TEST_TMPDIR/asked"
  want="$(BERCAIL_ROOT="$ROOT" PATH="$BIN:$UTIL" SHELL=/bin/bash node "$ROOT/src/main.ts" doctor 2>/dev/null)" && want_rc=0 || want_rc=$?
  assert_eq "$want" "$out" "bin/bercail doctor prints what the compiled doctor prints"
  assert_eq "$want_rc" "$rc" "bin/bercail doctor exits as the compiled doctor does"
  assert_eq "$pid node" "$(sort -u "$BATS_TEST_TMPDIR/asked")" "node asked, as bin/bercail's own process: no bash waits behind it"
}

@test "missing and old tools, no shell block, and a statechart with no tla-ts print as bash prints them" {
  local cmd
  for cmd in herdr git bd fzf; do tool "$cmd"; done
  tool wt "wt 0.79.9"
  tool tuicr "tuicr 0.28.0"
  printf '[bstack]\nstatechart = "true\\n"\n[layout]\nreview = "hunk"\nreview = "tuicr\\n"\n' >"$HOME/.config/bercail/config.toml"
  export HERDR_APP_CONFIG_DIR=
  update_notes "$HOME/.config/herdr-app" '\0357\0273\0277## [9]\n## [0.3]\n## [0.2]\r\n' \
    '{"last_run":"\n0.1.1\u00000\n\n0.1.9\n"} {"last_run":null} {"last_run":"0.0.1x"} {'
  local mods="$HOME/.config/herdr-app/mods"
  mkdir -p "$mods/bercail-spaces" "$mods/bercail-agents" "$mods/bercail-pane"
  printf '%s\n' '{"cloned_from":"x"}' '{"cloned_from":{"name":"\ufeffup\tx\\","version":"0.1.18","main_js":"a"}}' '{' \
    >"$mods/bercail-spaces/mod.json"
  printf '%s' '{"cloned_from":{"name":"agents","version":"","main_js":"a"}}' >"$mods/bercail-agents/mod.json"
  printf '%s' '{"cloned_from":{"name":"pane","version":"1","main_js":"a"}}' >"$mods/bercail-pane/mod.json"
  installed_mods "$HOME/.config/herdr-app" \
    '{"\ufeffup\\tx\\\\":{"main.js":"b"},"agents":{"main.js":"b"},"pane":{"main.js":"a\u0000\n"}} {"pane":1} {'
  # bindings.lua, unreadable, is the bindings file all the same.
  mkdir -p "$HOME/.config/hypr"
  : >"$HOME/.config/hypr/bindings.lua"
  chmod 0 "$HOME/.config/hypr/bindings.lua"
  printf 'herdr-app\n' >"$HOME/.config/hypr/bindings.conf"
  same_as_bash
  assert_eq 1 "$rc" "missing tools fail"
  assert_contains "$out" "$(on_linux $'\n  optional  hypr SUPER+ALT+RETURN Herdr app binding (not configured)')"$'\n  missing  pi (bercail bstack setup)'"$NO_SETSID"$'\n\nRuntime identity (read-only):\n' \
    "an unreadable bindings.lua hides bindings.conf, the suggestion keeps the failure, and no pi is missing for bstack too"
  assert_eq 1 "$(grep -c "  hint  Herdr's" <<<"$out")" \
    "agents has an empty field; pane's fingerprint matches once NULs and line breaks go"
  assert_contains "$out" $'  hint  Herdr\'s \357\273\277up\\tx\\\\ mod changed after 0.1.18; bercail-spaces' \
    "the first line jq completes names the mod as @tsv escapes it, its BOM kept"
  assert_contains "$out" "  hint  Herdr 0.3 is downloaded (running 0.0.1x)" \
    "with no herdr-app, the oldest line of each last_run before bad JSON, NULs dropped, is running"
  assert_contains "$out" "wrong  herdr is the Herdr terminal" "the herdr terminal is named"
  assert_contains "$out" "outdated  tuicr" "the last [layout] review wins, and an old tuicr is named"
  assert_contains "$out" "missing  statechart's tla-ts" "the statechart's tla-ts is named"
  assert_contains "$out" "missing  herdr-layout.sh" "no helper is named"
  assert_contains "$out" "missing  Herdr keys layout:bercail in $HOME/.config/herdr-app/keys.json" "no keys.json is named"
}

@test "a client install prints its header and dependencies as bash prints them" {
  tool herdr-app
  tool pi
  printf 'client\n' >"$HOME/.local/share/bercail/install-mode"
  mkdir -p "$BATS_TEST_TMPDIR/x"
  export HERDR_APP_CONFIG_DIR="$BATS_TEST_TMPDIR//x/../herdr/"
  mkdir -p "$BATS_TEST_TMPDIR/herdr"
  printf '%s [] %s { not json' '{"layout:bercail":{"ctrl-p":"act\nion","ctrl-x":"x","alt-enter":"y"},"terminal":{"ctrl-x":"terminal"}}' \
    '{"layout:bercail":{"ctrl-s":"z"}}' >"$BATS_TEST_TMPDIR/herdr/keys.json"
  export PI_CODING_AGENT_DIR="$BATS_TEST_TMPDIR/pi"
  mkdir -p "$PI_CODING_AGENT_DIR"
  printf '%s\n' '{"app.custom":["alt+return",1],"app.model.select":"ctrl+p","tui.select":"ctrl+p"}' \
    >"$PI_CODING_AGENT_DIR/keybindings.json"
  update_notes "$BATS_TEST_TMPDIR/herdr" '## [9.9]\n' '{"last_run":"0.1"}'
  cp -R "$ROOT/bercail/mods" "$BATS_TEST_TMPDIR/herdr/"
  installed_mods "$BATS_TEST_TMPDIR/herdr" '{"spaces":{"main.js":"new"}}'
  same_client_as_bash
  assert_eq 1 "$rc" "a client with no hc fails"
  [[ "$out" != *"  hint  "* ]] || fail "a client has no update or mod copy hint"
  assert_contains "$out" "missing  Herdr keys layout:bercail in $HERDR_APP_CONFIG_DIR/keys.json" "keys.json that is no JSON is named"
  assert_contains "$out" "shadowed  Pi app.custom (alt+enter): the bercail layout takes alt-enter for y; bind it to another key in $PI_CODING_AGENT_DIR/keybindings.json" \
    "a custom key in Pi's keybindings.json is named, from the JSON before the bad one"
  assert_contains "$out" "(ctrl+s): the bercail layout takes ctrl-s for z" "a JSON value jq cannot index ends only its own lines"
  assert_contains "$out" $'Pi app.model.select (ctrl+p): the bercail layout takes ctrl-p for act\n  shadowed  ion; bind' \
    "a line break in an action starts a shadowed line"
  [[ "$out" != *"(ctrl+x)"* ]] || fail "a key the terminal hands to the program reaches Pi"
  assert_contains "$out" "client install" "the client header"
  assert_contains "$out" "missing  hc" "hc is named"

  # Once the app and backend are healthy, changing only the remote version must fail.
  local version
  version="$(jq -r .version "$ROOT/manifest.json")"
  mkdir -p "$HERDR_APP_CONFIG_DIR/layouts"
  : >"$HERDR_APP_CONFIG_DIR/layouts/bercail.json"
  cp "$ROOT/bercail/keys.json" "$HERDR_APP_CONFIG_DIR/keys.json"
  printf '[herdr]\nbackend = "box"\n' >"$HOME/.config/bercail/config.toml"
  printf '%040d\n' 1 >"$HOME/.local/share/bercail/build-id"
  tool hc $'Welcome to box\nbercail v9 is not a version line\n'"bercail v$version"
  same_client_as_bash
  assert_eq 0 "$rc" "the configured backend matches"
  tool hc "$(printf 'bercail v0.1.0\nBuild: %040d' 2)"
  same_client_as_bash
  assert_eq 1 "$rc" "a different backend version alone fails"
  assert_contains "$out" '(run bercail update on box)' "the older side is named"
}

# A client's whole doctor, Bash's and the compiled one's: stdout and status.
same_client_as_bash() {
  local bash_out bash_rc
  bash_out="$(PATH="$BIN:$UTIL" bash_doctor 2>/dev/null)" && bash_rc=0 || bash_rc=$?
  out="$(PATH="$BIN:$UTIL" node "$ROOT/src/main.ts" doctor 2>/dev/null)" && rc=0 || rc=$?
  assert_eq "$bash_out" "$out" "the compiled doctor prints what bash prints" || return
  assert_eq "$bash_rc" "$rc" "the compiled doctor exits as bash does"
}

# [bstack] statechart on, with tla-ts installed and Lean's sysroot at $1.
statechart_with_lean() {
  local share="$HOME/.local/share/bercail"
  for cmd in herdr-app hc git bd fzf pi tuicr; do tool "$cmd"; done
  tool wt "wt v0.83.0"
  printf '[bstack]\nstatechart = true\n' >"$HOME/.config/bercail/config.toml"
  : >"$BATS_TEST_TMPDIR/cli.js"
  printf 'TLA_TS=%s\nLEAN_SYSROOT=%s\n' "$BATS_TEST_TMPDIR/cli.js" "$1" >"$share/statechart.env"
}

@test "a statechart with tla-ts but no Lean, and a stale helper, print as bash prints them" {
  statechart_with_lean "$BATS_TEST_TMPDIR/no-lean"
  local min old
  min="$(pi_min)" old="pi 0$min (beta)"
  tool pi "$old"
  claude_login 1
  export LC_ALL=C
  cd "$BATS_TEST_TMPDIR"
  local src=$'\357\273\277clone'
  source_tree clone '\0376\n'
  source_tree "$src" '\0377\n'
  printf '%s\n\n' "$src" >"$HOME/.local/share/bercail/source-path"
  installed_helper '\0376\n'
  # .. after a link is the link target's parent, as the kernel takes it.
  mkdir -p real/inner real/herdr/layouts
  : >real/herdr/layouts/bercail.json
  cp "$ROOT/bercail/keys.json" real/herdr/
  ln -s real/inner link
  export HERDR_APP_CONFIG_DIR=link/../herdr
  tool herdr-app "herdr-app 0.1.2"
  cp -R "$ROOT/bercail/mods" real/herdr/
  installed_mods real/herdr '{"pane":{"main.js":"new"}}'
  update_notes real/herdr '\0357\0273\0277## [99]\nx\0342\0200\0250## [98]\r## [97]\n ## [96]\n## [v95]\n## [0.2]\n' '{"last_run":"0.1"}'
  same_as_bash
  assert_contains "$out" "  hint  Herdr 0.2 is downloaded (running 0.1)" \
    "a heading starts a line a LF begins, not a BOM, CR or U+2028, read where the kernel resolves .."
  assert_contains "$out" "  hint  bercail-pane is bercail's copy of Herdr 0.1.18's pane mod and this Herdr is 0.1.2; update Herdr" \
    "an older Herdr is the one to update, its mods read where the kernel resolves .."
  assert_contains "$out" $'\n  old  pi '"$old (bstack needs >=$min)"$'\n  missing  bridge '"$(bridge_pin)"$' (bercail bstack setup)\n  --  Claude auth: no subscription login (claude auth login)\n  missing  bstack '"$HOME/.local/share/bercail/pi/instructions.md" \
    "the minimum with a leading zero is older, as sort -V orders the two, its undeclared bridge, Claude, whose status fails, and the profile still checked"
  assert_eq 26 "$(grep -Fc "  missing  bstack $HOME/.local/share/bercail/pi/" <<<"$out")" "every profile file is named with none deployed"
  assert_contains "$out" $'/pi/review.json (bercail update)\n  missing  bstack '"$XDG_CONFIG_HOME/herdr-core/templates/bstack-builder.md"$' (bercail update)\n  missing  bstack '"$XDG_CONFIG_HOME/herdr-core/templates/bstack-judge.md"$' (bercail update)\n  missing  bstack '"$XDG_CONFIG_HOME/herdr-core/templates/bstack-autopilot.md"$' (bercail update)\n  ok  guard: no warnings or refusals in the last 7 days\n  --  bstack claude: not logged in (claude auth login)\n  --  bstack gpt: not logged in (/login openai (inside pi))\n  missing  bstack login: none of Claude Code, openai is ready in Pi'"$NO_SETSID"$'\n\nRuntime identity (read-only):\n' \
    "review.json is the last profile file, with no pi-emphasis, then each template, and no login is ready"
  assert_contains "$out" "missing  statechart's Lean 4" "the missing Lean is named"
  assert_contains "$out" "stale  herdr-layout.sh (run ./install.sh from $src)" "the BOM belongs to the path; the helper bytes differ"
  assert_contains "$out" "ok  Herdr keys layout:bercail" "jq reads keys.json where the kernel resolves .. after a link"
}

@test "a statechart with tla-ts and Lean prints as bash prints it" {
  local lean="$BATS_TEST_TMPDIR/lean"
  mkdir -p "$lean/bin"
  printf '#!/bin/sh\n' >"$lean/bin/lean"
  printf '#!/bin/sh\n' >"$lean/bin/lake"
  chmod +x "$lean/bin/lean" "$lean/bin/lake"
  statechart_with_lean "$lean"
  mkdir -p "$HOME/.config/herdr-app"
  # The layout takes each of Pi's default keys, written Herdr's way.
  pi_defaults | jq '{"layout:bercail": ([.[] | strings, arrays[] | gsub("\\+"; "-") | {(.): "pi"}] | add
    + {"ctrl-shift-a": "other"}), "layout:other": {"ctrl-shift-a": "bercail-desk.agent"}}' \
    >"$HOME/.config/herdr-app/keys.json"
  update_notes "$HOME/.config/herdr-app" '## [0.1.11]\n' '{"last_run":"\ufeff0.1.9"}'
  bridge_settings
  same_as_bash
  assert_contains "$out" "  missing  bridge $(bridge_pin) (bercail bstack setup)" "a declared bridge pi does not list is missing"
  [[ "$out" != *"hint  Herdr"* ]] || fail "a last_run with a BOM sorts after the download"
  assert_contains "$out" "missing  Herdr keys layout:bercail" "the agent action in a different layout does not satisfy the binding"
  assert_eq "$(pi_defaults | jq '[.[] | strings, arrays[]] | length')" "$(grep -c '^  shadowed  Pi app\.' <<<"$out")" \
    "each of Pi's default keys is named, after a failed agent binding"
  assert_contains "$out" "ok  statechart (tla-ts $BATS_TEST_TMPDIR/cli.js; Lean $lean)" "tla-ts and Lean are named"
}

@test "a statechart.env whose last LEAN_SYSROOT is empty prints as bash prints it" {
  local lean="$BATS_TEST_TMPDIR/lean"
  mkdir -p "$lean/bin"
  printf '#!/bin/sh\n' >"$lean/bin/lean"
  printf '#!/bin/sh\n' >"$lean/bin/lake"
  chmod +x "$lean/bin/lean" "$lean/bin/lake"
  statechart_with_lean "$lean"
  printf 'LEAN_SYSROOT=\n' >>"$HOME/.local/share/bercail/statechart.env"
  mkdir -p "$HOME/.config/herdr-app"
  printf '{}\n{"layout:bercail":{"ctrl-shift-a":"bercail-desk.agent"},"terminal":{"alt-up":1}}' \
    >"$HOME/.config/herdr-app/keys.json"
  mkdir -p "$HOME/.local/share/bercail/herdr-app"
  printf '{"layout:bercail":{"ctrl-shift-a":"bercail-desk.agent","alt-up":"up"}} []' \
    >"$HOME/.local/share/bercail/herdr-app/keys.json"
  update_notes "$HOME/.config/herdr-app" '## [2.1]\n## [2.01]\n' '{"last_run":"2.001"}'
  same_as_bash
  assert_contains "$out" "  hint  Herdr 2.1 is downloaded (running 2.001)" "equal numbers order by their spelling, as sort -V does"
  assert_contains "$out" "ok  Herdr keys layout:bercail" "jq -e takes the last JSON value"
  assert_contains "$out" $'Herdr key alt-up: not in layout:bercail (bercail: up)\n  conflict  Herdr key alt-up: the terminal' \
    "each JSON value in keys.json has its conflicts, against the first in bercail's"
  assert_contains "$out" "ok  statechart" "bash's \$(...) drops the empty line's break, so Lean is found"
}

# Both whole doctors with HC_BIN=$1 (set, even empty), for the tree Bash runs
# for: their output, their lines about hc's resume, and their statuses.
both_doctors() {
  bash_out="$(HC_BIN="$1" PATH="$BIN:$UTIL" SHELL=/bin/bash bash_doctor 2>/dev/null)" && bash_rc=0 || bash_rc=$?
  out="$(BERCAIL_ROOT="$ROOT" HC_BIN="$1" PATH="$BIN:$UTIL" SHELL=/bin/bash node "$ROOT/src/main.ts" doctor 2>/dev/null)" && rc=0 || rc=$?
  bash_warn="$(grep -e predates <<<"$bash_out" || :)" warn="$(grep -e predates <<<"$out" || :)"
}

@test "an installed hc older than Herdr's own resume warns as bash warns, and changes neither doctor's status" {
  local cmd bash_out out bash_rc rc bash_warn warn old_bash_rc old_rc spaced="$BATS_TEST_TMPDIR/my hc/hc tool"
  for cmd in herdr-app git bd fzf pi; do tool "$cmd"; done
  tool hc "hc 0.1.22"
  mkdir -p "${spaced%/*}"
  printf '#!/bin/sh\necho "hc v0.1.21"\nexit 3\n' >"$spaced"
  chmod +x "$spaced"
  both_doctors ""
  assert_eq "  warning  installed hc 0.1.22 predates Herdr's own resume: desks come back after a reboot by themselves only on herdr-core 0.1.23 or newer (else bercail desk restore)" \
    "$warn" "an empty HC_BIN is unset: PATH's hc"
  assert_eq "$bash_warn" "$warn" "the compiled doctor warns as bash does"
  old_bash_rc="$bash_rc" old_rc="$rc"
  both_doctors "$spaced"
  assert_contains "$warn" "installed hc 0.1.21 predates" "HC_BIN is one path, spaces and all, read on a non-zero exit"
  assert_eq "$bash_warn" "$warn" "the compiled doctor reads HC_BIN as bash does"
  tool hc "hc 0.1.23"
  both_doctors ""
  assert_eq "" "$bash_warn$warn" "neither warns at 0.1.23"
  assert_eq "$old_bash_rc" "$bash_rc" "the warning leaves bash's status alone"
  assert_eq "$old_rc" "$rc" "the warning leaves the compiled doctor's status alone"
}

@test "the runtime identity prints as bash prints it, before hc's warning, and changes neither doctor's status" {
  [[ "$(uname)" == Linux ]] || skip "a live startup record needs /proc"
  local cmd stat runtime bash_out out bash_rc rc bash_warn warn rcs rev=0123456789abcdef0123456789abcdef01234567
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
      3) export ENTIRE_IS=0.13.4 ENTIRE_OUT="" && cp .git/hooks/commit-msg .git/hooks/pre-push && rm "$extension" "$trust" &&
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
      11) export ENTIRE_IS=0.13.9 ENTIRE_EXIT=3 ;;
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
