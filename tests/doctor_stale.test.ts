import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

function installed() {
  const shell = isolate();
  const { home, run } = shell;
  const share = join(home, ".local/share/bercail");
  const source = join(share, "source-path");
  const libs = `source "$ROOT/lib/common.sh"
    for lib in detect config skills; do source "$ROOT/lib/$lib.sh"; done
    export INSTALL_SRC="$ROOT"
    YES=1 DRY_RUN=0`;
  const setup = run(
    [
      "bash",
      "-ec",
      `mkdir -p "$XDG_CONFIG_HOME"
      ${libs}
      mkdir -p "$BERCAIL_CONFIG_DIR" "$WORKTRUNK_CONFIG_DIR" "$BERCAIL_SHARE_DIR" "$HOME/.pi/agent"
      printf '%s\\n' '[layout]' 'review = "tuicr"' >"$BERCAIL_USER_CONFIG"
      cp "$ROOT/config/worktrunk/herdr-layout.sh" "$WORKTRUNK_CONFIG_DIR/herdr-layout.sh"
      for id in "\${BERCAIL_SKILL_IDS[@]}"; do
        mkdir -p "$AGENTS_SKILLS_DIR/$id"
        cp "$ROOT/skills/$id/SKILL.md" "$AGENTS_SKILLS_DIR/$id/SKILL.md"
      done
      record_install_source`,
    ],
    { cwd: ROOT },
  );
  expect(setup.status, setup.output).toBe(0);

  return { ...shell, source, share };
}

it("record_install_source writes the clone's path to source-path", () => {
  const { source } = installed();
  expect(statSync(source).isFile()).toBe(true);
  expect(readFileSync(source, "utf8").replace(/\n+$/, "")).toBe(ROOT);
});

it("doctor exits zero on a complete deployed install with no recorded source", (ctx) => {
  const { dir, home, env, share, source, run, stub, needCompiled } = installed();
  needCompiled(ctx);
  const tools = join(dir, "bin");
  // This install has no desktop. Keep only Node and the systemd guard on its private PATH.
  for (const name of readdirSync(tools)) {
    if (name !== "node" && name !== "systemd-run") rmSync(join(tools, name));
  }
  for (const name of ["herdr-app", "hc", "wt", "bd", "fzf", "tuicr"])
    stub(name, '[ "$1" != --version ] || echo 99.0.0\nexit 0');
  stub(
    "pi",
    `case "$1" in
    --version) echo 99.0.0 ;;
    install) jq -n --arg pin "$2" '{packages: [$pin]}' >"$HOME/.pi/agent/settings.json" ;;
    --offline) printf '%s\\n' 'provider model context max-out thinking images' 'claude-bridge claude-opus-5-5 1M 128K yes yes' ;;
  esac`,
  );
  stub("claude", `echo '{"loggedIn":true,"authMethod":"claude.ai"}'`);
  stub("curl", "exit 1");
  stub("getconf", "echo glibc 2.35");
  // An update from before bgrep: only mise can put it on PATH.
  stub(
    "mise",
    `printf '%s\\n' "$*" >>"$HOME/mise.argv"
    case "$*" in "use -g http:bgrep["*) printf '#!/bin/sh\\nexit 0\\n' >"\${0%/*}/bgrep" && chmod +x "\${0%/*}/bgrep" ;; esac`,
  );
  const setup = run([
    "bash",
    "-ec",
    `source "$ROOT/tests/tool_path.sh"
    tool_path "$PWD/bin" bash sh env cat cp mv rm ln mkdir chmod cmp dirname basename realpath readlink \
      find grep sed awk tr sort uniq head tail wc mktemp date git jq touch uname sleep stat cut
    if command -v setsid >/dev/null && command -v timeout >/dev/null; then
      tool_path "$PWD/bin" setsid timeout
    fi
    # Keep doctor from finding a parent repo's Beads config when TMPDIR is inside a checkout.
    git init -q
    mkdir -p "$HOME/.config/hypr"
    : >"$HOME/.config/hypr/bindings.conf"`,
  ]);
  expect(setup.status, setup.output).toBe(0);
  const deskPi = existsSync(join(tools, "setsid"))
    ? `  ok  bash's first pi ${tools}/pi (desks record it)`
    : "  unchecked  an interactive bash's pi: starting one off the terminal needs setsid and timeout";
  const isolated = [
    "env",
    "-i",
    `HOME=${home}`,
    `PATH=${tools}`,
    "SHELL=/bin/bash",
    `TMPDIR=${env.TMPDIR}`,
    `BERCAIL_SCRATCH_ROOT=${env.BERCAIL_SCRATCH_ROOT}`,
    `BERCAIL_TMP_ROOT=${env.BERCAIL_TMP_ROOT}`,
    `BERCAIL_PROC_DIR=${env.BERCAIL_PROC_DIR}`,
  ];
  // A Pi from long before the update, on the guard it installs.
  const pi = join(env.BERCAIL_PROC_DIR!, "4242");
  mkdirSync(pi, { recursive: true });
  writeFileSync(join(pi, "../stat"), "btime 1000\n");
  writeFileSync(join(pi, "cmdline"), `pi\0-e\0${share}/pi/extensions/guard.ts\0`);
  writeFileSync(join(pi, "stat"), `4242 (pi) S 1 ${"0 ".repeat(17)}0\n`);
  // Keep tests/run.sh's bundle for the clone's many installer calls. The
  // installed doctor below must run the bundle that update itself built.
  const update = run(
    [
      ...isolated,
      `TESTS_BUNDLE=${env.TESTS_BUNDLE ?? ""}`,
      `TESTS_BUNDLE_OF=${env.TESTS_BUNDLE_OF ?? ""}`,
      `INSTALL_SRC=${ROOT}`,
      "BERCAIL_NO_PROMPT=1",
      join(ROOT, "bin/bercail"),
      "update",
    ],
    { cwd: ROOT },
  );
  expect(update.status, update.output).toBe(0);
  expect(update.output).toContain("\n  - pid 4242: quit it and start it again · changed: guard.ts\n");
  rmSync(source);
  expect(statSync(join(share, "libexec/bercail.mjs")).isFile()).toBe(true);
  expect(readFileSync(join(home, "mise.argv"), "utf8")).toMatch(
    /^use -g http:bgrep\[.*,checksum=sha256:.*\]@0\.1\.9\n*$/s,
  );
  const { status, output } = run([...isolated, join(home, ".local/bin/bercail"), "doctor"]);
  expect(status, output).toBe(0);
  expect(output).toContain(`no leftover scratch in ${env.BERCAIL_SCRATCH_ROOT}`);
  expect(output).toContain("not compared: installed from a release");
  expect(output).toContain("ok  bstack (lead=, shep=claude-bridge/claude-opus-5-5:high)");
  expect(output).toContain(`\n${deskPi}\n`);
});
