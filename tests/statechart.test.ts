// [bstack] statechart: installing and reconfiguring tla-ts in a throwaway HOME.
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
