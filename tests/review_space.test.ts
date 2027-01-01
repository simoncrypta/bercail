// The review space and its Stack tab (src/reviewSpace.ts), as the gather and ui ask, under
// lib/review-desk.sh. The Herdr app is a stand-in that logs what it is told to do, and hc,
// Pi, gh, origin and gt are ones that no case may call.
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished, type TestContext } from "vite-plus/test";
import { pr, sha } from "./review_pr_fixture.ts";
import { isolate, ROOT, writeJson } from "./shell.ts";

const setup = (ctx: TestContext) => {
  const shell = isolate();
  const { dir, home, env, stub, run, needCompiled } = shell;
  needCompiled(ctx);
  shell.need(ctx, "jq");
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
  for (const cli of ["hc", "gh", "origin", "gt", "pi"]) stub(cli, `echo "${cli} $*" >>"${dir}/calls"; exit 1`);
  onTestFinished(() => expect(read("calls")).toBe(""));
  Object.assign(env, { BERCAIL_HERDR_LAYOUT: `${ROOT}/config/worktrunk/herdr-layout.sh`, BERCAIL_SELF: "/x/bercail" });

  const stack = join(dir, 'stack "7"');
  const wt = join(dir, "widgets.review-7");
  const mod = join(home, ".config/herdr-app/mods/bercail-review");
  for (const path of [join(stack, `pr-7/${sha}`), wt, mod]) mkdirSync(path, { recursive: true });
  writeFileSync(join(mod, "main.js"), "");
  // The person looks at s0. A tab the app makes takes them to its space.
  stub(
    "herdr-app",
    `case "$1" in status) [ ! -e "${dir}/down" ] && cat "${dir}/status.json"; exit ;; ls) cat "${dir}/spaces.json"; exit ;; esac
    echo "$*" >>"${dir}/did"
    [ "$2" != space.new ] || { echo '{"space":"s9"}'; exit; }
    [ "$2" != tab.new ] || { echo '{"space":"s1"}' >"${dir}/status.json"; . "${dir}/new-tab"; }
    [ "$2" != space.select ] || echo "{\\"space\\":\\"$4\\"}" >"${dir}/status.json"
    echo noise; echo noise >&2`,
  );
  const answer = (reply: string) => writeFileSync(join(dir, "new-tab"), `${reply}\nexit\n`);
  // The review space s1 on WT with TABS, beside the person's own s0.
  const space = (...tabs: object[]) => {
    const theirs = { id: "s0", folder: dir, tabs: [{ id: "tb0", name: "Stack" }] };
    writeJson(join(dir, "spaces.json"), { spaces: [theirs, { id: "s1", folder: realpathSync(wt), tabs }] });
    writeJson(join(dir, "status.json"), { space: "s0" });
    rmSync(join(dir, "did"), { force: true });
    answer(`echo '{"space":"s1","tab":"tb9"}'`);
  };
  space();
  const did = () => read("did").split("\n").filter(Boolean);
  const bash = (line: string, tree = wt) => {
    writeJson(join(stack, "stack.json"), { current: 7, prs: [pr], worktree: tree });
    const source = `set -euo pipefail; source "$ROOT/lib/common.sh"; source "$ROOT/lib/review.sh"`;
    return ["bash", "-c", `${source}\n${line}`, "review", stack, tree];
  };
  // The gather's step alone, where its command would run.
  const gather = `stack="$1" tree="$2"
    exec_compiled() { exec node "$ROOT/tests/review_source_probe.ts" space "$stack" "$tree" "$BERCAIL_SELF"; }
    _review_take_over space`;
  const show = 'cmd_review_pr ui --stack "$1"';
  const props = { stack, bercail: "/x/bercail" };
  const made = `do tab.new ${JSON.stringify({ space: "s1", name: "Stack", mod: "bercail-review", props })}`;
  return {
    ...shell,
    stack,
    wt,
    mod,
    answer,
    space,
    did,
    read,
    bash,
    made,
    gather: () => run(bash(gather)),
    asks: gather,
    show,
    ui: (tree?: string) => run(bash(show, tree)),
    // With no reviewer deployed here, ui stops at the desk (tests/review_summary.test.ts has one).
    shown: {
      status: 0,
      output:
        `error: review-pr needs bstack's Pi profile (${home}/.local/share/bercail/pi/review.json); run bercail update\n` +
        "warning: the review desk is unavailable; showing saved cards without starting desk work\n",
    },
  };
};

const stackTab = { id: "tb3", name: "Stack", terminals: [] };
const otherMod = { id: "tb5", name: "Notes", terminals: [] };
// One of the person's that has the name runs something.
const theirTab = { id: "tb2", name: "Stack", terminals: [{ terminal: "t2" }] };

it("a gather puts one Stack tab in the review space, and the person keeps looking at theirs", (ctx) => {
  const { gather, space, did, made } = setup(ctx);
  space(otherMod, theirTab);
  expect([gather(), did()]).toEqual([{ status: 0, output: "s1\n" }, [made, "do space.select --id s0"]]);
  space(theirTab, stackTab);
  expect([gather(), did()]).toEqual([{ status: 0, output: "s1\n" }, []]);
});

it("ui shows the Stack tab, made when it is not there, then asks for the desk", (ctx) => {
  const { ui, space, did, made, shown } = setup(ctx);
  space(theirTab, stackTab);
  expect([ui(), did()]).toEqual([shown, ["do space.select --id s1", "do tab.select --id tb3"]]);
  space(theirTab);
  expect([ui(), did()]).toEqual([shown, [made, "do space.select --id s1", "do tab.select --id tb9"]]);
});

it("without the mod a gather warns and goes on with the space, and ui says what to run", (ctx) => {
  const { gather, ui, mod, did } = setup(ctx);
  rmSync(join(mod, "main.js"));
  const none = "the Herdr app has no bercail-review mod";
  const warning = `warning: ${none}, so the space has no Stack tab; run: bercail update\n`;
  expect(gather()).toEqual({ status: 0, output: `${warning}s1\n` });
  expect(ui()).toEqual({ status: 1, output: `error: ${none}; run: bercail update\n` });
  expect(did()).toEqual([]);
});

it("a Stack tab the app does not make fails the gather's space and ui, with what the app said", (ctx) => {
  const { gather, ui, answer, did, made } = setup(ctx);
  // Both an error with an answer, and an answer that names no tab.
  for (const [reply, said] of [
    [`echo '{"tab":"tb9"}'; echo no room >&2; exit 3`, "no room\n"],
    [`echo '{"space":"s1"}'`, ""],
  ] as const) {
    answer(reply);
    expect(gather()).toEqual({ status: 1, output: said });
    expect(ui()).toEqual({ status: 1, output: `${said}error: herdr-app did not open the Stack tab in s1: \n` });
  }
  expect(did()).toEqual([made, made, made, made]);
});

it("a space the app says it made but does not list is no space for the gather", (ctx) => {
  const { gather, dir, did } = setup(ctx);
  writeJson(join(dir, "spaces.json"), { spaces: [] });
  expect(gather()).toEqual({ status: 1, output: "" });
  expect(did()).toEqual([expect.stringMatching(/^do space\.new /)]);
});

it("ui says why it has no review space to show, and touches none", (ctx) => {
  const { ui, dir, stack, did } = setup(ctx);
  const no = (why: string) => ({ status: 1, output: `error: ${why}\n` });
  // An empty path must not name the space of the folder ui runs in, here s0's.
  expect(ui("")).toEqual(no(`no review worktree in ${stack}/stack.json; run review-pr <url> again`));
  expect(ui(`${dir}/x`)).toEqual(no(`no Herdr space on ${dir}/x; run bercail review-pr <url> again`));
  writeFileSync(join(dir, "down"), "");
  const down = "the Herdr app is not running; review-pr shows its stack there. Open it, then: bercail review-pr ui";
  expect(ui()).toEqual(no(down));
  expect(did()).toEqual([]);
});

// A Ctrl-C reaches the app too, which can die of it before bercail sees its own.
it("an app that a Ctrl-C ended first is no error, for the gather and ui", async (ctx) => {
  const { start, bash, asks, show, answer, did, dir, read } = setup(ctx);
  answer("kill -INT $$; sleep 1");
  for (const [line, ended] of [
    [asks, [null, "SIGINT"]],
    [show, [130, null]],
  ] as const) {
    const [status, signal] = await once(start(bash(`{ ${line}; } >"${dir}/said" 2>&1`)), "exit");
    expect([status, signal, read("said")]).toEqual([...ended, ""]);
  }
  expect(did()).toHaveLength(2);
});

// One in the background ignores Ctrl-C, and so must what it asks.
for (const [who, background] of [
  ["gather", false],
  ["gather", true],
  ["ui", false],
  ["ui", true],
] as const) {
  it(`a Ctrl-C while the app makes the Stack tab ${background ? `does not reach a background ${who}` : `ends ${who}`}`, async (ctx) => {
    const { start, bash, asks, show, answer, did, read, dir, shown } = setup(ctx);
    answer(`sleep 1; echo '{"tab":"tb9"}'`);
    const job = bash(`{ ${who === "ui" ? show : asks}; } >"${dir}/said" 2>&1`);
    // In a background subshell wait -f can spin after its child exits. Run a fresh Bash like bin/bercail.
    const caller = start(background ? ["bash", "-c", 'trap : INT; "$@" & wait || wait', "caller", ...job] : job);
    for (let i = 0; i < 400 && !did().length; i++) await sleep(25);
    const ended = once(caller, "exit");
    process.kill(-caller.pid!, "SIGINT");
    const whole = who === "ui" ? shown.output : "s1\n";
    expect([await ended, read("said")]).toEqual(
      background ? [[0, null], whole] : [who === "ui" ? [130, null] : [null, "SIGINT"], ""],
    );
  });
}
