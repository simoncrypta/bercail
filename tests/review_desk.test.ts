// What review-pr's reviewer runs as (src/reviewDesk.ts), the desk that has its session
// (src/reviewSession.ts), and a pass's turn there or headless (src/reviewTurn.ts and
// runPass in src/reviewRun.ts), through lib/review-desk.sh. The desk's Pi is a
// stand-in that logs each signal, and so are hc, the Herdr app, Pi, gh, origin and gt:
// no case may call one it does not replace.
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished, type TestContext } from "vite-plus/test";
import { end, pr, reply, sha } from "./review_pr_fixture.ts";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

const session = "11111111-2222-4333-8444-555555555555";
const sol = "openai/gpt-6.2-sol";
const gptOnly = `gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=${sol}#high\n`;
const refusal =
  "error: cannot verify the review desk model and pin; let it finish, /quit Pi there and reopen the stack\n";

const unverified =
  "error: cannot verify review desk t9; /quit Pi when idle and close that terminal before reopening the stack\n";

// The last pid is no one's.
const gone = 2 ** 22 + 1;
const locks = (stack: string) => readdirSync(stack).filter((name) => name.includes("lock"));

const setup = (ctx: TestContext) => {
  const shell = isolate();
  const { dir, home, stub, start, needCompiled } = shell;
  needCompiled(ctx);
  for (const cli of ["hc", "herdr-app", "gh", "origin", "gt", "pi", "setsid"])
    stub(cli, `echo "${cli} $*" >>"${dir}/calls"; exit 1`);
  const profile = join(home, ".local/share/bercail/pi");
  const stack = join(dir, "stack 7");
  const card = join(stack, "pr-7", sha);
  const [inbox, out, err] = [join(stack, "desk/inbox"), join(card, "pass.jsonl"), join(card, "pass.err")];
  for (const path of [profile, inbox, card]) mkdirSync(path, { recursive: true });
  writeJson(join(stack, "stack.json"), { owner: "acme", repo: "widgets", root: 7, current: 7, prs: [pr] });
  // The last pass's card, which no pass but a ready one leaves.
  writeJson(join(card, "review.json"), reply);
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  // As bercail update deploys it, a flag it adds later included.
  const deploy = (argv: unknown, models = "claude=x\n") => {
    writeFileSync(join(profile, "review.json"), JSON.stringify(argv));
    writeFileSync(join(profile, "models"), models);
  };
  deploy(["pi", "--model", `${sol}:high`, "--no-extensions", "-e", "a file\n.ts"]);
  const publish = (record: string) => writeFileSync(join(stack, "desk/pi.json"), record);
  const bash = (line: string) => [
    "bash",
    "-c",
    `set -euo pipefail; source "$ROOT/lib/common.sh"; source "$ROOT/lib/review-desk.sh"; R_STACK="$1"
    BERCAIL_SELF=/x/bercail
    session() {
      exec_compiled() { exec node "$ROOT/tests/review_source_probe.ts" session "$ROOT/lib/pi-log.sh" "$BERCAIL_SHARE_DIR/pi" "$R_STACK" "$R_WT"; }
      _review_take_over session
    }
    ${line}`,
    "review",
    stack,
  ];
  // A desk's Pi: it logs every signal it gets, and outlives them.
  const desk = async (name = "up") => {
    const traps = ["TERM", "INT", "HUP", "USR1"].map((s) => `trap 'echo ${s} >>"${dir}/signals"' ${s}`).join("; ");
    const child = start([
      "bash",
      "-c",
      `${traps}; echo up >"${dir}/${name}"; while [ -d "${dir}" ]; do sleep 0.05; done`,
    ]);
    await until(() => read(join(dir, name)));
    return child.pid!;
  };
  const signals = () => read(join(dir, "signals"));
  const pass = `_review_take_over run 7 --head ${sha} --stack "$R_STACK"`;
  const saved = () => json(join(card, "run.json"));
  const asked = async () => {
    await until(() => readdirSync(inbox).some((name) => name.endsWith(".json")));
    const file = join(inbox, readdirSync(inbox)[0]!);
    return { file, request: JSON.parse(read(file)) };
  };
  onTestFinished(() => expect(read(join(dir, "calls"))).toBe(""));
  const files = { stack, card, inbox, out, err, profile };
  return { ...shell, ...files, read, pass, saved, asked, bash, deploy, publish, desk, signals };
};

// The review space s1 on WT. hc says DESK of its one desk t9, or has none, and gives
// one it starts a Pi that publishes PI for its session.
const inSpace = ({ dir, stub, read, stack, bash }: ReturnType<typeof setup>) => {
  const wt = join(dir, "widgets.review-7");
  mkdirSync(wt);
  const say = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value));
  const space = (desk?: object, pi?: object, tabs: object[] = [{ terminals: [{ terminal: "t-sh" }] }]) => {
    const spaces = [{ id: "s0", folder: dir }];
    say("spaces.json", { spaces: [...spaces, { id: "s1", folder: wt, tabs }] });
    say("desks.json", { terminals: [{ address: "t9", state: desk ? "live" : "exited" }] });
    say("facts.json", desk ?? {});
    say("pi.json", { ...pi, session: "SESSION" });
  };
  stub("herdr-app", `[ "$1" != ls ] || cat "${dir}/spaces.json"`);
  const guarded = `[ -L "${stack}/desk-init.lock" ] && [ ! -e "${stack}/desk/pi.json" ] || echo unguarded >>"${dir}/calls"`;
  const starts = `${guarded}; env | grep -E '^(TERM|COLORTERM|BERCAIL_ROOT)=' | sort >"${dir}/env"; for id; do :; done
    ! grep -q pid "${dir}/pi.json" || sed "s/SESSION/$id/" "${dir}/pi.json" >"${stack}/desk/pi.json"`;
  const answers = `ls) cat "${dir}/desks.json" ;; get) cat "${dir}/facts.json" ;; run) ${starts} ;;`;
  stub("hc", `{ printf '%s|' "$@"; echo; } >>"${dir}/hc-calls"; case "$1" in ${answers} esac`);
  // What hc was asked to do, but for the lookups.
  const did = () => read(join(dir, "hc-calls")).match(/^(kill|rm|run)\|[^]*?\|$/gm) ?? [];
  const resumes = () => writeFileSync(join(stack, "desk.json"), JSON.stringify({ session_id: session }));
  const ask = (tree = wt) => bash(`R_WT="${tree}"; session`);
  return { wt, space, did, ask, resumes };
};

// PASS's shell line where the review desk is up, its Pi with the pid PID.
const atDesk = (shell: ReturnType<typeof setup>, pid: number) => {
  const { wt, space, resumes } = inSpace(shell);
  shell.env.BERCAIL_HERDR_LAYOUT = `${ROOT}/config/worktrunk/herdr-layout.sh`;
  resumes();
  space({ status: { state: "idle" }, labels: { "bercail.review.session": session } });
  writeJson(join(shell.stack, "stack.json"), { ...json(join(shell.stack, "stack.json")), worktree: wt });
  const reviewer = { pid, session, model: sol, pin: null };
  shell.publish(JSON.stringify(reviewer));
  return { reviewer, line: shell.pass };
};
const settled = '{"type":"agent_settled","aborted":false}\n';
const answers = (card: unknown) =>
  `${JSON.stringify({ type: "session", id: session })}\n${end(JSON.stringify(card))}\n`;
const answer = answers(reply);
const stopped = {
  status: "failed",
  summary: "",
  session_id: null,
  finished_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:]{8}Z$/),
  reason: "the pass stopped before it finished; see pass.err and pass.log",
};

const until = async (what: () => unknown) => {
  for (let i = 0; i < 400 && !what(); i++) await sleep(25);
  expect(what()).toBeTruthy();
};
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

it("says what is wrong with a deployed reviewer it cannot use, and starts no pass", (ctx) => {
  const { home, profile, run, bash, deploy, pass, card } = setup(ctx);
  const argv = () => run(bash(pass));
  rmSync(join(profile, "review.json"));
  const missing = `review-pr needs bstack's Pi profile (${join(profile, "review.json")}); run bercail update`;
  expect(argv()).toEqual({ status: 1, output: `error: ${missing}\n` });
  deploy([]);
  expect(argv()).toEqual({ status: 1, output: "error: invalid reviewer profile; run bercail reconfigure\n" });
  mkdirSync(join(home, ".config/bercail"), { recursive: true });
  writeFileSync(join(home, ".config/bercail/config.toml"), "[bstack]\ngpt_only = true\n");
  expect(argv()).toEqual({ status: 1, output: "GPT-only profile is not ready; run bercail reconfigure\n" });
  expect(readdirSync(card)).toEqual(["review.json"]);
});

it("review-pr and the Bash launchers agree on which profiles are ready", (ctx) => {
  const { home, profile, run, bash, deploy, pass } = setup(ctx);
  const config = join(home, ".config/bercail");
  mkdirSync(config, { recursive: true });
  const refusal = "GPT-only profile is not ready; run bercail reconfigure\n";
  const check = (models: string, ready: boolean) => {
    // A bad argv stops the pass immediately after the profile check.
    deploy([], models);
    const shell = run(["bash", "-c", 'source "$ROOT/lib/pi-log.sh" && pi_profile_ready "$1"', "check", profile]);
    expect(shell, models).toEqual(ready ? { status: 0, output: "" } : { status: 1, output: refusal });
    expect(run(bash(pass)), models).toEqual({
      status: 1,
      output: ready ? "error: invalid reviewer profile; run bercail reconfigure\n" : refusal,
    });
  };
  check("", true);
  writeFileSync(join(config, "config.toml"), "[bstack]\ngpt_only = false\n");
  check("", true);
  writeFileSync(join(config, "config.toml"), "[bstack]\ngpt_only = true\n");
  check(gptOnly.replaceAll("#high", "#high #comment"), true);
  check(gptOnly.replaceAll("openai/", "openai-codex/") + "\n", true);
  check(gptOnly.replace("openai/", "openai-codex/"), false);
  check(gptOnly.replaceAll("#high", "") + " ", false);
  check(`\uFEFF${gptOnly}`, false);
  check("#empty\n", false);
  check("", false);
});

it("checks the profile with the pi-log.sh of its own lib, not of the one an update puts there", (ctx) => {
  const { dir, run, bash, pass } = setup(ctx);
  mkdirSync(join(dir, "lib-old"));
  copyFileSync(join(ROOT, "lib/review-desk.sh"), join(dir, "lib-old/review-desk.sh"));
  writeFileSync(join(dir, "lib-old/pi-log.sh"), "pi_profile_ready() { echo mine >&2; return 1; }\n");
  const argv = bash(pass).map((word) => word.replace("$ROOT/lib/review-desk.sh", `${dir}/lib-old/review-desk.sh`));
  expect(run(argv)).toEqual({ status: 1, output: "mine\n" });
});

it("review-pr refuses a pair split across logins in the pins its caller supplies", (ctx) => {
  const { dir, run, bash, pass } = setup(ctx);
  mkdirSync(join(dir, "lib"));
  copyFileSync(join(ROOT, "lib/review-desk.sh"), join(dir, "lib/review-desk.sh"));
  writeFileSync(
    join(dir, "lib/pi-log.sh"),
    `pi_profile_ready() { echo legacy >&2; return 1; }
     pi_profile_pins() { printf 'gpt_only=true\\ngpt=openai-codex/gpt-6.3-astra\\njudge=${sol}'; }`,
  );
  const argv = bash(pass).map((word) => word.replace("$ROOT/lib/review-desk.sh", `${dir}/lib/review-desk.sh`));
  expect(run(argv)).toEqual({ status: 1, output: "GPT-only profile is not ready; run bercail reconfigure\n" });
});

it("review-pr ignores shell chatter before and after the caller's profile check", (ctx) => {
  const { dir, home, run, bash, deploy, pass } = setup(ctx);
  const config = join(home, ".config/bercail");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "config.toml"), "[bstack]\ngpt_only = true\n");
  mkdirSync(join(dir, "lib"));
  copyFileSync(join(ROOT, "lib/review-desk.sh"), join(dir, "lib/review-desk.sh"));
  const argv = bash(pass).map((word) => word.replace("$ROOT/lib/review-desk.sh", `${dir}/lib/review-desk.sh`));
  const check = (helper: string) => {
    writeFileSync(join(dir, "lib/pi-log.sh"), `echo banner; trap 'echo bye' EXIT; ${helper}`);
    return run(argv);
  };
  const ready = { status: 1, output: "error: invalid reviewer profile; run bercail reconfigure\n" };
  deploy([], gptOnly);
  expect(check("pi_profile_ready() { echo legacy; }")).toEqual(ready);
  expect(check('source "$ROOT/lib/pi-log.sh"')).toEqual(ready);
  deploy([], gptOnly.replace("openai/", "openai-codex/"));
  expect(check('source "$ROOT/lib/pi-log.sh"')).toEqual({
    status: 1,
    output: "GPT-only profile is not ready; run bercail reconfigure\n",
  });
});

it("review-pr uses the caller's case-insensitive Bash match when nocasematch is on", (ctx) => {
  const { home, run, bash, deploy, pass } = setup(ctx);
  const config = join(home, ".config/bercail");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "config.toml"), "[bstack]\ngpt_only = true\n");
  deploy([], gptOnly.replace("astra", "ASTRA"));
  expect(run(bash(pass), { env: { BASHOPTS: "nocasematch" } })).toEqual({
    status: 1,
    output: "error: invalid reviewer profile; run bercail reconfigure\n",
  });
});

it("says nothing of a profile check that a Ctrl-C ended before bercail saw its own", (ctx) => {
  const { dir, run, bash, pass } = setup(ctx);
  mkdirSync(join(dir, "lib"));
  copyFileSync(join(ROOT, "lib/review-desk.sh"), join(dir, "lib/review-desk.sh"));
  writeFileSync(join(dir, "lib/pi-log.sh"), "pi_profile_ready() { kill -INT $$; sleep 1; }\n");
  const argv = bash(pass).map((word) => word.replace("$ROOT/lib/review-desk.sh", `${dir}/lib/review-desk.sh`));
  expect(run(argv)).toEqual({ status: 130, output: "" });
});

it("trusts a desk only while its Pi runs this session on the deployed model and pin", async (ctx) => {
  const shell = setup(ctx);
  const { run, deploy, publish, desk, signals } = shell;
  const { space, ask, did, resumes } = inSpace(shell);
  const live = { pid: await desk(), session, model: sol, pin: null as string | null };
  resumes();
  space({ status: { state: "idle" }, labels: { "bercail.review.session": session } });
  const verdict = (record: object) => {
    publish(JSON.stringify(record));
    return run(ask()).output;
  };
  const trusted = `${session}\n`;
  expect(verdict(live)).toBe(trusted);
  const { pin: _, ...unpinned } = live;
  const wrong = [
    unpinned,
    { ...live, pin: sol },
    { ...live, model: "openai/gpt-6.3-astra" },
    { ...live, session: "other" },
  ];
  for (const record of wrong) expect(verdict(record), JSON.stringify(record)).toBe(refusal);
  // A pid that names no process, or a group, does not say that the desk's Pi quit.
  for (const pid of [0, -live.pid, 1.5, `${live.pid}`]) expect(verdict({ ...live, pid }), `${pid}`).toBe(unverified);
  deploy(["pi", "--model", `${sol}:high`], gptOnly);
  expect([verdict(live), verdict({ ...live, pin: sol })]).toEqual([refusal, trusted]);
  const incomplete = "error: reviewer profile is incomplete; run bercail reconfigure\n";
  for (const [model, models] of [
    ["openai/gpt-6.3-astra", gptOnly],
    [sol, `${gptOnly}judge=openai/other\n`],
    [sol, gptOnly.replace("judge=", "judge=\njudge=")],
  ]) {
    deploy(["pi", "--model", model], models);
    expect(verdict({ ...live, pin: sol }), models).toBe(incomplete);
  }
  // Not the line it looks for, as grep -x read it: a mixed profile.
  deploy(["pi", "--model", sol], gptOnly.replaceAll("\n", "\r\n"));
  expect(verdict(live)).toBe(trusted);
  deploy(["pi", "--model", ":high"]);
  expect(verdict(live)).toBe("error: empty reviewer model; run bercail reconfigure\n");
  deploy(["pi", "--no-extensions", "-e", "x"]);
  expect(verdict(live)).toBe("error: invalid reviewer profile; run bercail reconfigure\n");
  // A mixed profile with no judge lets Pi choose.
  deploy(["pi", "-e", "x"]);
  expect(verdict({ ...live, model: "local/any" })).toBe(trusted);
  for (const model of ["", "local", "local/a\nb"]) expect(verdict({ ...live, model }), model).toBe(refusal);
  expect([did(), signals()]).toEqual([[], ""]);
});

it("starts a desk on the deployed reviewer, and again on the same session when its Pi has quit", async (ctx) => {
  const shell = setup(ctx);
  const { dir, env, run, stack, desk, read, publish } = shell;
  const { space, ask, did } = inSpace(shell);
  Object.assign(env, { BERCAIL_DESK_AGENT: "/x/agent", TERM: "dumb", COLORTERM: "" });
  const pi = { pid: await desk(), model: sol, pin: null };
  space(undefined, pi);
  const first = run(ask());
  expect(first).toEqual({ status: 0, output: expect.stringMatching(/^[0-9a-f-]{36}\n$/) });
  const id = first.output.trim();
  // In the stack dir, so Pi reads no project config from the reviewed repo.
  const started =
    `run|--bg|--keep|--outlive-parent|--no-notify|--parent|t-sh|--cwd|${stack}|--label|bercail.role=agent|` +
    `--label|bercail.space=s1|--label|bercail.review.session=${id}|/x/agent|pi|--model|${sol}:high|` +
    `--no-extensions|-e|a file\n.ts|--session-dir|${stack}/sessions|--session-id|${id}|`;
  expect(did()).toEqual([started]);
  expect(read(join(dir, "env"))).toBe("COLORTERM=truecolor\nTERM=xterm-256color\n");
  publish(JSON.stringify({ ...pi, pid: gone }));
  space({ status: { state: "done" } }, pi);
  expect(run(ask())).toEqual(first);
  expect(did()).toEqual([started, "kill|t9|", "rm|t9|", started]);
  expect(locks(stack)).toEqual([]);
});

it("leaves a desk alone that is at work or that it cannot tell from the person's", async (ctx) => {
  const shell = setup(ctx);
  const { run, desk, publish, signals } = shell;
  const { space, ask, did, resumes } = inSpace(shell);
  resumes();
  const mine = await desk();
  const working = "error: review desk t9 is working; let it finish before opening the review session\n";
  for (const [state, label, pid, said] of [
    ["working", session, gone, working],
    ["blocked", "other", mine, working],
    [undefined, session, gone, working],
    ["idle", "other", mine, unverified],
    ["done", undefined, mine, unverified],
  ] as const) {
    space({ status: { state }, labels: { "bercail.review.session": label } });
    publish(JSON.stringify({ pid, session, model: sol, pin: null }));
    expect(run(ask()), `${state} ${label}`).toEqual({ status: 1, output: said });
  }
  // Not how Pi writes its pid, so not a live record of this session.
  space({ status: { state: "working" }, labels: { "bercail.review.session": session } });
  publish(`{"pid":${mine}.0,"session":"${session}","model":"${sol}","pin":null}`);
  expect(run(ask())).toEqual({ status: 1, output: working });
  expect([did(), signals()]).toEqual([[], ""]);
});

const unknownDesk =
  "error: cannot tell whether space s1 already has a review desk; check hc ls --label bercail.space=s1 before reopening the stack\n";

// setup rejects any other call, including run, kill and rm.
const listOnly = ({ dir, stub }: ReturnType<typeof setup>, listing: string, status = 0) =>
  stub("hc", `if [ "$1" = ls ]; then echo '${listing}'; exit ${status}; fi; echo "hc $*" >>"${dir}/calls"; exit 1`);

it("says why it has no desk", (ctx) => {
  const shell = setup(ctx);
  const { dir, run, stack } = shell;
  const { wt, space, ask, resumes } = inSpace(shell);
  const why = (tree?: string) => run(ask(tree)).output;
  resumes();
  space(undefined, undefined, []);
  expect(why("")).toBe(`error: no review worktree in ${stack}/stack.json; run review-pr <url> again\n`);
  expect(why(`${dir}/x`)).toBe(`error: no Herdr space on ${dir}/x; run bercail review-pr <url> again\n`);
  expect(why()).toBe("error: the review space has no shell to parent its desk\n");
  space();
  // A checkout that is gone still names its space. With two desks there, it takes neither.
  rmSync(wt, { recursive: true });
  symlinkSync(dir, join(dir, "link"));
  const two = JSON.stringify({ terminals: ["t8", "t9"].map((address) => ({ address, state: "live" })) });
  listOnly(shell, two);
  expect(run(ask(join(dir, "link/widgets.review-7")))).toEqual({
    status: 1,
    output: `Space s1 has ambiguous desks\n${unknownDesk}`,
  });
});

for (const [reason, listing, status] of [
  ["fails despite printing an empty list", '{"terminals":[]}', 1],
  ["omits a live desk's address", '{"terminals":[{"state":"live"}]}', 0],
  ["prints a malformed listing", '{"terminals":', 0],
] as const) {
  it(`leaves the review desk alone when hc ls ${reason}`, (ctx) => {
    const shell = setup(ctx);
    const { space, ask } = inSpace(shell);
    space();
    listOnly(shell, listing, status);
    expect(shell.run(ask())).toEqual({ status: 1, output: unknownDesk });
    expect(existsSync(join(shell.stack, "desk.json"))).toBe(false);
  });
}

for (const background of [false, true]) {
  it(`a Ctrl-C while the desk starts ${background ? "does not reach a background pass" : "ends its caller"}`, async (ctx) => {
    const shell = setup(ctx);
    const { dir, bash, start, stack, desk, publish, read } = shell;
    const { wt, space, did, resumes } = inSpace(shell);
    resumes();
    space();
    const pid = await desk();
    const asks = bash(`R_WT="${wt}"; session >"${dir}/after" 2>&1`);
    // Like bin/bercail, run in a fresh Bash. In a background subshell wait -f can spin after its child exits.
    const caller = start(background ? ["bash", "-c", 'trap : INT; "$@" & wait || wait', "caller", ...asks] : asks);
    await until(() => did().length);
    const ended = once(caller, "exit");
    process.kill(-caller.pid!, "SIGINT");
    if (background) {
      // hc logs the call before checking for a stale record. It writes env after that check.
      await until(() => existsSync(join(dir, "env")));
      publish(JSON.stringify({ pid, session, model: sol, pin: null }));
    }
    expect(await ended).toEqual([background ? 0 : 130, null]);
    expect([read(join(dir, "after")), did().length, locks(stack)]).toEqual([background ? `${session}\n` : "", 1, []]);
  });
}

for (const signal of ["SIGTERM", "SIGHUP"] as const) {
  it(`a ${signal} to a background pass ends the start of the desk and frees its lock`, async (ctx) => {
    const shell = setup(ctx);
    const { bash, start, stack } = shell;
    const { wt, space, did, resumes } = inSpace(shell);
    resumes();
    space();
    const caller = start(bash(`R_WT="${wt}"; { session; } & wait`));
    await until(() => did().length);
    expect(locks(stack)).toEqual(["desk-init.lock"]);
    process.kill(-caller.pid!, signal);
    // Left alone, it would wait a minute for the desk's Pi.
    await until(() => !locks(stack).length);
  });
}

it("a pass in the desk sends one request, saves the desk's answer and starts the summary", async (ctx) => {
  const shell = setup(ctx);
  const { dir, inbox, out, err, stack, card, stub, start, bash, desk, asked, saved, signals, read } = shell;
  const { reviewer, line } = atDesk(shell, await desk());
  stub("setsid", `echo "$*" >>"${dir}/spawned"`);
  // An earlier turn's files must neither end this one nor cancel it.
  for (const file of [out, `${out}.cancel`, err]) writeFileSync(file, settled);
  const child = start(bash(line));
  const { file, request } = await asked();
  expect(file).toMatch(/\/\d{19}-\d+\.json$/);
  const prompt = expect.stringMatching(`^Review the PR in pr-7/${sha}/ .* in pr-7/${sha}/source/ `);
  expect(request).toEqual({ prompt, out, pid: child.pid, reviewer });
  expect([existsSync(`${out}.cancel`), locks(stack), locks(card)]).toEqual([false, ["desk-pass.lock"], ["pass.lock"]]);
  expect(existsSync(join(card, "review.json"))).toBe(false);
  renameSync(file, join(stack, "taken"));
  writeFileSync(out, answer);
  await sleep(700);
  expect(child.exitCode).toBeNull();
  writeFileSync(out, answer + settled);
  expect(await once(child, "exit")).toEqual([0, null]);
  const summary = "1 decisions, 1 undocumented, 1 unmet, description thin, 0 questions";
  const { finished_at } = stopped;
  expect(saved()).toEqual({ session_id: session, summary, status: "ready", seconds: expect.any(Number), finished_at });
  expect(json(join(card, "review.json"))).toMatchObject({ pr: 7, head_sha: sha, session_id: session, ...reply });
  expect([read(err), readdirSync(inbox), locks(stack), locks(card), signals()]).toEqual(["", [], [], [], ""]);
  expect(read(join(dir, "spawned"))).toBe(`-f /x/bercail review-pr summarize --stack ${stack}\n`);
});

for (const [who, signal, status] of [
  [1, "SIGINT", 130],
  [1, "SIGTERM", 143],
  [-1, "SIGTERM", 143],
  [-1, "SIGHUP", 129],
] as const) {
  it.for([false, true])(
    `a desk pass ended by ${signal} to ${who < 0 ? "its group" : "it alone"} leaves no request, lock or card (the desk took it: %s)`,
    async (taken, ctx) => {
      const shell = setup(ctx);
      const { inbox, out, stack, card, start, bash, desk, asked, saved, signals } = shell;
      const live = await desk();
      const child = start(bash(atDesk(shell, live).line));
      const { file } = await asked();
      if (taken) renameSync(file, join(stack, "taken"));
      const ended = once(child, "exit");
      process.kill(who * child.pid!, signal);
      expect(await ended).toEqual([status, null]);
      // review.ts ends a turn it took when it sees the cancel file, and removes it.
      expect([readdirSync(inbox), existsSync(`${out}.cancel`)]).toEqual([[], taken]);
      expect([saved(), existsSync(join(card, "review.json"))]).toEqual([stopped, false]);
      expect([locks(stack), locks(card), alive(live), signals()]).toEqual([[], [], true, ""]);
    },
  );
}

it("in the background of a script a pass outlasts a Ctrl-C and a pause, and a blocked one starts no summary", async (ctx) => {
  const shell = setup(ctx);
  const { dir, out, start, bash, desk, asked, read, saved } = shell;
  const { line } = atDesk(shell, await desk());
  // A shell of its own, as bercail is: in a subshell of this one a pause ends no wait.
  const script = `{ "$@"; echo "ended $?" >"${dir}/status"; } & trap : INT; wait || wait`;
  const caller = start(["bash", "-c", script, "script", ...bash(line)]);
  const { request } = await asked();
  const ended = once(caller, "exit");
  process.kill(-caller.pid!, "SIGINT");
  process.kill(request.pid, "SIGSTOP");
  await sleep(300);
  process.kill(request.pid, "SIGCONT");
  writeFileSync(out, answers({ blocked: "no diff" }) + settled);
  expect([await ended, read(join(dir, "status"))]).toEqual([[0, null], "ended 0\n"]);
  expect(saved().status).toBe("blocked");
});

it("a background run accepts closed stdin and reports usage with closed stdout", (ctx) => {
  const { stack, run } = setup(ctx);
  const file = join(stack, "stack.json");
  const prs = [7, 8].map((number) => ({ ...pr, number, thin: ["empty_body"] }));
  writeJson(file, { ...json(file), prs });
  const background = (args: string) =>
    run(["bash", "-c", `"$ROOT/bin/bercail" review-pr run ${args} & wait "$!"`, "caller", stack]);
  expect(background('--stack "$1" 0<&-')).toEqual({ status: 0, output: '{"prs":[]}\n' });
  expect(background("--bogus 1>&-")).toEqual({ status: 2, output: "error: unknown argument: --bogus\n" });
});

const stackJob = async (ctx: TestContext) => {
  const { dir, card, out, stack, stub, start, read, run, need } = setup(ctx);
  need(ctx, "pkill");
  // A stack of one takes the foreground path. Leave just #7 eligible for a pass.
  const file = join(stack, "stack.json");
  writeJson(file, { ...json(file), prs: [pr, { ...pr, number: 8, thin: ["empty_body"] }] });
  stub("pi", 'echo "$$"; exec sleep 60');
  // start gives Bash a private session. Keep it waiting outside the job's group:
  // the kernel ignores TSTP in an orphaned group, and a plain wait ends on a stop.
  const job = `set -m; "$ROOT/bin/bercail" review-pr run --stack "$1" & echo $! >job; wait -f "$!"`;
  const shell = start(["bash", "-c", job, "shell", stack]);
  expect(shell.pid).toBeGreaterThan(1);
  onTestFinished(() => {
    // A broken pass can escape the job's group, but not this test's session.
    const { status, output } = run(["pkill", "-KILL", "-s", String(shell.pid)]);
    expect([0, 1], output).toContain(status);
  });
  await until(() => read(out).includes("\n"));
  const caller = Number(read(join(dir, "job")));
  expect(caller).toBeGreaterThan(1);
  expect(read(`/proc/${caller}/stat`)).toContain(` ${shell.pid} ${caller} ${shell.pid} `);
  const pass = Number(readlinkSync(join(card, "pass.lock")));
  const pi = Number(read(out));
  const state = (pid: number) => {
    try {
      const code = /^State:\s+(\w)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))![1];
      return code === "Z" ? "gone" : code === "T" ? "paused" : "running";
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      return "gone";
    }
  };
  const states = () => ({ caller: state(caller), pass: state(pass), pi: state(pi) });
  expect(states()).toEqual({ caller: "running", pass: "running", pi: "running" });
  return { states, signal: (sig: NodeJS.Signals) => process.kill(-caller, sig) };
};

it("Ctrl-Z pauses a stack run, its pass and Pi together until CONT", async (ctx) => {
  const { states, signal } = await stackJob(ctx);
  signal("SIGTSTP");
  await expect.poll(states).toEqual({ caller: "paused", pass: "paused", pi: "paused" });
  signal("SIGCONT");
  await expect.poll(states).toEqual({ caller: "running", pass: "running", pi: "running" });
});

it.for(["running", "paused"])("killing a %s stack run's group leaves no live pass or Pi", async (from, ctx) => {
  const { states, signal } = await stackJob(ctx);
  if (from === "paused") {
    signal("SIGTSTP");
    await expect.poll(states).toEqual({ caller: "paused", pass: "paused", pi: "paused" });
  }
  signal("SIGKILL");
  await expect.poll(states).toEqual({ caller: "gone", pass: "gone", pi: "gone" });
});

it("Ctrl-C ends a stack run but not its background pass or Pi", async (ctx) => {
  const { states, signal } = await stackJob(ctx);
  signal("SIGINT");
  await expect.poll(states).toEqual({ caller: "gone", pass: "running", pi: "running" });
});

it("a background pass leaves its nohup summary running after success without setsid", async (ctx) => {
  const shell = setup(ctx);
  const { dir, env, run, desk, start, bash, stub, asked, out, read, stack } = shell;
  const { line } = atDesk(shell, await desk());
  const tools = "bash sh jq git env cat dirname basename sleep nohup readlink grep sort sed";
  const only = join(dir, "only");
  expect(run(["bash", "-c", `. "$ROOT/tests/tool_path.sh" && tool_path "${only}" ${tools}`]).status).toBe(0);
  renameSync(join(dir, "bin/setsid"), join(dir, "unused"));
  env.PATH = `${dir}/bin:${only}`;
  stub("bercail", `while [ -d "${dir}" ] && [ ! -e "${dir}/go" ]; do sleep 0.05; done; echo "$*"`);
  const pass = bash(`BERCAIL_SELF="${dir}/bin/bercail"; ${line}`);
  const caller = start(["bash", "-c", '"$@" & wait "$!"', "caller", ...pass]);
  const ended = once(caller, "exit");
  const { file } = await asked();
  renameSync(file, join(stack, "taken"));
  writeFileSync(out, answer + settled);
  expect(await ended).toEqual([0, null]);
  writeFileSync(join(dir, "go"), "");
  await expect.poll(() => read(join(stack, "summary.log"))).toBe(`review-pr summarize --stack ${stack}\n`);
});

it("a TERM the moment a background pass started ends its Pi too", async (ctx) => {
  const { dir, env, stub, start, bash, pass, read } = setup(ctx);
  env.BASH_ENV = join(dir, "slow");
  // A shell that is slow to go on once it has forked.
  writeFileSync(env.BASH_ENV, `trap() { [[ -z "\${!:-}" ]] || sleep 5; builtin trap "$@"; }\n`);
  stub("pi", `echo "$$" >"${dir}/pi"; exec sleep 60`);
  const script = `"$@" & echo $! >"${dir}/job"; wait $!; echo $? >"${dir}/status"`;
  const caller = start(["bash", "-c", script, "caller", ...bash(pass)]);
  await until(() => read(join(dir, "pi")));
  process.kill(Number(read(join(dir, "job"))), "SIGTERM");
  await once(caller, "exit");
  expect([read(join(dir, "status")), alive(Number(read(join(dir, "pi"))))]).toEqual(["143\n", false]);
});

it("run takes the last word on a flag, and a head only beside a PR", (ctx) => {
  const { dir, stub, card, run, bash } = setup(ctx);
  writeFileSync(join(dir, "answer"), answer);
  stub("pi", `cat "${dir}/answer"`);
  const ask = (words: string) => run(bash(`_review_take_over run ${words}`));
  const usage = (output: string) => ({ status: 2, output: `${output}\n` });
  expect(ask('7x --stack "$R_STACK"')).toEqual(
    usage(
      'bercail review-pr: Invalid value for argument <pr>: "7x". Expected: a PR number; run bercail review-pr --help',
    ),
  );
  expect(ask('7 --stack "$R_STACK" --head')).toEqual(usage("error: --head needs a value"));
  expect(ask('-- 7 --stack "$R_STACK"')).toEqual(usage("error: unknown argument: --"));
  expect(ask('9 --stack "$R_STACK"').output).toMatch(/^error: PR #9 is not in the stack/);
  // One PR in the stack: that one, at its head.
  expect(ask('--stack /none --head other --stack "$R_STACK"').status).toBe(0);
  expect(json(join(card, "run.json")).status).toBe("ready");
});

it("a desk that is replaced ends the pass, and neither desk is signaled", async (ctx) => {
  const shell = setup(ctx);
  const { inbox, out, err, start, bash, run, publish, desk, asked, saved, signals, read } = shell;
  const [first, second] = [await desk(), await desk("other")];
  const { line, reviewer } = atDesk(shell, first);
  const child = start(bash(line));
  await asked();
  publish(JSON.stringify({ ...reviewer, pid: second }));
  expect(await once(child, "exit")).toEqual([1, null]);
  const why = "the review desk exited before the turn finished";
  expect([read(err), saved().reason]).toEqual([`${why}\n`, `pi exited 1: ${why}`]);
  expect([readdirSync(inbox), existsSync(`${out}.cancel`), signals()]).toEqual([[], false, ""]);
  expect([alive(first), alive(second)]).toEqual([true, true]);
  // The new desk is not on this session: nothing is asked of it, and the last result stays.
  const last = saved();
  publish(JSON.stringify({ ...reviewer, session: "other" }));
  expect(run(bash(line))).toEqual({ status: 1, output: refusal });
  expect([saved(), readdirSync(inbox)]).toEqual([last, []]);
});

it("asks nothing of a desk that changed while the pass waited for it", async (ctx) => {
  const shell = setup(ctx);
  const { dir, stack, inbox, stub, run, bash, desk, saved, read, err } = shell;
  const { line, reviewer } = atDesk(shell, await desk());
  // Another pass has the desk, and lets go a while after this one looked it up.
  symlinkSync(String(process.pid), join(stack, "desk-pass.lock"));
  writeJson(join(dir, "changed"), { ...reviewer, pin: sol });
  const later = `(sleep 1.5; cp "${dir}/changed" "${stack}/desk/pi.json"; rm "${stack}/desk-pass.lock") >/dev/null 2>&1 &`;
  stub("hc", `case "$1" in ls) cat "${dir}/desks.json" ;; get) cat "${dir}/facts.json"; ${later} ;; esac`);
  expect(run(bash(line)).status).toBe(1);
  expect([read(err), saved().status, readdirSync(inbox)]).toEqual([refusal, "failed", []]);
});

it("a pass waits for a gather, and a headless one starts no summary", async (ctx) => {
  const { dir, stub, stack, card, start, bash, pass, saved, read } = setup(ctx);
  writeFileSync(join(dir, "answer"), answer);
  stub("pi", `cat "${dir}/answer"`);
  const gather = join(stack, "context.lock");
  symlinkSync(String(process.pid), gather);
  const child = start(bash(pass));
  // Long enough for its first try at the lock.
  await sleep(1000);
  expect(child.exitCode).toBeNull();
  rmSync(gather);
  expect(await once(child, "exit")).toEqual([0, null]);
  expect(saved().status).toBe("ready");
  // With its decimal, a whole number of seconds included.
  expect(read(join(card, "run.json"))).toMatch(/"seconds": \d+\.\d,/);
});

it("a pass of a head the stack has moved on from fails, and drops that head's card", (ctx) => {
  const { stack, card, run, bash, pass, saved } = setup(ctx);
  writeJson(join(stack, "stack.json"), {
    ...json(join(stack, "stack.json")),
    prs: [{ ...pr, head_sha: "b".repeat(40) }],
  });
  expect(run(bash(pass)).status).toBe(1);
  const heads = `queued head ${sha.slice(0, 7)} is not the gathered head bbbbbbb`;
  expect(saved().reason).toBe(`${heads} in stack.json; run review-pr again`);
  expect([existsSync(join(card, "review.json")), locks(card)]).toEqual([false, []]);
});

it("a headless turn is Pi in the stack dir, on the plan, and its failure is the pass's", async (ctx) => {
  const { env, stub, stack, card, out, err, run, bash, pass, saved, read } = setup(ctx);
  Object.assign(env, { ANTHROPIC_API_KEY: "key", ANTHROPIC_BASE_URL: "url", ANTHROPIC_AUTH_TOKEN: "token" });
  stub(
    "pi",
    `pwd; printf '[%s]' "$@"; env | grep -E '^(ANTHROPIC_|BERCAIL_(ROOT|GPT)|PWD=)' | sort; echo why >&2; exit 3`,
  );
  expect(run(bash(pass)).status).toBe(1);
  const argv = ["--model", `${sol}:high`, "--no-extensions", "-e", "a file\n.ts", "-p", "--mode", "json"];
  const said = `${stack}\n${[...argv, "--session-dir", `${stack}/sessions`, "--"].map((arg) => `[${arg}]`).join("")}`;
  expect(read(out).startsWith(`${said}[Review the PR in pr-7/${sha}/ `)).toBe(true);
  expect(read(out).endsWith(`block.]BERCAIL_GPT_SEAT=judge\nPWD=${stack}\n`)).toBe(true);
  expect([read(err), saved().reason]).toEqual(["why\n", "pi exited 3: why"]);
  expect([existsSync(join(card, "review.json")), locks(stack), locks(card)]).toEqual([false, [], []]);
});

for (const [who, signal, status] of [
  [1, "SIGTERM", 143],
  [-1, "SIGTERM", 143],
  [-1, "SIGINT", 130],
] as const) {
  it(`a headless pass ended by ${signal} to ${who < 0 ? "its group" : "it alone"} leaves no Pi`, async (ctx) => {
    const { stub, out, start, bash, pass, saved, read } = setup(ctx);
    stub("pi", 'echo "$$"; exec sleep 60');
    const child = start(bash(pass));
    await until(() => read(out).includes("\n"));
    const ended = once(child, "exit");
    process.kill(who * child.pid!, signal);
    expect([await ended, saved()]).toEqual([[status, null], stopped]);
    expect(alive(Number(read(out)))).toBe(false);
  });
}

// A re-review's shell line, with a stand-in for the bercail that gathers and selects: it says
// what it got, then does what the case says.
const again = (shell: ReturnType<typeof setup>, gather: string, select = "true") => {
  const { dir, card, stub, read } = shell;
  const source = join(dir, "a checkout");
  mkdirSync(source);
  writeFileSync(join(dir, "answer"), answer);
  stub("pi", `echo "pass $(basename "$PWD")" >>"${dir}/steps"; cat "${dir}/answer"`);
  const does = `case "$2" in select) ${select} ;; *) ${gather} ;; esac`;
  stub("a bercail", `echo "$*|$PWD|$BERCAIL_ROOT" >>"${dir}/steps"; echo "said by $2"; ${does}`);
  // The URL is the root PR's, not that of the PR it reviews.
  const line = (url = "a url", from = source) => {
    const saved = json(join(shell.stack, "stack.json"));
    writeJson(join(shell.stack, "stack.json"), {
      ...saved,
      root: 5,
      source: from,
      prs: [{ ...pr, number: 5, url }, pr],
    });
    return `BERCAIL_SELF="${dir}/bin/a bercail"; _review_take_over rereview 7 --stack "$R_STACK" 2>"${dir}/said"`;
  };
  const steps = () => read(join(dir, "steps")).split("\n").filter(Boolean);
  const said = () => read(join(dir, "said"));
  const gathers = `review-pr a url --no-run|${source}|`;
  const selects = `review-pr select 7 --stack ${shell.stack}|${dir}|`;
  return { source, line, steps, said, gathers, selects, untouched: () => readdirSync(card).join() === "review.json" };
};

it("a re-review gathers, puts the worktree back on its PR, then runs the pass of the head it gathered", (ctx) => {
  const shell = setup(ctx);
  const { dir, stack, run, bash } = shell;
  const head = "b".repeat(40);
  mkdirSync(join(stack, "pr-7", head));
  const gathered = { ...json(join(stack, "stack.json")), worktree: dir, prs: [{ ...pr, head_sha: head }] };
  writeJson(join(dir, "gathered"), gathered);
  const { line, steps, said, gathers, selects, untouched } = again(shell, `cp "${dir}/gathered" "${stack}/stack.json"`);
  const { status, output } = run(bash(line()));
  expect([status, JSON.parse(output)]).toEqual([0, json(join(stack, "pr-7", head, "run.json"))]);
  expect(steps()).toEqual([gathers, selects, "pass stack 7"]);
  // Only the pass's result is on stdout.
  expect([said(), untouched()]).toEqual(["said by a url\nsaid by select\n", true]);
});

it("a re-review that cannot gather, select or reach its desk runs no pass, and says which", async (ctx) => {
  const shell = setup(ctx);
  const { stack, run, bash, publish, desk, env } = shell;
  const { source, line, steps, said, gathers, selects, untouched } = again(
    shell,
    '[ -z "$NO_GATHER" ]',
    '[ -z "$NO_SELECT" ]',
  );
  const why = () => said().split("\n").at(-2);
  for (const lacks of [line(""), line("a url", "")]) {
    expect([run(bash(lacks)).status, steps()]).toEqual([1, []]);
    expect(why()).toBe(`error: missing source or root URL in ${stack}/stack.json; run review-pr <url> again`);
  }
  renameSync(source, `${source}.old`);
  expect([run(bash(line())).status, why()]).toEqual([
    1,
    `error: could not gather the stack again: no folder ${source}`,
  ]);
  renameSync(`${source}.old`, source);
  // Their own last line stays last: the Stack tab shows no other.
  env.NO_GATHER = "1";
  expect([run(bash(line())).status, steps(), why()]).toEqual([1, [gathers], "said by a url"]);
  env.NO_GATHER = "";
  env.NO_SELECT = "1";
  expect([run(bash(line())).status, steps()]).toEqual([1, [gathers, gathers, selects]]);
  expect(why()).toBe("said by select");
  // The desk comes first: a gather takes a while.
  const { reviewer } = atDesk(shell, await desk());
  publish(JSON.stringify({ ...reviewer, session: "other" }));
  expect([run(bash(line())).status, steps().length, said()]).toEqual([1, 3, refusal]);
  expect(untouched()).toBe(true);
});

for (const [signal, status] of [
  ["SIGINT", 130],
  ["SIGHUP", 129],
] as const) {
  it(`a ${signal} while a re-review gathers ends it there`, async (ctx) => {
    const shell = setup(ctx);
    const { start, bash } = shell;
    const { line, steps, said, gathers, untouched } = again(shell, "trap 'exit 1' INT HUP; sleep 60 & wait");
    const child = start(bash(line()));
    await until(() => said().includes("a url"));
    const ended = once(child, "exit");
    process.kill(-child.pid!, signal);
    expect(await ended).toEqual([status, null]);
    expect([steps(), said(), untouched()]).toEqual([[gathers], "said by a url\n", true]);
  });
}
