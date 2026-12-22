import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

function installed() {
  const shell = isolate();
  const { home, run } = shell;
  const share = join(home, ".local/share/bercail");
  const source = join(share, "source-path");
  const libs = `source "$ROOT/lib/common.sh"
    for lib in detect config skills doctor; do source "$ROOT/lib/$lib.sh"; done
    export INSTALL_SRC="$ROOT"
    YES=1 DRY_RUN=0`;
  const setup = run(
    [
      "bash",
      "-ec",
      `mkdir -p "$XDG_CONFIG_HOME"
      ${libs}
      mkdir -p "$BERCAIL_CONFIG_DIR" "$WORKTRUNK_CONFIG_DIR" "$BERCAIL_SHARE_DIR" "$HOME/.pi/agent/skills"
      printf '%s\\n' '[layout]' 'review = "tuicr"' >"$BERCAIL_USER_CONFIG"
      cp "$ROOT/config/worktrunk/herdr-layout.sh" "$WORKTRUNK_CONFIG_DIR/herdr-layout.sh"
      for id in handoff bstack autopilot how why unslop desk-restore unit-testing describe; do
        mkdir -p "$AGENTS_SKILLS_DIR/$id"
        cp "$ROOT/skills/$id/SKILL.md" "$AGENTS_SKILLS_DIR/$id/SKILL.md"
      done
      for id in "\${BERCAIL_SKILL_IDS[@]}"; do
        ln -s "$AGENTS_SKILLS_DIR/$id" "$HOME/.pi/agent/skills/$id"
      done
      record_install_source`,
    ],
    { cwd: ROOT },
  );
  expect(setup.status, setup.output).toBe(0);

  function doctor(check: "helper" | "skill", before = "", expected = 0) {
    const { status, output } = run(["bash", "-ec", `${libs}\n${before}\ndoctor_${check} 2>"$TMPDIR/err"`], {
      cwd: ROOT,
    });
    expect(status, output).toBe(expected);
    return output;
  }
  return { ...shell, source, share, doctor };
}

it("record_install_source writes the clone's path to source-path", () => {
  const { source } = installed();
  expect(statSync(source).isFile()).toBe(true);
  expect(readFileSync(source, "utf8").replace(/\n+$/, "")).toBe(ROOT);
});

it("doctor reports ok when helper and skill match the clone", () => {
  const { doctor } = installed();
  expect(doctor("helper")).toContain("ok  herdr-layout.sh");
  expect(doctor("skill")).toContain("ok  skill handoff");
});

it("doctor reports stale skill vs clone", () => {
  const { doctor } = installed();
  const output = doctor("skill", 'echo stale-skill >"$AGENTS_SKILLS_DIR/handoff/SKILL.md"', 1);
  expect(output).toContain("stale  skill handoff");
  expect(output).toContain(`run ./install.sh from ${ROOT}`);
});

it("doctor reports stale helper vs clone", () => {
  const { doctor } = installed();
  const output = doctor("helper", 'echo stale-helper >"$WORKTRUNK_CONFIG_DIR/herdr-layout.sh"', 1);
  expect(output).toContain("stale  herdr-layout.sh");
  expect(output).toContain(`run ./install.sh from ${ROOT}`);
});

it("doctor checks installed files without requiring a recorded source", () => {
  const { doctor, source } = installed();
  rmSync(source, { force: true });
  expect(doctor("helper")).toContain("ok  herdr-layout.sh (not compared: installed from a release)");
  expect(doctor("skill")).toContain("ok  skill handoff (not compared: installed from a release)");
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
  const update = run([...isolated, `INSTALL_SRC=${ROOT}`, "BERCAIL_NO_PROMPT=1", join(ROOT, "bin/bercail"), "update"], {
    cwd: ROOT,
  });
  expect(update.status, update.output).toBe(0);
  rmSync(source);
  expect(statSync(join(share, "libexec/bercail.mjs")).isFile()).toBe(true);
  expect(readFileSync(join(home, "mise.argv"), "utf8")).toMatch(
    /^use -g http:bgrep\[.*,checksum=sha256:.*\]@0\.1\.7\n*$/s,
  );
  const { status, output } = run([...isolated, join(home, ".local/bin/bercail"), "doctor"]);
  expect(status, output).toBe(0);
  expect(output).toContain(`no leftover scratch in ${env.BERCAIL_SCRATCH_ROOT}`);
  expect(output).toContain("not compared: installed from a release");
  expect(output).toContain(
    "ok  bstack (lead=claude-bridge/claude-opus-5-5:high, shep=claude-bridge/claude-opus-5-5:high)",
  );
  expect(output).toContain(`\n${deskPi}\n`);
});

it("doctor still fails missing files without a recorded source", () => {
  const { doctor } = installed();
  const remove =
    'rm -f "$BERCAIL_SOURCE_PATH_FILE" "$WORKTRUNK_CONFIG_DIR/herdr-layout.sh" "$AGENTS_SKILLS_DIR/handoff/SKILL.md"';
  expect(doctor("helper", remove, 1)).toContain("missing  herdr-layout.sh");
  expect(doctor("skill", "", 1)).toContain("missing  skill handoff");
});
