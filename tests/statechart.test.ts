// [bstack] statechart installs tla-ts from bercail's lockfile and Lean 4 with mise,
// and deploys the skill only when on. Each case has its own HOME.
import { dirname, join } from "node:path";
import { it } from "vite-plus/test";
import { ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

async function statechart(body: string) {
  const { dir, env, source } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  env.TEST_REAL_PATH = dirname(process.execPath);
  env.TEST_REAL_HOME = env.HOME;
  const { direct } = await source(String.raw`{
source "$ROOT/tests/test_helper.bash"
source "$ROOT/tests/statechart.bash"
run() { output="$(set +eET; "$@" 2>&1)" && status=0 || status=$?; }
statechart_setup
}`);
  await direct(`statechart_case() {${body}\n}\nstatechart_case`);
}

it("with statechart off, nothing is installed and statechart.env goes", async () => {
  await statechart(String.raw`
  libs
  printf 'TLA_TS=/old/cli.js\n' >"$ENV_FILE"
  PATH="$BIN:$SYS" ensure_statechart_tools
  [[ ! -e "$BATS_TEST_TMPDIR/npm.log" ]] || fail "npm ran: $(cat "$BATS_TEST_TMPDIR/npm.log")"
  [[ ! -e "$ENV_FILE" ]] || fail "statechart.env is still there"`);
});

it("turning statechart off removes the tla-ts bercail installed", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  PATH="$BIN:$SYS" ensure_statechart_tools
  printf '[bstack]\nstatechart = false\n' >"$CONFIG"
  PATH="$BIN:$SYS" ensure_statechart_tools
  [[ ! -e "$STATECHART_DIR" && ! -e "$ENV_FILE" ]] || fail "left: $(ls -A "$STATECHART_DIR" 2>/dev/null) $(cat "$ENV_FILE" 2>/dev/null)"`);
});

it("with statechart on, npm ci installs tla-ts from bercail's lockfile with no scripts, and statechart.env names its CLI", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  PATH="$BIN:$SYS" ensure_statechart_tools
  grep -qxF "ci --prefix $STATECHART_DIR.new --ignore-scripts --omit=dev --no-audit --no-fund --no-update-notifier" "$BATS_TEST_TMPDIR/npm.log" \
    || fail "npm: $(cat "$BATS_TEST_TMPDIR/npm.log")"
  cmp -s "$ROOT/lib/statechart/package-lock.json" "$STATECHART_DIR/package-lock.json" || fail "npm ci ran on another lockfile"
  [[ "$(cat "$ENV_FILE")" == "TLA_TS=$CLI" ]] || fail "statechart.env: $(cat "$ENV_FILE")"`);
});

it("with tla-ts already installed from this lockfile, reconfigure runs no npm", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  PATH="$BIN:$SYS" ensure_statechart_tools
  rm "$BATS_TEST_TMPDIR/npm.log"
  PATH="$BIN:$SYS" ensure_statechart_tools
  [[ ! -e "$BATS_TEST_TMPDIR/npm.log" ]] || fail "npm ran again: $(cat "$BATS_TEST_TMPDIR/npm.log")"
  [[ "$(cat "$ENV_FILE")" == "TLA_TS=$CLI" ]] || fail "statechart.env: $(cat "$ENV_FILE")"`);
});

it("a tla-ts installed from an older lockfile is installed again", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  mkdir -p "${"${CLI%/*}"}"
  : >"$CLI"
  printf '{"lockfileVersion": 3}\n' >"$STATECHART_DIR/package-lock.json"
  PATH="$BIN:$SYS" ensure_statechart_tools
  grep -q '^ci ' "$BATS_TEST_TMPDIR/npm.log" || fail "no npm ci"
  cmp -s "$ROOT/lib/statechart/package-lock.json" "$STATECHART_DIR/package-lock.json" || fail "the old lockfile stayed"`);
});

it("a statechart.env from TLC and java is rewritten to name tla-ts", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  printf 'TLA2TOOLS=/old/tla2tools.jar\nJAVA=/usr/bin/java\n' >"$ENV_FILE"
  PATH="$BIN:$SYS" ensure_statechart_tools
  [[ "$(cat "$ENV_FILE")" == "TLA_TS=$CLI" ]] || fail "statechart.env: $(cat "$ENV_FILE")"`);
});

it("a dry run installs nothing and writes no statechart.env", async () => {
  await statechart(String.raw`
  need node
  libs
  statechart_on
  mise_stub
  DRY_RUN=1
  PATH="$BIN:$SYS" ensure_statechart_tools
  [[ ! -e "$BATS_TEST_TMPDIR/npm.log" ]] || fail "npm ran: $(cat "$BATS_TEST_TMPDIR/npm.log")"
  ! grep -q '^install ' "$BATS_TEST_TMPDIR/mise.log" || fail "mise installed: $(cat "$BATS_TEST_TMPDIR/mise.log")"
  [[ ! -e "$ENV_FILE" && ! -e "$STATECHART_DIR" ]] || fail "it wrote under $HOME/.local/share/bercail"`);
});

it("a failed npm ci keeps npm's error visible and does not write statechart.env", async () => {
  await statechart(String.raw`
  statechart_on
  run env PATH="$BIN:$SYS" NPM_FAIL=1 \
    bash -c 'for l in common detect deps config; do source "$1/lib/$l.sh"; done; INSTALL_SRC="$1" ensure_statechart_tools' _ "$ROOT"
  [[ "$status" -eq 1 ]] || fail "exit $status: $output"
  [[ "$output" == *"npm error code E404"* && "$output" == *"bercail reconfigure"* ]] || fail "no install error and fix: $output"
  [[ ! -e "$ENV_FILE" ]] || fail "statechart.env was written"`);
});

it("an npm ci that fails part way leaves nothing that looks installed, so the next reconfigure tries again", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  local rc=0
  NPM_FAIL_AFTER=1 PATH="$BIN:$SYS" ensure_statechart_tools 2>/dev/null || rc=$?
  [[ "$rc" -eq 1 ]] || fail "the failed install returned $rc"
  [[ ! -e "$ENV_FILE" && ! -e "$STATECHART_DIR" && ! -e "$STATECHART_DIR.new" ]] || fail "a partial install stayed"
  PATH="$BIN:$SYS" ensure_statechart_tools
  [[ "$(grep -c '^ci ' "$BATS_TEST_TMPDIR/npm.log")" -eq 2 ]] || fail "npm ran $(grep -c '^ci ' "$BATS_TEST_TMPDIR/npm.log") times"
  [[ "$(cat "$ENV_FILE")" == "TLA_TS=$CLI" ]] || fail "statechart.env: $(cat "$ENV_FILE")"`);
});

it("with statechart on and no npm, the warning says to install Node.js and statechart.env is not written", async () => {
  await statechart(String.raw`
  statechart_on
  rm "$BIN/npm"
  run env PATH="$BIN:$SYS" bash -c 'for l in common detect deps config; do source "$1/lib/$l.sh"; done; INSTALL_SRC="$1" ensure_statechart_tools' _ "$ROOT"
  [[ "$status" -eq 1 ]] || fail "exit $status: $output"
  [[ "$output" == *"install Node.js"*"bercail reconfigure"* ]] || fail "no fix in: $output"
  [[ ! -e "$ENV_FILE" ]] || fail "statechart.env was written"`);
});

it("with statechart on and mise, Lean is installed from the release upstream pins by sha256, and statechart.env names its root", async () => {
  await statechart(String.raw`
  need node
  libs
  statechart_on
  mise_stub
  PATH="$BIN:$SYS" ensure_statechart_tools
  grep -qE '^install http:lean\[url=https://github\.com/leanprover/lean4/releases/download/v4\.34\.1/lean-4\.34\.1-[a-z0-9_]+\.zip,checksum=sha256:[0-9a-f]{64}\]@4\.34\.1$' \
    "$BATS_TEST_TMPDIR/mise.log" || fail "mise: $(cat "$BATS_TEST_TMPDIR/mise.log")"
  [[ "$(cat "$ENV_FILE")" == "TLA_TS=$CLI"$'\n'"LEAN_SYSROOT=$LEAN" ]] || fail "statechart.env: $(cat "$ENV_FILE")"`);
});

it("a Lean mise already has is not installed again", async () => {
  await statechart(String.raw`
  need node
  libs
  statechart_on
  mise_stub
  PATH="$BIN:$SYS" ensure_statechart_tools
  rm "$BATS_TEST_TMPDIR/mise.log"
  PATH="$BIN:$SYS" ensure_statechart_tools
  ! grep -q '^install ' "$BATS_TEST_TMPDIR/mise.log" || fail "mise installed again: $(cat "$BATS_TEST_TMPDIR/mise.log")"
  [[ "$(cat "$ENV_FILE")" == *"LEAN_SYSROOT=$LEAN" ]] || fail "statechart.env: $(cat "$ENV_FILE")"`);
});

it("with no mise, statechart.env names tla-ts alone, and the warning says the TLA+ check works without Lean", async () => {
  await statechart(String.raw`
  statechart_on
  run env PATH="$BIN:$SYS" bash -c 'for l in common detect deps config; do source "$1/lib/$l.sh"; done; INSTALL_SRC="$1" ensure_statechart_tools' _ "$ROOT"
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$output" == *"no Lean 4"*"TLA+ check works without it"*"install mise"*"bercail reconfigure"* ]] || fail "no fix in: $output"
  [[ "$(cat "$ENV_FILE")" == "TLA_TS=$CLI" ]] || fail "statechart.env: $(cat "$ENV_FILE")"`);
});

it("a failed mise install keeps mise's error visible and writes tla-ts alone to statechart.env", async () => {
  await statechart(String.raw`
  need node
  statechart_on
  mise_stub
  run env PATH="$BIN:$SYS" MISE_FAIL=1 \
    bash -c 'for l in common detect deps config; do source "$1/lib/$l.sh"; done; INSTALL_SRC="$1" ensure_statechart_tools' _ "$ROOT"
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$output" == *"mise ERROR HTTP 404"* && "$output" == *"TLA+ check works without it"*"bercail reconfigure"* ]] || fail "no error and fix: $output"
  [[ "$(cat "$ENV_FILE")" == "TLA_TS=$CLI" ]] || fail "statechart.env: $(cat "$ENV_FILE")"`);
});

it("bercail's statechart lockfile pins the tla-ts lib/deps.json knows, each package by its sha512", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  PATH="$BIN:$SYS" ensure_statechart_tools
  local known
  known="$(jq -r '.[] | select(.name == "tla-ts") | .known' "$ROOT/lib/deps.json")"
  [[ "$known" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "lib/deps.json knows no tla-ts: $known"
  [[ "$(jq -r '.dependencies["tla-ts"]' "$STATECHART_DIR/package.json")" == "$known" ]] || fail "package.json pins another tla-ts"
  [[ "$(jq -r '.packages["node_modules/tla-ts"].version' "$STATECHART_DIR/package-lock.json")" == "$known" ]] || fail "the lockfile has another tla-ts"
  jq -e '[.packages | to_entries[] | select(.key != "") | .value.integrity | test("^sha512-")] | length > 0 and all' \
    "$STATECHART_DIR/package-lock.json" >/dev/null || fail "a locked package has no sha512"`);
});

it("deploy_skills deploys statechart for Pi only while statechart is on", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  deploy_skills >/dev/null
  [[ -x "$AGENTS_SKILLS_DIR/statechart/scripts/statechart-bstack" ]] || fail "the wrapper is missing or not executable"
  [[ -x "$AGENTS_SKILLS_DIR/statechart/scripts/tla-ts-java" ]] || fail "the java shim is missing or not executable"
  [[ -L "$HOME/.pi/agent/skills/statechart" ]] || fail "no Pi link"
  printf '[bstack]\nstatechart = false\n' >"$CONFIG"
  deploy_skills >/dev/null
  [[ ! -e "$AGENTS_SKILLS_DIR/statechart" && ! -L "$HOME/.pi/agent/skills/statechart" ]] || fail "the skill stayed after statechart went off"`);
});

it("with statechart off, a statechart skill that is not bercail's stays", async () => {
  await statechart(String.raw`
  libs
  mkdir -p "$AGENTS_SKILLS_DIR/statechart/scripts"
  printf -- '---\nname: statechart\n---\n' >"$AGENTS_SKILLS_DIR/statechart/SKILL.md"
  deploy_skills >/dev/null
  [[ -f "$AGENTS_SKILLS_DIR/statechart/SKILL.md" ]] || fail "pstack's own copy was removed"`);
});

it("with statechart on, a statechart skill that is not bercail's is kept, with a warning", async () => {
  await statechart(String.raw`
  libs
  statechart_on
  mkdir -p "$AGENTS_SKILLS_DIR/statechart/scripts/test"
  printf -- '---\nname: statechart\n---\n' >"$AGENTS_SKILLS_DIR/statechart/SKILL.md"
  local err
  err="$(deploy_skills 2>&1 >/dev/null)"
  [[ "$err" == *"keeping $AGENTS_SKILLS_DIR/statechart"* ]] || fail "no warning: $err"
  [[ ! -e "$AGENTS_SKILLS_DIR/statechart/scripts/statechart-bstack" ]] || fail "bercail's copy went over it"
  printf '[bstack]\nstatechart = false\n' >"$CONFIG"
  deploy_skills >/dev/null
  [[ -d "$AGENTS_SKILLS_DIR/statechart/scripts/test" ]] || fail "turning it off removed it"`);
});

it("the bstack lead loads the statechart skill only while statechart is on", async () => {
  await statechart(String.raw`
  libs
  # shellcheck disable=SC1091
  source "$ROOT/lib/bstack.sh"
  _bstack_pi_argv model
  [[ " ${"${BSTACK_PI_ARGV[*]}"} " != *"/skills/statechart "* ]] || fail "off, yet: ${"${BSTACK_PI_ARGV[*]}"}"
  statechart_on
  _bstack_pi_argv model
  [[ " ${"${BSTACK_PI_ARGV[*]}"} " == *" --skill $AGENTS_SKILLS_DIR/statechart "* ]] || fail "on, yet: ${"${BSTACK_PI_ARGV[*]}"}"`);
});
