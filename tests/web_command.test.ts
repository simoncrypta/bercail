// bin/bercail with stand-ins for hc, the holder and op. The holder's protocol is in web_holder.test.ts.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT } from "./shell.ts";

const REF = "op://Personal/Exa/credential";

// Like hc, run the command in the background, with a terminal's own environment.
const HC = `printf '%s\\n' "$*" >>"$HOME/hc-calls"
case "$1" in
  kill)
    if [ -f "$HOME/overlap" ]; then
      rm -f "$HOME/overlap"
      "$ROOT/bin/bercail" web restart >"$HOME/second" 2>&1 || :
    fi
    [ ! -e "$HOME/hc-stuck" ] && read -r pid <"$HOME/hc-pid" && kill -s HUP "$pid" ;;
  run)
    while [ "$1" != -- ]; do [ "$1" != --cwd ] || cd "$2"; shift; done
    shift
    pwd -P >"$HOME/cwd"
    printf '%s\\n' "$@" >"$HOME/argv"
    export PATH="$HOME/.local/share/bercail/pi/op-shim:$PATH" NODE_OPTIONS="--require=$HOME/spy.cjs"
    "$@" >"$HOME/screen" 2>&1 &
    echo $! >"$HOME/hc-pid" ;;
esac`;

// Only status. Keep the probe on the Node and under the limits that restart actually chose.
const HOLDER = `import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { url } from 'node:inspector';
import { createServer } from 'node:net';
const dir = process.env.XDG_STATE_HOME + '/bercail/web';
mkdirSync(dir, {recursive:true});
process.on('SIGHUP', () => { writeFileSync('ended', 'yes'); process.exit(0); });
rmSync(dir + '/holder.sock', {force:true});
writeFileSync('core', JSON.stringify(process.report.getReport().userLimits.core_file_size_blocks));
const ref = process.argv[2];
if (ref && !existsSync(dir + '/key-stopped')) execFileSync('op', ['read', ref]);
createServer(s => s.once('data', data => {
  if (JSON.parse(data).op !== 'status' || existsSync('deaf')) return;
  if (url()) console.error('debugger open');
  const why = !ref ? 'no reference' : existsSync('waiting') ? "waiting for 1Password's approval" :
    existsSync('refused') ? '1Password was not approved; run bercail web restart' : '';
  const quota = why ? "Exa's shared quota" : 'your own Exa quota';
  s.end(JSON.stringify({quota, why, reading: 0, waiting: 1, stale: existsSync('stale')}) + '\\n');
})).listen(dir + '/holder.sock');`;

function setup(ctx: TestContext, config = `[bstack]\nexa_key_ref = "${REF}"\n`) {
  const shell = isolateCli(ctx);
  const { home, env, stub, run } = shell;
  shell.needCompiled(ctx);
  // Keep the socket path under 103 bytes even with a deep test HOME.
  const state = mkdtempSync(join(tmpdir(), "web-"));
  onTestFinished(() => rmSync(state, { recursive: true, force: true }));
  env.XDG_STATE_HOME = state;
  const pi = join(home, ".local/share/bercail/pi");
  mkdirSync(join(pi, "op-shim"), { recursive: true });
  writeFileSync(join(pi, "op-shim/op"), '#!/bin/sh\ntouch "$HOME/used-shim"', { mode: 0o755 });
  writeFileSync(join(pi, "web-holder.ts"), HOLDER);
  mkdirSync(join(home, ".config/bercail"), { recursive: true });
  writeFileSync(join(home, ".config/bercail/config.toml"), config);
  writeFileSync(join(home, "spy.cjs"), 'require("node:fs").writeFileSync(process.env.HOME + "/preloaded", "")');
  stub("hc", HC);
  stub("op", `echo "$*" >>"$HOME/op-calls"`);
  const read = (file: string) => (existsSync(join(home, file)) ? readFileSync(join(home, file), "utf8") : "");
  onTestFinished(() => {
    const pid = Number(read("hc-pid"));
    if (!pid) return;
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  });
  const cli = (...args: string[]) => run(["bash", join(ROOT, "bin/bercail"), ...args]);
  const web = (...args: string[]) => cli("web", ...args);
  return { ...shell, pi, cli, web, read, marker: join(state, "bercail/web/key-stopped") };
}

it("restart uses the home folder, Node itself, no debugger, core dump, preload or desk op shim", (ctx) => {
  const { home, pi, web, read } = setup(ctx);
  writeFileSync(join(home, "waiting"), "");
  expect(web("restart")).toEqual({
    status: 0,
    output:
      "Searches use Exa's shared quota: waiting for 1Password's approval.\n" +
      "Approve 1Password's prompt on this machine within 60 seconds, then run bercail web status.\n",
  });
  expect(read("hc-calls")).toMatch(
    /^run --bg --no-parent --no-notify --name bercail-web --label bercail\.role=web --cwd /m,
  );
  expect(read("cwd").trim()).toBe(realpathSync(home));
  const argv = read("argv").trim().split("\n");
  expect(argv.slice(-4)).toEqual([realpathSync(process.execPath), "--disable-sigusr1", join(pi, "web-holder.ts"), REF]);
  expect(existsSync(join(home, "used-shim"))).toBe(false);
  expect(JSON.parse(read("core"))).toEqual({ soft: 0, hard: 0 });
  expect(existsSync(join(home, "preloaded"))).toBe(false);
  rmSync(join(home, "waiting"));
  process.kill(Number(read("hc-pid")), "SIGUSR1");
  expect(web("status")).toEqual({
    status: 0,
    output: "Searches use your own Exa quota.\nQuestions: 0 being read, 1 waiting.\n",
  });
  expect(read("screen")).toBe("");
});

it("doctor reports the live holder's quota and reason, not the provisional marker during approval", (ctx) => {
  const { home, cli, web, marker, stub } = setup(ctx);
  stub("pi", "exit 1");
  stub("bd", "exit 1");
  writeFileSync(join(home, "waiting"), "");
  expect(web("restart").status).toBe(0);
  writeFileSync(marker, "the holder ended before 1Password answered\n");
  expect(cli("doctor").output).toContain("Web search: Exa's shared quota: waiting for 1Password's approval");
  rmSync(join(home, "waiting"));
  writeFileSync(join(home, "refused"), "");
  expect(cli("doctor").output).toContain(
    "Web search: Exa's shared quota: 1Password was not approved; run bercail web restart",
  );
});

it("restart ends the old holder and removes the marker before the new one asks", (ctx) => {
  const { web, read, marker } = setup(ctx);
  expect(web("restart").status).toBe(0);
  writeFileSync(marker, "not approved");
  const next = web("restart");
  expect(next.status, next.output + read("screen")).toBe(0);
  expect(read("ended")).toBe("yes");
  expect(read("op-calls")).toBe(`read ${REF}\nread ${REF}\n`);
  expect(existsSync(marker)).toBe(false);
});

it("restart keeps the marker if the holder is still there but does not answer", (ctx) => {
  const { home, web, marker, read } = setup(ctx);
  expect(web("restart").status).toBe(0);
  writeFileSync(marker, "not approved");
  writeFileSync(join(home, "hc-stuck"), "");
  writeFileSync(join(home, "deaf"), "");
  expect(web("status").status).toBe(1);
  expect(web("restart").status).toBe(1);
  expect(existsSync(marker)).toBe(true);
  expect(read("hc-calls").match(/^run /gm)).toHaveLength(1);
});

it("with no reference it starts on the shared quota, and asks nothing", (ctx) => {
  const { web, read } = setup(ctx, "");
  expect(web("restart")).toEqual({ status: 0, output: "Searches use Exa's shared quota: no reference.\n" });
  expect(read("op-calls")).toBe("");
});

it("refuses a pasted key without showing it, a client install and a missing holder", (ctx) => {
  const { home, pi, web, read } = setup(ctx, '[bstack]\nexa_key_ref = "pasted-key"\n');
  const pasted = web("restart");
  expect(pasted.status).toBe(1);
  expect(pasted.output).toMatch(/is not an op:\/\/ reference/);
  expect(pasted.output).not.toContain("pasted-key");
  writeFileSync(join(home, ".config/bercail/config.toml"), '[herdr]\nbackend = "box"\n');
  for (const op of ["restart", "status"])
    expect(web(op)).toEqual({
      status: 1,
      output: `bercail web ${op}: desks run on box ([herdr] backend): run it there\n`,
    });
  writeFileSync(join(home, ".config/bercail/config.toml"), "");
  rmSync(join(pi, "web-holder.ts"));
  expect(web("restart").output).toMatch(/no web holder at .*: run bercail update/);
  expect(read("hc-calls")).toBe("");
});

it("status says when no holder runs, and why the next would not ask", (ctx) => {
  const { web, marker } = setup(ctx);
  expect(web("status")).toEqual({
    status: 0,
    output: "No web holder is running. Start one with bercail web restart.\n",
  });
  mkdirSync(join(marker, ".."), { recursive: true });
  writeFileSync(marker, "1Password was not approved\n");
  expect(web("status").output).toBe(
    "No web holder is running (1Password was not approved). Start one with bercail web restart.\n",
  );
});

it("a restart cannot replace the stale holder between refresh's status check and kill", (ctx) => {
  const { home, web, read, marker } = setup(ctx);
  expect(web("restart").status).toBe(0);
  for (const flag of ["stale", "overlap"]) writeFileSync(join(home, flag), "");
  writeFileSync(marker, "pending");
  expect(web("refresh").status).toBe(0);
  expect(read("second")).toContain("another web command");
  expect(readFileSync(marker, "utf8")).toBe("pending");
  expect(read("hc-calls").match(/^run /gm)).toHaveLength(1);
});

it("update ends only a stale holder after deploy and does not start another", (ctx) => {
  const { home, env, web, cli, read } = setup(ctx);
  expect(web("restart").status).toBe(0);
  // Run cmd_update through the CLI, replacing the install steps, not run_compiled.
  env.BERCAIL_LIB = home;
  env.INSTALL_SRC = ROOT;
  writeFileSync(
    join(home, "common.sh"),
    `source "$ROOT/lib/common.sh"
BERCAIL_LIBS=()
deploy_bash_runtime() { :; }
deploy_omarchy_integration() { :; }
install_shell_integration() { :; }
notify_restart_follower() { :; }
show_summary() { :; }
pi_code_report() { :; }
is_client_install() { return 1; }
deploy_configs() { [ ! -f "$HOME/new" ] || touch "$HOME/stale"; }`,
  );
  writeFileSync(join(home, "routine.sh"), "routine_restart_loop() { :; }");
  expect(cli("update")).toEqual({ status: 0, output: "" });
  expect(web("status").output).toContain("your own Exa quota");
  writeFileSync(join(home, "new"), "");
  expect(cli("update")).toEqual({
    status: 0,
    output: "ended the web holder, whose code changed; start the new one with bercail web restart\n",
  });
  expect(web("status").output).toBe("No web holder is running. Start one with bercail web restart.\n");
  expect(read("op-calls")).toBe(`read ${REF}\n`);
});
