import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { cli, read, shep } from "./shep.ts";
import { isolate, ROOT } from "./shell.ts";

it("a start runs Pi with no question and no config", (ctx) => {
  const { command, config, log } = shep(ctx);
  expect(command("run")).toEqual({ status: 0, output: "" });
  expect(read(log).match(/^pi cwd=/gm)).toHaveLength(1);
  expect(existsSync(config)).toBe(false);
});

it("compiled Shep start prepares one argv for the terminal and uses its model and extensions for settings", (ctx) => {
  const { run, config, lead, guard, log, env } = shep(ctx);
  writeFileSync(
    config,
    '[shep]\nmodel = "claude-bridge/claude-opus-5-5#low"\nrollover = true\ndecision_timeout = 17\n',
  );
  const provider = "/x/a provider's *.ts";
  writeFileSync(lead, JSON.stringify(["pi", "-e", guard, "-e", provider]));
  env.BERCAIL_SELF = cli[0];
  const result = run(["node", join(ROOT, "src/main.ts"), "shep", "context", "--", "start", "40000"]);
  expect(result.status, result.output).toBe(0);
  const words = result.output.split("\0");
  expect(words.slice(words.indexOf("pi"), words.indexOf("pi") + 8)).toEqual([
    "pi",
    "--model",
    "claude-bridge/claude-opus-5-5:low",
    "--no-extensions",
    "-e",
    guard,
    "-e",
    provider,
  ]);
  expect(words).toContain("BERCAIL_SHEP_ROLLOVER=1");
  expect(words).toContain("BERCAIL_SHEP_DECISION_TIMEOUT=17");
  expect(read(log)).toBe(
    `pi-list --offline --list-models claude-opus-5-5 --no-extensions -e ${guard} -e ${provider}\n`,
  );
});

it("Shep reads extension lines without turning a NUL in the lead into a new argument", (ctx) => {
  const { lead, guard, launch } = shep(ctx);
  writeFileSync(lead, JSON.stringify(["pi", "-e", guard, "-e", "/x/a\0b.ts\n/x/c.ts"]));
  const { argv } = launch("run");
  const start = argv.indexOf(guard);
  expect(argv.slice(start, start + 5)).toEqual([guard, "-e", "/x/ab.ts", "-e", "/x/c.ts"]);
});

it("GPT-only keeps Shep on the deployed Astra even with an Opus pin", (ctx) => {
  const { lead, config, launch } = shep(ctx);
  writeFileSync(config, '[bstack]\ngpt_only = true\n[shep]\nmodel = "claude-bridge/claude-opus-5-5"\n');
  writeFileSync(
    join(dirname(lead), "models"),
    "gpt_only=true\ngpt=openai-codex/gpt-6.3-astra#high\njudge=openai-codex/gpt-6.2-sol#high\n",
  );
  expect(launch("run").args).toContain(" --model openai-codex/gpt-6.3-astra:high ");
});

it("a disabled GPT-only profile left on disk cannot launch Shep with an empty model", (ctx) => {
  const { lead, checked, log } = shep(ctx);
  writeFileSync(join(dirname(lead), "models"), "gpt_only=true\n");
  expect(checked("run")).toContain("GPT-only profile is not ready");
  expect(read(log)).toBe("");
});

for (const pin of ["opencode-go/kimi-free", "other/model-free:high", "host/model-FREE#medium"]) {
  it(`Shep refuses ${pin} before looking up context or starting Pi`, (ctx) => {
    const { config, checked, log } = shep(ctx);
    writeFileSync(config, `[shep]\nmodel = "${pin}"\n`);
    expect(checked("run")).toContain("[shep] model cannot be a -free model");
    expect(read(log)).toBe("");
  });
}

it("Shep defaults to Opus in its own folder and sessions, with Shep rules and inbox only", (ctx) => {
  const { state, share, home, launch } = shep(ctx);
  const { args, lines } = launch("run");
  expect(lines).toContain(`pi cwd=${state}/workspace inbox=${state}/inbox role=shep anthropic=unset discuss=`);
  for (const want of [
    "--model claude-bridge/claude-opus-5-5:high",
    "--no-extensions",
    "-e npm:pi-claude-bridge@0.12.0",
    "-e /x/fallback.ts",
    "-e /x/web-search.ts",
    `-e ${share}/pi/inbox.ts`,
    `-e ${share}/pi/follower.ts`,
    `-e ${share}/pi/compaction.ts`,
    `-e ${share}/pi/question-commands.ts`,
    `--append-system-prompt ${share}/SHEP.md`,
    `--append-system-prompt ${state}/context.md`,
    "--no-context-files",
    "--approve",
    `--session-dir ${state}/pi-sessions`,
    "--continue",
    `--skill ${home}/.agents/skills/handoff`,
    `--skill ${home}/.agents/skills/describe`,
  ])
    expect(args).toContain(` ${want} `);
  expect(args).not.toMatch(/instructions\.md|\/x\/bstack|desk-restore/);
  for (const name of ["inbox", "delivered"]) expect(statSync(join(state, name)).isDirectory()).toBe(true);
});

it("Shep takes the newest Opus Pi lists at each launch, unless [shep] model names another", (ctx) => {
  const { stub, config, log, launch } = shep(ctx);
  stub(
    "pi",
    `case " $* " in *" --list-models "*)
      printf 'provider model context max-out thinking images\\n'
      printf 'claude-bridge %s 1M 128K yes yes\\n' claude-opus-5-6 claude-opus-5-5 claude-opus-6-fast claude-sonnet-5-6
      exit 0;;
    esac
    printf 'pi-arg %s\\n' "$@" >>"${log}"`,
  );
  expect(launch("run").args).toContain(" --model claude-bridge/claude-opus-5-6:high ");
  for (const [setting, model] of [
    ["sonnet:medium", "claude-sonnet-5-6:medium"],
    ["claude-bridge/claude-opus-5-5:high", "claude-opus-5-5:high"],
  ]) {
    writeFileSync(config, `[shep]\nmodel = "${setting}"\n`);
    expect(launch("run").args).toContain(` --model claude-bridge/${model} `);
  }
});

it("Shep keeps a release listed before the catalog process died", (ctx) => {
  const { stub, launch } = shep(ctx);
  stub(
    "pi",
    `case "$1 $2" in
      '--offline -ne')
        printf 'provider model context max-out thinking images\\nclaude-bridge claude-opus-5-6 1M 128K yes yes\\n'
        kill -TERM "$$" ;;
      '--offline --list-models') echo "$3" >>"$LOG" ;;
      *) printf 'pi-arg %s\\n' "$@" >>"$LOG" ;;
    esac`,
  );
  const { args, lines } = launch("run");
  expect(lines).toContain("claude-opus-5-6");
  expect(args).toContain(" --model claude-bridge/claude-opus-5-6:high ");
});

it("a missing mkdir reports the command and exits 127 before Pi or Enter", (ctx) => {
  const { run, log } = shep(ctx);
  const result = run([
    "bash",
    "-ec",
    `. "$ROOT/tests/tool_path.sh"
    tool_path bin bash dirname jq grep sed readlink env basename cat
    PATH="$PWD/bin" exec "$ROOT/bin/bercail" shep run`,
  ]);
  expect(result.status, result.output).toBe(127);
  expect(result.output).toContain("mkdir: command not found");
  expect(result.output).not.toContain("Press Enter");
  expect(read(log)).toBe("");
});

it("a terminated workspace mkdir ends Shep with the signal status, without Pi or Enter", (ctx) => {
  const { stub, log, command } = shep(ctx);
  stub("mkdir", 'kill -TERM "$$"');
  const result = command("run");
  expect(result.status, result.output).toBe(143);
  expect(result.output).toMatch(/Terminated.*mkdir|mkdir.*SIGTERM/);
  expect(result.output).not.toContain("Press Enter");
  expect(read(log)).toBe("");
});

it("shep run keeps BEADS_ACTOR but drops inherited BD_* for bd run by Pi", (ctx) => {
  const { env, pi, stub, checked } = shep(ctx);
  Object.assign(env, {
    BEADS_ACTOR: "shep",
    BD_ALLOW_MIGRATE: "1",
    BD_ALLOW_REMOTE_MIGRATE: "1",
    BD_OTHER: "sentinel",
  });
  pi("git init -q && bd list");
  stub("bd", 'echo "$1"; env | grep -E "^(BEADS_ACTOR=|BD_)"');
  expect(checked("run")).toBe("list\nBEADS_ACTOR=shep");
});

it("Shep starts Pi with PI_CLIPBOARD_OSC52=1", (ctx) => {
  const { env, launch } = shep(ctx);
  env.PI_CLIPBOARD_OSC52 = "";
  expect(launch("run").lines).toContain("pi-osc52 1");
});

it("git in Shep's Pi opens no editor: a commit with no -m returns at once", (ctx) => {
  const { pi, env, checked, home } = shep(ctx);
  env.GIT_MERGE_AUTOEDIT = "yes";
  // As in test_helper.bash's pi_runs_git_editors, leave a marker if any of
  // the three commands asks for an editor, even if it doesn't wait for one.
  pi(`set -e
    git init -q
    git config user.email test@example.com
    git config user.name test
    git config core.editor 'touch "$HOME/opened" && false'
    git config sequence.editor 'touch "$HOME/opened" && false'
    git commit --allow-empty -qm base
    git switch -qc side
    git commit --allow-empty -qm side
    git switch -q -
    printf '%s\\n' '#!/bin/sh' '! grep -q "why this merge is necessary" "$1" || touch "$HOME/opened"' >.git/hooks/prepare-commit-msg
    chmod +x .git/hooks/prepare-commit-msg
    git commit --allow-empty || :
    git rebase -i --root
    git merge --no-ff side`);
  const output = checked("run");
  expect(existsSync(join(home, "opened"))).toBe(false);
  expect(output).toContain("Aborting commit due to empty commit message.");
  expect(output).toContain("Successfully rebased");
  expect(output).toContain("Merge made by");
});

function theme(folder: string, name: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), "");
}

it("Shep's Pi on Omarchy runs on Omarchy's theme for that run only, not in Pi's settings", (ctx) => {
  const { home, launch } = shep(ctx);
  theme(join(home, ".local/state/omarchy/current/theme"), "pi.json");
  theme(join(home, ".pi/agent/themes"), "omarchy-system.json");
  expect(launch("run").args).toContain(" --use-theme omarchy-system ");
  expect(existsSync(join(home, ".pi/agent/settings.json"))).toBe(false);
});

it("Shep's Pi keeps its own theme off Omarchy or in an independent Pi profile", (ctx) => {
  const { home, dir, env, launch } = shep(ctx);
  theme(join(home, ".pi/agent/themes"), "omarchy-system.json");
  expect(launch("run").args).not.toContain("--use-theme");
  theme(join(home, ".local/state/omarchy/current/theme"), "pi.json");
  env.PI_CODING_AGENT_DIR = join(dir, "profile");
  theme(join(env.PI_CODING_AGENT_DIR, "themes"), "omarchy-system.json");
  expect(launch("run").args).not.toContain("--use-theme");
});

it("Shep runs on a scratch TMPDIR of its own, gone once it exits", (ctx) => {
  const { env, pi, stub, checked, log } = shep(ctx);
  pi('echo "$TMPDIR" >>"$LOG"; mktemp >>"$LOG"');
  // On a loaded machine Shep can read on while the grep for holders is still exiting.
  stub("grep", '/usr/bin/grep "$@"; rc=$?; case "$*" in *environ*) exec >&-; sleep 0.3;; esac; exit "$rc"');
  checked("run");
  const [seen, made] = read(log).trimEnd().split("\n").slice(-2) as [string, string];
  expect(seen).toBe(join(env.BERCAIL_SCRATCH_ROOT!, basename(seen)));
  expect(basename(seen)).toMatch(/^\d+$/);
  expect(made.startsWith(`${seen}/`)).toBe(true);
  expect(existsSync(seen)).toBe(false);
  expect(readdirSync(env.TMPDIR!)).toEqual([]);
});

it("no Pi: it says how to install it", () => {
  const { run } = isolate();
  // Even /usr/bin may have a pi.
  const result = run([
    "bash",
    "-ec",
    `mkdir tools
    for tool in bash dirname; do ln -s "$(command -v "$tool")" tools/; done
    PATH="$PWD/tools" exec "$ROOT/bin/bercail" shep run`,
  ]);
  expect(result.status).toBe(0);
  expect(result.output).toContain("Pi is not installed; install it with: mise use -g pi");
  expect(result.output).toContain("Press Enter to close");
});

it("the shep usage names every subcommand", () => {
  const result = isolate().run([...cli, "unknown"]);
  expect(result.status).toBe(2);
  expect(result.output).toContain("usage: bercail shep");
  const commands =
    "run status runtime outcomes bg discuss repos brief board queue remember forget list diagram questions";
  for (const name of [...commands.split(" "), "task dispatch", "mistake KEY", "mistake group", "mistake list"]) {
    expect(result.output).toMatch(new RegExp(`(?:bercail shep |\\| )${name}\\b`));
  }
  const actions =
    "create revise reply answer withdraw get check thread panel expire waiting discuss closed push-approval policy-trust";
  const question = result.output.match(/\bquestion ([\w|-]+)/)?.[1];
  expect(question?.split("|")).toEqual(expect.arrayContaining(actions.split(" ")));
});

it("no key on any command line", (ctx) => {
  const { launch, log } = shep(ctx);
  expect(launch("run").lines).toContainEqual(expect.stringMatching(/^pi cwd=/));
  expect(read(log)).not.toContain("sk-ant-test");
});

function diagramShell(ctx: TestContext) {
  const shell = isolate();
  shell.needCompiled(ctx);
  return shell;
}

function diagram(ctx: TestContext, source: string, file?: string) {
  const { run, dir } = diagramShell(ctx);
  if (file) writeFileSync(join(dir, file), source);
  const args = file ? [file] : [];
  const result = run(["bash", "-c", 'exec "$@" 2>err', "diagram", ...cli, "diagram", ...args], {
    input: file ? "" : source,
  });
  return { ...result, error: read(join(dir, "err")) };
}

it("shep diagram drops click and link statements, after a ; and in any case too", (ctx) => {
  const result = diagram(
    ctx,
    `flowchart TD
  A["go; click A"] --> B; click A "https://evil.example/a"
  CLICK B href "https://evil.example/b" %% why
  click C call cb()
  B --> C
  linkStyle 0 stroke:red
classDiagram
  link K "https://evil.example/k"
`,
  );
  expect(result).toEqual({
    status: 0,
    output: `flowchart TD
  A["go; click A"] --> B
  %% why
  B --> C
  linkStyle 0 stroke:red
classDiagram
`,
    error: "bercail shep: dropped 4 click/link statement(s)\n",
  });
});

it("shep diagram drops a click behind a control character or a Unicode space, which Pi's renderer still reads", (ctx) => {
  // The renderer deletes controls and splits words on Unicode spaces.
  const clicks = [
    "  \u00a0click A",
    "  cl\u0085ick A",
    "  \u3000click A",
    "\ufeffclick A",
    "  cl\x01ick A",
    "  click\rA",
    "  cl\0ick A",
  ];
  const chart = "flowchart TD\n  A --> B\n";
  expect(diagram(ctx, chart + clicks.map((c) => `${c} "u"\n`).join(""))).toEqual({
    status: 0,
    output: chart,
    error: "bercail shep: dropped 7 click/link statement(s)\n",
  });
});

it("shep diagram prints a file with no links as it is, and says how to pass one it cannot read", (ctx) => {
  const chart = `stateDiagram-v2
  [*] --> Idle
  Idle --> Run : start; Run --> [*]
  Run --> clickable
  %%{init: {"theme": "dark"}}%%
`;
  // Relative, so awk could mistake the name for a variable assignment.
  expect(diagram(ctx, chart, "a=chart.mmd")).toEqual({ status: 0, output: chart, error: "" });
  const { run, dir } = diagramShell(ctx);
  const missing = join(dir, "none.mmd");
  expect(run([...cli, "diagram", missing])).toEqual({
    status: 1,
    output: `bercail shep: cannot read ${missing}; pass a Mermaid file, or the diagram on stdin\n`,
  });
});

const onLinux = it.skipIf(process.platform !== "linux");

onLinux("shep diagram reads the exact filename bytes, not a replacement name", (ctx) => {
  const { run, dir } = diagramShell(ctx);
  writeFileSync(join(dir, "chart-\ufffd"), "different file");
  const result = run([
    "bash",
    "-ec",
    `file=$'chart-\\xff'
     printf 'A --> B; click A "u"\\n' >"$file"
     exec "$@" "$file" 2>err`,
    "diagram",
    ...cli,
    "diagram",
  ]);
  expect(result).toEqual({ status: 0, output: "A --> B\n" });
  expect(read(join(dir, "err"))).toBe("bercail shep: dropped 1 click/link statement(s)\n");
});

it("shep diagram reads stdin for an empty argument and treats option-like names as files", (ctx) => {
  const { run, dir } = diagramShell(ctx);
  expect(run([...cli, "diagram", ""], { input: "stdin" })).toEqual({ status: 0, output: "stdin\n" });
  for (const file of ["--", "--version"]) {
    writeFileSync(join(dir, file), "file");
    expect(run([...cli, "diagram", file], { input: "stdin" })).toEqual({ status: 0, output: "file\n" });
  }
});

it("shep diagram rejects extra arguments before checking the file", (ctx) => {
  const { run, dir } = diagramShell(ctx);
  const result = run(["bash", "-c", 'exec "$@" 2>err', "diagram", ...cli, "diagram", "missing", ""]);
  expect(result).toEqual({ status: 2, output: "" });
  expect(read(join(dir, "err"))).toBe("bercail shep: usage: bercail shep diagram [FILE] (stdin without one)\n");
});

for (const [name, argv] of Object.entries({
  "shep diagram": [...cli, "diagram", "-"],
  "compiled shep diagram": ["node", join(ROOT, "src/main.ts"), "shep", "diagram"],
})) {
  it(`${name} filters bytes across reads without decoding invalid UTF-8 or losing CR`, (ctx) => {
    const { run, dir } = diagramShell(ctx);
    // The C1 pair straddles 64 KiB. A lone high byte isn't a control.
    const prefix = "A".repeat(65532);
    const source = `${prefix}\ncl\xc2\x85ick A\r\n\xffB\x80\0\x0b\x0c\x1f\x7f\r\n\xfflink!; C\r\n\xc2\x9f\nZ\xff`;
    writeFileSync(join(dir, "in"), source, "latin1");
    const result = run(["bash", "-c", 'exec "$@" <in >out', "diagram", ...argv]);
    expect(result).toEqual({ status: 0, output: "bercail shep: dropped 2 click/link statement(s)\n" });
    expect(readFileSync(join(dir, "out")).toString("latin1")).toBe(`${prefix}\n\xffB\x80\r\nC\r\n\nZ\xff\n`);
  });

  it(`${name} preserves quotes and comments, rebuilding only lines with a non-word byte after click or link`, (ctx) => {
    const { run, dir } = diagramShell(ctx);
    const intact = '  click;link;link_1;CLICK2;clickable; "%%; link!" ;;  %% ; click A  \n';
    const input = `${intact}\t ; link ; A["; %% click A"]  ;\tB ;ClIcK! %%  ;link A  \n  click A %%tail\nclick%%why\nLINK\r`;
    const result = run(["bash", "-c", 'exec "$@" 2>err', "diagram", ...argv], { input });
    expect(result).toEqual({
      status: 0,
      output: `${intact}\t A["; %% click A"]; B %%  ;link A  \n  %%tail\nclick%%why\n`,
    });
    expect(read(join(dir, "err"))).toBe("bercail shep: dropped 4 click/link statement(s)\n");
  });

  it(`${name} exits quietly with 141 when the reader has closed`, (ctx) => {
    const { run } = diagramShell(ctx);
    const pipe = `mkfifo closed
      exec 3<>closed
      { read -r -t 5 <&3; "$@"; } | { exec 0<&-; echo closed >&3; }`;
    const result = run(["bash", "-eo", "pipefail", "-c", pipe, "diagram", ...argv], { input: "hello\n" });
    expect(result).toEqual({ status: 141, output: "" });
  });
}

onLinux("shep diagram reports a failed drop count without losing kept lines", (ctx) => {
  const { run } = diagramShell(ctx);
  expect(
    run(["bash", "-c", 'exec "$@" 2>/dev/full', "diagram", ...cli, "diagram"], {
      input: 'A --> B; click A "u"\n',
    }),
  ).toEqual({ status: 2, output: "A --> B\n" });
});

onLinux("shep diagram distinguishes a full device mid-stream from a failed final flush", (ctx) => {
  const { run } = diagramShell(ctx);
  const full = (lines: number) =>
    run(["bash", "-c", 'exec "$@" >/dev/full', "diagram", ...cli, "diagram"], {
      input: "A --> B\n".repeat(lines),
    });
  expect(full(512).status).toBe(1);
  expect(full(513).status).toBe(2);
});

onLinux("shep diagram keeps a failed count's exit if the final flush also fails", (ctx) => {
  const { run } = diagramShell(ctx);
  const result = run(["bash", "-c", 'exec "$@" >/dev/full 2>&1', "diagram", ...cli, "diagram"], {
    input: "A; click A\n",
  });
  expect(result.status).toBe(2);
});

onLinux("shep diagram prints the drop count before flushing the buffered tail", (ctx) => {
  const { run } = diagramShell(ctx);
  const block = "A --> B\n".repeat(512);
  expect(run([...cli, "diagram"], { input: block + "A --> B; click A\n" })).toEqual({
    status: 0,
    output: `${block}bercail shep: dropped 1 click/link statement(s)\nA --> B\n`,
  });
});

onLinux("shep diagram fails only when it writes to a closed descriptor", (ctx) => {
  const { run } = diagramShell(ctx);
  // Bash, not the shebang: Ubuntu's Rust env reopens a closed descriptor on /dev/null first.
  const closed = (input: string, redirect = "1>&-") =>
    run(["bash", "-c", `exec bash "$@" ${redirect}`, "diagram", ...cli, "diagram"], { input }).status;
  expect(closed("click A\n")).toBe(0);
  expect(closed("A\n")).toBe(1);
  expect(closed("A --> B\n".repeat(513))).toBe(2);
  expect(closed("A; click A\n", "1>&- 2>&-")).toBe(2);
});

onLinux("shep diagram fails a full nonblocking pipe without waiting for its reader", (ctx) => {
  const { run, need } = diagramShell(ctx);
  need(ctx, "python3");
  const result = run([
    "python3",
    "-I",
    "-c",
    `import fcntl, os, subprocess, sys
for fd, data in [(1, b'A\\n'), (1, b'A --> B\\n' * 513), (2, b'A; click A\\n')]:
    r, w = os.pipe2(os.O_NONBLOCK)
    try:
        capacity = fcntl.fcntl(w, fcntl.F_SETPIPE_SZ, 4096)
        os.write(w, b'x' * capacity)
        p = subprocess.run(sys.argv[1:], input=data, timeout=5,
                           stdout=w if fd == 1 else subprocess.PIPE,
                           stderr=w if fd == 2 else subprocess.PIPE)
        print(p.returncode, len(p.stdout or b''))
    finally:
        os.close(w)
        os.close(r)`,
    ...cli,
    "diagram",
  ]);
  expect(result).toEqual({ status: 0, output: "1 0\n2 0\n2 2\n" });
});

onLinux("shep diagram shows a kept line on a terminal before stdin closes", (ctx) => {
  const { run, need } = diagramShell(ctx);
  need(ctx, "script");
  const result = run([
    "bash",
    "-eo",
    "pipefail",
    "-c",
    `mkfifo input
     SHELL=/bin/bash script -qec 'exec "$ROOT/bin/bercail" shep diagram <input 2>err' /dev/null </dev/null | {
       exec 3>input
       printf 'A --> B\\n' >&3
       printf 'click A\\n%.0s' {1..4096} >&3
       IFS= read -rt 4 line || line=timeout
       exec 3>&-
       printf '%s\\n' "$line"
       cat
     }`,
  ]);
  expect(result).toEqual({ status: 0, output: "A --> B\r\n" });
});

function deploy(stale = false) {
  const { run, home } = isolate();
  const share = join(home, ".local/share/bercail/shep");
  if (stale) {
    mkdirSync(join(share, "pi"), { recursive: true });
    writeFileSync(join(share, "pi/dropped.ts"), "export default () => {};\n");
  }
  const result = run([
    "bash",
    "-euo",
    "pipefail",
    "-c",
    `export INSTALL_SRC="$ROOT"
    for l in common config bstack shep; do source "$ROOT/lib/$l.sh"; done
    deploy_shep`,
  ]);
  expect(result.status, result.output).toBe(0);
  return share;
}

it("deploy installs Shep rules, the background brief and Pi extensions", () => {
  const share = deploy();
  for (const rel of [
    "SHEP.md",
    "BACKGROUND.md",
    "pi/inbox.ts",
    "pi/follower.ts",
    "pi/compaction.ts",
    "pi/questions.ts",
    "pi/question-commands.ts",
    "pi/question-target.ts",
    "pi/question-cli.ts",
    "pi/discuss.ts",
    "pi/land-chain.ts",
    "pi/guard-sweep.ts",
  ]) {
    expect(readFileSync(join(share, rel)).equals(readFileSync(join(ROOT, "shep", rel))), rel).toBe(true);
  }
});

it("deploy drops a Shep extension file the release no longer ships", () => {
  const share = deploy(true);
  expect(existsSync(join(share, "pi/dropped.ts"))).toBe(false);
  expect(read(join(share, "pi/questions.ts"))).toBe(read(join(ROOT, "shep/pi/questions.ts")));
});
