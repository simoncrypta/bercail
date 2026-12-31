// [bstack] statechart installs tla-ts from bercail's lockfile and Lean 4 with mise,
// and deploys the skill only when on. Each case has its own HOME.
// The TLC cross-check uses stand-ins for npm, Java, sha256sum and statechart-bstack.
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { expect, it, type TestContext } from "vite-plus/test";
import { BATS_RUN } from "./bats_run.ts";
import { isolate, ROOT } from "./shell.ts";
import { shellChild } from "./shell_child.ts";

async function statechart(body: string, needs?: [TestContext, ...string[]]) {
  const { dir, env, need, source } = shellChild();
  if (needs) need(...needs);
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_DIRNAME = join(ROOT, "tests");
  env.TEST_REAL_PATH = dirname(process.execPath);
  env.TEST_REAL_HOME = env.HOME;
  const { direct } = await source(String.raw`{
source "$ROOT/tests/test_helper.bash"
source "$ROOT/tests/statechart.bash"
run() { ${BATS_RUN}; }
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
  need node
  cp -R "$ROOT/bstack" "$TMPDIR/src"
  echo '{"gptOnly":false,"models":"","lead":"model","build":"","judge":"","gpt":"","fable":""}' >"$TMPDIR/resolved.json"
  local lead="$BERCAIL_SHARE_DIR/pi/lead.json"
  run_compiled bstack publish-profile "$TMPDIR" "$ROOT" >/dev/null
  jq -e 'all(endswith("/skills/statechart") | not)' "$lead" >/dev/null
  statechart_on
  run_compiled bstack publish-profile "$TMPDIR" "$ROOT" >/dev/null
  jq -e --arg dir "$AGENTS_SKILLS_DIR/statechart" 'index(["--skill", $dir]) != null' "$lead" >/dev/null`);
});

// The statechart wrapper never installs, reads statechart.env as data and runs upstream's
// command on tla-ts through a java shim (or on TLC when TLA2TOOLS and JAVA are both set).
it("statechart-bstack without tla-ts exits 2 with the fix, and installs nothing", async () => {
  await statechart(String.raw`
  wrapper
  run env -u TLA2TOOLS -u JAVA -u TLA_TS PATH="$BIN:$PATH" "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 2 ]] || fail "exit $status"
  [[ "$output" == *"never installs"*"statechart = true"*"bercail reconfigure"* ]] || fail "$output"
  [[ ! -e "$BATS_TEST_TMPDIR/npm.log" && ! -e "$BATS_TEST_TMPDIR/upstream.env" ]] || fail "it ran npm or upstream"`);
});

it("statechart-bstack reads statechart.env as data and runs upstream on tla-ts through the java shim", async () => {
  await statechart(String.raw`
  wrapper
  tools
  printf 'TLA_TS=%s\n$(touch %s)\n' "$TLA_TS" "$BATS_TEST_TMPDIR/ran" >"$ENV_FILE"
  run env -u TLA2TOOLS -u JAVA -u TLA_TS "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$(cat "$BATS_TEST_TMPDIR/upstream.env")" == "TLA2TOOLS=$TLA_TS JAVA=$W/tla-ts-java TLA_TS=$TLA_TS" ]] \
    || fail "upstream saw $(cat "$BATS_TEST_TMPDIR/upstream.env")"
  [[ ! -e "$BATS_TEST_TMPDIR/ran" ]] || fail "a line of statechart.env ran"`);
});

it("statechart-bstack runs once, as a job in the queue for heavy work, and keeps its status", async () => {
  await statechart(String.raw`
  wrapper
  tools
  run env -u TLA2TOOLS -u JAVA TLA_TS="$TLA_TS" UPSTREAM_EXIT=1 "$W/statechart-bstack" "My Spec.tla" --config a.cfg
  [[ "$status" -eq 1 ]] || fail "exit $status: $output"
  [[ "$(cat "$BATS_TEST_TMPDIR/bercail.log")" == "heavy --name statechart My Spec.tla -- sh $W/statechart-bstack My Spec.tla --config a.cfg" ]] \
    || fail "$(cat "$BATS_TEST_TMPDIR/bercail.log")"
  # A bercail from before the queue, and one with no compiled program.
  local old
  for old in NO_HEAVY NO_COMPILED; do
    rm -f "$BATS_TEST_TMPDIR/bercail.log" "$BATS_TEST_TMPDIR/upstream.env"
    run env -u TLA2TOOLS -u JAVA TLA_TS="$TLA_TS" "$old=1" "$W/statechart-bstack" Spec.tla
    [[ "$status" -eq 0 && -e "$BATS_TEST_TMPDIR/upstream.env" && ! -e "$BATS_TEST_TMPDIR/bercail.log" ]] || fail "$old: exit $status: $output"
  done`);
});

it("an old statechart.env with only TLC and java exits 2 and says to reconfigure", async () => {
  await statechart(String.raw`
  wrapper
  tools
  printf 'TLA2TOOLS=%s\nJAVA=%s\n' "$BATS_TEST_TMPDIR/tla2tools.jar" "$BIN/java" >"$ENV_FILE"
  run env -u TLA2TOOLS -u JAVA -u TLA_TS "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 2 && "$output" == *"bercail reconfigure"* ]] || fail "exit $status: $output"
  [[ ! -e "$BATS_TEST_TMPDIR/upstream.env" ]] || fail "upstream ran"`);
});

it("a relative TLA_TS reaches upstream as an absolute path", async () => {
  await statechart(String.raw`
  wrapper
  tools
  cd "$BATS_TEST_TMPDIR"
  run env -u TLA2TOOLS -u JAVA TLA_TS=cli.js "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$(cat "$BATS_TEST_TMPDIR/upstream.env")" == "TLA2TOOLS=$TLA_TS JAVA=$W/tla-ts-java TLA_TS=$TLA_TS" ]] \
    || fail "upstream saw $(cat "$BATS_TEST_TMPDIR/upstream.env")"`);
});

it("TLA_TS in the environment wins over statechart.env", async () => {
  await statechart(String.raw`
  wrapper
  tools
  printf 'TLA_TS=/missing/cli.js\n' >"$ENV_FILE"
  run env -u TLA2TOOLS -u JAVA TLA_TS="$TLA_TS" "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"`);
});

it("TLA2TOOLS and JAVA set together run upstream on TLC, over TLA_TS, as absolute paths", async () => {
  await statechart(String.raw`
  wrapper
  tools
  cd "$BATS_TEST_TMPDIR"
  run env TLA_TS="$TLA_TS" TLA2TOOLS=tla2tools.jar JAVA=bin/java "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$(cat "$BATS_TEST_TMPDIR/upstream.env")" == "TLA2TOOLS=$BATS_TEST_TMPDIR/tla2tools.jar JAVA=$BIN/java TLA_TS=$TLA_TS" ]] \
    || fail "upstream saw $(cat "$BATS_TEST_TMPDIR/upstream.env")"`);
});

it("only one of TLA2TOOLS and JAVA set exits 2 rather than mix TLC and tla-ts", async () => {
  await statechart(String.raw`
  wrapper
  tools
  printf 'TLA_TS=%s\n' "$TLA_TS" >"$ENV_FILE"
  run env -u TLA2TOOLS JAVA="$BIN/java" "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 2 && "$output" == *"both"* ]] || fail "JAVA alone: exit $status: $output"
  run env -u JAVA TLA2TOOLS="$BATS_TEST_TMPDIR/tla2tools.jar" "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 2 && "$output" == *"both"* ]] || fail "TLA2TOOLS alone: exit $status: $output"
  [[ ! -e "$BATS_TEST_TMPDIR/upstream.env" ]] || fail "upstream ran"`);
});

it("the java shim runs tla-ts as TLC 1.7.4 with upstream's java arguments", async () => {
  await statechart(String.raw`
  wrapper
  tools
  printf '#!/bin/sh\nprintf "%%s\\n" "$@" >"$BATS_TEST_TMPDIR/node.args"\n' >"$BIN/node"
  chmod +x "$BIN/node"
  run env PATH="$BIN:$PATH" TLA_TS="$TLA_TS" "$W/tla-ts-java" -Djava.io.tmpdir=/t -cp "$TLA_TS" tlc2.TLC -tool Spec
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$(cat "$BATS_TEST_TMPDIR/node.args")" == "$TLA_TS"$'\n-Dtla-ts.tlc=1.7.4\n-Djava.io.tmpdir=/t\n-cp\n'"$TLA_TS"$'\ntlc2.TLC\n-tool\nSpec' ]] \
    || fail "node ran with: $(cat "$BATS_TEST_TMPDIR/node.args")"`);
});

// The statechart wrapper runs a .lean file on bercail's Lean and bounds each run.
it("on a .lean file, statechart-bstack runs upstream on the Lean statechart.env names, with no tla-ts", async () => {
  await statechart(String.raw`
  wrapper
  lean_root
  printf 'LEAN_SYSROOT=%s\n' "$LEAN" >"$ENV_FILE"
  run env -u TLA2TOOLS -u JAVA -u TLA_TS -u LEAN_SYSROOT "$W/statechart-bstack" --out "$BATS_TEST_TMPDIR/out" Proof.lean Proof.safe
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$(cat "$BATS_TEST_TMPDIR/upstream.lean")" == "LEAN_SYSROOT=$LEAN --out $BATS_TEST_TMPDIR/out Proof.lean Proof.safe" ]] \
    || fail "upstream saw $(cat "$BATS_TEST_TMPDIR/upstream.lean")"`);
});

it("statechart-bstack rejects a Lean parse error outside the target theorem before upstream can report Clean", async () => {
  await statechart(String.raw`
  wrapper
  lean_root
  cd "$BATS_TEST_TMPDIR"
  printf '%s\n' 'theorem safe : True := by trivial' 'def broken :=' >"-My Proof.lean"
  cat >>"$LEAN/bin/lean" <<'SH'
case "$1" in --) shift ;; -*) exit 1 ;; esac
[ "$#" -eq 1 ] && [ "$1" -ef "./-My Proof.lean" ] || exit 1
echo "$1:2:14: error: unexpected end of input"
exit 1
SH
  cat >"$W/statechart" <<'SH'
#!/bin/sh
mkdir "$2" && echo '{}' >"$2/facts.json"
echo Clean
SH
  run env LEAN_SYSROOT="$LEAN" "$W/statechart-bstack" --out out -- "-My Proof.lean" safe
  [[ "$status" -eq 2 ]] || fail "exit $status: $output"
  [[ "$output" == *"-My Proof.lean:2:14: error: unexpected end of input"* ]] || fail "$output"
  [[ "$output" != *Clean* && ! -e out ]] || fail "upstream ran: $output"`);
});

it("a relative LEAN_SYSROOT in the environment wins over statechart.env and reaches upstream as an absolute path", async () => {
  await statechart(String.raw`
  wrapper
  lean_root
  printf 'LEAN_SYSROOT=/missing\n' >"$ENV_FILE"
  cd "$BATS_TEST_TMPDIR"
  run env LEAN_SYSROOT=lean-4.34.1 "$W/statechart-bstack" Proof.lean Proof.safe
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$(cat "$BATS_TEST_TMPDIR/upstream.lean")" == "LEAN_SYSROOT=$LEAN Proof.lean Proof.safe" ]] \
    || fail "upstream saw $(cat "$BATS_TEST_TMPDIR/upstream.lean")"`);
});

it("upstream's replay and extractor hooks never stand in for Lean in a proof", async () => {
  await statechart(String.raw`
  wrapper
  lean_root
  run env LEAN_SYSROOT="$LEAN" STATECHART_LEAN_REPLAY=old/facts.json STATECHART_LEAN_EXTRACT_CMD=fake \
    sh -c 'cat >"$1/statechart" <<SH
#!/bin/sh
printf "%s|%s\\n" "\${STATECHART_LEAN_REPLAY:-}" "\${STATECHART_LEAN_EXTRACT_CMD:-}" >"$BATS_TEST_TMPDIR/hooks"
SH
"$1/statechart-bstack" Proof.lean Proof.safe' _ "$W"
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$(cat "$BATS_TEST_TMPDIR/hooks")" == "|" ]] || fail "upstream saw the hooks: $(cat "$BATS_TEST_TMPDIR/hooks")"`);
});

it("a Lean run posts no chart.pi.md, even beside an old chart.mmd", async () => {
  await statechart(String.raw`
  need node
  wrapper
  lean_root
  mkdir -p "$BATS_TEST_TMPDIR/out" && : >"$BATS_TEST_TMPDIR/out/chart.mmd"
  run env LEAN_SYSROOT="$LEAN" "$W/statechart-bstack" Proof.lean Proof.safe --out "$BATS_TEST_TMPDIR/out"
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ ! -e "$BATS_TEST_TMPDIR/out/chart.pi.md" ]] || fail "it wrote chart.pi.md for a proof"`);
});

it("without Lean, a .lean file exits 2 saying the TLA+ check works without it, and runs neither upstream nor mise", async () => {
  await statechart(String.raw`
  wrapper
  tools
  mise_stub
  # A Lean on PATH is not bercail's: upstream would take it, or install one with mise.
  printf '#!/bin/sh\n: >"$BATS_TEST_TMPDIR/lean.ran"\n' >"$BIN/lean"
  chmod +x "$BIN/lean"
  printf 'TLA_TS=%s\n' "$TLA_TS" >"$ENV_FILE"
  run env -u LEAN_SYSROOT PATH="$BIN:$PATH" "$W/statechart-bstack" Proof.lean Proof.safe
  [[ "$status" -eq 2 ]] || fail "exit $status: $output"
  [[ "$output" == *"Lean 4 is not set up"*"never installs"*"TLA+ check works without it"*"bercail reconfigure"* ]] || fail "$output"
  # After --, as upstream reads it, a file named like an option is still the proof.
  run env -u LEAN_SYSROOT PATH="$BIN:$PATH" "$W/statechart-bstack" -- -Proof.lean Proof.safe
  [[ "$status" -eq 2 && "$output" == *"Lean 4 is not set up"* ]] || fail "after --: exit $status: $output"
  [[ ! -e "$BATS_TEST_TMPDIR/upstream.env" && ! -e "$BATS_TEST_TMPDIR/mise.log" && ! -e "$BATS_TEST_TMPDIR/lean.ran" ]] \
    || fail "it ran upstream, mise or lean"`);
});

it("statechart-bstack without timeout from coreutils exits 2 with the fix", async () => {
  await statechart(String.raw`
  wrapper
  tools
  mkdir -p "$BATS_TEST_TMPDIR/no-timeout"
  for cmd in sh sed tail dirname readlink cat; do ln -s "$(command -v "$cmd")" "$BATS_TEST_TMPDIR/no-timeout/$cmd"; done
  run env PATH="$BATS_TEST_TMPDIR/no-timeout" TLA_TS="$TLA_TS" \
    "$BATS_TEST_TMPDIR/no-timeout/sh" "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 2 && "$output" == *"install coreutils"* ]] || fail "exit $status: $output"
  [[ ! -e "$BATS_TEST_TMPDIR/upstream.env" ]] || fail "upstream ran with no bound"`);
});

it("a statechart-bstack run past STATECHART_TIMEOUT stops and exits 2", async (ctx) => {
  await statechart(
    String.raw`
  wrapper
  tools
  SECONDS=0
  run env TLA_TS="$TLA_TS" STATECHART_TIMEOUT=1 UPSTREAM_SLEEP=30 \
    "$W/statechart-bstack" Spec.tla
  [[ "$status" -eq 2 && "$output" == *"stopped after 1s (STATECHART_TIMEOUT)"* ]] || fail "exit $status: $output"
  ((SECONDS < 15)) || fail "it ran ${"${SECONDS}"}s"`,
    [ctx, "timeout"],
  );
});

// The statechart wrapper writes the post for Pi's chat.
const fence = "```";

it("chart.pi.md has a chart of 20 states with no Legend or classes, the breaking state in words, and every arrow", async () => {
  await statechart(String.raw`
  need node
  wrapper
  tools
  chart_of 20
  run env TLA_TS="$TLA_TS" CHART="$BATS_TEST_TMPDIR/chart.mmd" UPSTREAM_EXIT=1 \
    "$W/statechart-bstack" Spec.tla --out "$BATS_TEST_TMPDIR/out"
  [[ "$status" -eq 1 ]] || fail "exit $status: $output"
  post="$(cat "$BATS_TEST_TMPDIR/out/chart.pi.md")"
  [[ "$post" == '${fence}mermaid'*'direction TB'*'${fence}'* ]] || fail "no chart, top to bottom: $post"
  [[ "$post" != *Legend* && "$post" != *"class s"* && "$post" != *classDef* ]] || fail "Pi draws neither: $post"
  [[ "$post" == *$'\nBreaks Rule: state "19".\n'* ]] || fail "the breaking state is not named: $post"
  [[ "$post" == *$'\nStates on the path to the Rule bug (report.md has the order): state "0"; state "1".\n'* ]] \
    || fail "the bug path's states, or that their order is in report.md: $post"
  [[ "$post" == *$'- start -> state "0"\n'* && "$post" == *'- state "18" -> state "19": step 19'* ]] || fail "arrows: $post"`);
});

it("chart.pi.md says a [*] inside a parent starts that parent, not the chart", async () => {
  await statechart(String.raw`
  need node
  wrapper
  tools
  # Upstream draws a parent's only way in as an arrow to the parent and a [*] inside it.
  printf '%s\n' 'stateDiagram-v2' '  s0: Signed out' '  state "Trying to sign in" as s1 {' '    s2: Checking' \
    '    [*] --> s2' '  }' '  [*] --> s0' '  s0 --> s1: Submit' >"$BATS_TEST_TMPDIR/chart.mmd"
  run env TLA_TS="$TLA_TS" CHART="$BATS_TEST_TMPDIR/chart.mmd" \
    "$W/statechart-bstack" Spec.tla --out "$BATS_TEST_TMPDIR/out"
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  post="$(cat "$BATS_TEST_TMPDIR/out/chart.pi.md")"
  [[ "$post" == *$'\n- start of Trying to sign in -> Trying to sign in › Checking\n'* ]] || fail "the parent's start: $post"
  [[ "$post" == *$'\n- start -> Signed out\n'* && "$post" == *$'\n- Signed out -> Trying to sign in: Submit'* ]] || fail "arrows: $post"`);
});

it("over 20 states, chart.pi.md has no chart and sends the reader to report.md's path", async () => {
  await statechart(String.raw`
  need node
  wrapper
  tools
  chart_of 21
  run env TLA_TS="$TLA_TS" CHART="$BATS_TEST_TMPDIR/chart.mmd" \
    "$W/statechart-bstack" Spec.tla --out="$BATS_TEST_TMPDIR/out"
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  post="$(cat "$BATS_TEST_TMPDIR/out/chart.pi.md")"
  [[ "$post" != *'${fence}'* && "$post" == *"21 states"*"report.md"* ]] || fail "$post"`);
});

it("the statechart skill's UPSTREAM.md records the commit lib/deps.json knows", async () => {
  await statechart(String.raw`
  local known record="$ROOT/skills/statechart/UPSTREAM.md"
  known="$(jq -r '.[] | select(.name == "pstack-statechart") | .known' "$ROOT/lib/deps.json")"
  [[ "$known" =~ ^[0-9a-f]{40}$ ]] || fail "lib/deps.json knows no pstack-statechart commit: $known"
  grep -q "^- Commit: $known " "$record" || fail "UPSTREAM.md names another commit than lib/deps.json ($known)"`);
});

it("the statechart skill's upstream files are the ones UPSTREAM.md records, byte for byte", async () => {
  await statechart(String.raw`
  local dir="$ROOT/skills/statechart" sums="$BATS_TEST_TMPDIR/sha256sums" out unrecorded
  grep -E '^[0-9a-f]{64}  ' "$dir/UPSTREAM.md" >"$sums" || fail "UPSTREAM.md records no sha256s"
  out="$(cd "$dir" && sha256sum --check --quiet "$sums" 2>&1)" \
    || fail "an upstream file is not the copy UPSTREAM.md records; copy upstream's in whole: $out"
  # A file with no sum, past bercail's own, would pass as upstream's unchecked.
  unrecorded="$(cd "$dir" && git ls-files -co --exclude-standard | grep -vxF -e SKILL.md -e UPSTREAM.md \
    -e scripts/statechart-bstack -e scripts/tla-ts-java -e scripts/pi-chart.mjs -e scripts/graph.ts \
    | grep -vxF -f <(cut -c67- "$sums") || true)"
  [[ -z "$unrecorded" ]] || fail "UPSTREAM.md records no sha256 for: $unrecorded"`);
});

it("the guard card's kept proof is from GuardCard.tla and GuardCard.lean as they are", async () => {
  await statechart(String.raw`
  cd "$ROOT/tests/statechart/guard-card"
  sha256sum --quiet -c proof/sha256sum || fail "stale: run tests/statechart/guard-card/check.sh with Lean 4"
  grep -qx 'Clean. Closed proof resting on standard axioms at most (Classical.choice, Quot.sound, propext).' proof/report.md \
    || fail "the kept proof is not clean: $(sed -n 3p proof/report.md)"`);
});

it("cross-check passes when tla-ts and TLC write the same verdicts, reports and graph", async () => {
  await statechart(String.raw`
  cross
  cross_check
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$output" == *"door/full"*"same (exit 0)"* && "$output" == *"door/replay"*"same (exit 0)"* ]] || fail "$output"`);
});

it("cross-check shows all jobs to both engines for HeavyQueue bugs and lanes, but one for the chart", async () => {
  await statechart(String.raw`
  cross
  SPEC="$REPO/tests/statechart/heavy-queue"
  cp -R "$ROOT/tests/statechart/heavy-queue" "$SPEC"
  cross_check
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  for engine in TLA_TS TLC; do
    for pair in 'bug-DeadBlocks.cfg view-all.mjs' 'lane-one.cfg view-all.mjs' 'chart.cfg view.mjs'; do
      grep -Fxq "$engine $pair" "$BATS_TEST_TMPDIR/views.log" || fail "missing $engine $pair: $(cat "$BATS_TEST_TMPDIR/views.log")"
    done
  done`);
});

it("cross-check runs the tla-ts the lockfile pins, installed fresh, not the one in TLA_TS", async () => {
  await statechart(String.raw`
  cross
  TLA_TS=/old/tla-ts/dist/cli.js cross_check
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  grep -q '^ci --prefix ' "$BATS_TEST_TMPDIR/npm.log" || fail "no npm ci: $(cat "$BATS_TEST_TMPDIR/npm.log" 2>/dev/null)"
  [[ "$output" == *"tla-ts 0.0.10 against TLC 1.7.4"* ]] || fail "no version line: $output"
  ! grep -q /old/ "$BATS_TEST_TMPDIR/engines.log" || fail "it ran the old tla-ts: $(cat "$BATS_TEST_TMPDIR/engines.log")"
  grep -q '^TLA_TS /.*/node_modules/tla-ts/dist/cli.js$' "$BATS_TEST_TMPDIR/engines.log" || fail "$(cat "$BATS_TEST_TMPDIR/engines.log")"`);
});

it("cross-check names the config and the file where TLC and tla-ts differ, and goes on to the next", async () => {
  await statechart(String.raw`
  cross
  REPORT_TLC="Rule breaks" cross_check
  [[ "$status" -eq 1 ]] || fail "exit $status: $output"
  [[ "$output" == *"door/full"*"differs: report.md"* ]] || fail "$output"
  [[ "$output" == *"door/replay"*"differs: report.md"* ]] || fail "it stopped after the first: $output"
  EXIT_TLC=1 cross_check
  [[ "$status" -eq 1 && "$output" == *"door/full"*"exit 0/1"* ]] || fail "exit codes: $status: $output"`);
});

it("cross-check fails on a replay graph that differs between the engines", async () => {
  await statechart(String.raw`
  cross
  GRAPH_TLC="other" cross_check
  [[ "$status" -eq 1 && "$output" == *"door/replay"*"graph"* ]] || fail "$status: $output"
  [[ "$output" == *"door/full"*same* ]] || fail "a config with no graph: $output"`);
});

it("cross-check takes only holds or breaks as verdicts, and needs a report from each engine", async () => {
  await statechart(String.raw`
  cross
  EXIT_TLC=2 EXIT_TLA_TS=2 cross_check
  [[ "$status" -eq 1 && "$output" == *"door/full"*"exit 2 on tla-ts"* ]] || fail "both 2: $status: $output"
  EXIT_TLC=126 EXIT_TLA_TS=126 cross_check
  [[ "$status" -eq 1 && "$output" == *"door/full"*"exit 126 on tla-ts"* ]] || fail "both 126: $status: $output"
  NO_REPORT_TLC=1 NO_REPORT_TLA_TS=1 cross_check
  [[ "$status" -eq 1 && "$output" == *"door/full"*"no report.md on tla-ts"* ]] || fail "no reports: $status: $output"`);
});

it("cross-check keeps each spec's outputs apart when two spec folders share a name", async () => {
  await statechart(String.raw`
  cross
  mkdir -p "$BATS_TEST_TMPDIR/right"
  cp -R "$SPEC" "$BATS_TEST_TMPDIR/right/"
  SKIP_IN=/right/ run env PATH="$BIN:$PATH" TLA2TOOLS="$BATS_TEST_TMPDIR/tla2tools.jar" JAVA="$BIN/java" \
    "$REPO/tests/statechart/cross-check.sh" "$SPEC" "$BATS_TEST_TMPDIR/right/door"
  [[ "$status" -eq 1 && "$output" == *"door/full"*"no report.md on tla-ts"* ]] || fail "$status: $output"`);
});

it("cross-check refuses a tla2tools.jar that is not 1.7.4's, by its sha256, and needs JAVA", async () => {
  await statechart(String.raw`
  cross
  : >"$BATS_TEST_TMPDIR/other.jar"
  run env PATH="$BIN:$PATH" TLA2TOOLS="$BATS_TEST_TMPDIR/other.jar" JAVA="$BIN/java" \
    "$REPO/tests/statechart/cross-check.sh" "$SPEC"
  [[ "$status" -eq 2 && "$output" == *"not tla2tools.jar 1.7.4"*"releases/download/v1.7.4/tla2tools.jar"* ]] || fail "$status: $output"
  run env -u JAVA PATH="$BIN:$PATH" TLA2TOOLS="$BATS_TEST_TMPDIR/tla2tools.jar" "$REPO/tests/statechart/cross-check.sh" "$SPEC"
  [[ "$status" -eq 2 && "$output" == *"JAVA"* ]] || fail "no java: $status: $output"
  [[ ! -e "$BATS_TEST_TMPDIR/engines.log" ]] || fail "it ran a check"`);
});

it("cross-check hands TLC absolute paths when TLA2TOOLS and JAVA are relative", async () => {
  await statechart(String.raw`
  cross
  cd "$BATS_TEST_TMPDIR"
  run env PATH="$BIN:$PATH" TLA2TOOLS=./tla2tools.jar JAVA=bin/java \
    "$REPO/tests/statechart/cross-check.sh" "$SPEC"
  [[ "$status" -eq 0 ]] || fail "exit $status: $output"
  [[ "$output" == *"against TLC 1.7.4 ($BIN/java)"* ]] || fail "$output"`);
});

it(
  "check.sh on tla-ts: the Shep inbox's verdicts hold, and it writes the chart and graph the repo keeps",
  { timeout: 300_000 },
  async (ctx) => {
    const { env, need, needNode, run, start, stub, unavailable } = isolate();
    // CI exports TLA_TS. Vitest never reads the person's statechart.env.
    if (env.TLA_TS) env.TLA_TS = resolve(ROOT, env.TLA_TS);
    if (!env.TLA_TS || run(["test", "-r", env.TLA_TS]).status !== 0)
      unavailable(
        ctx,
        "no tla-ts: export TLA_TS pointing to tla-ts's dist/cli.js (CI installs it from lib/statechart)",
      );
    need(ctx, "node");
    needNode();
    delete env.TLA2TOOLS;
    delete env.JAVA;
    stub("bercail", "exit 1"); // The test runner already holds a heavy slot.
    // Otherwise GNU timeout moves the engine out of start's cleanup group.
    stub(
      "timeout",
      'timer=$(PATH=${PATH#*:}; command -v timeout || command -v gtimeout) || exit 127\nexec "$timer" --foreground "$@"',
    );

    // start, not run: a loaded runner can take longer than run's two minutes.
    const check = start([
      "bash",
      "-ec",
      String.raw`
        mkdir -p tests/statechart skills
        cp -R "$ROOT/tests/statechart/shep-inbox" tests/statechart/
        cp -R "$ROOT/skills/statechart" skills/
        tests/statechart/shep-inbox/check.sh
        diff -r "$ROOT/tests/statechart/shep-inbox" tests/statechart/shep-inbox || {
          echo 'check.sh changed what the repo keeps: rerun it' >&2
          exit 1
        }`,
    ]);
    const [[status], output] = await Promise.all([once(check, "close"), text(check.stdout)]);
    expect(status, output).toBe(0);
  },
);
