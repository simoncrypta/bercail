// What review-pr's reviewer runs as (src/reviewDesk.ts), the desk that has its session
// (src/reviewSession.ts) and its turns (src/reviewTurn.ts, and headless in Bash),
// through lib/review-desk.sh as the passes and the summary ask. The desk's Pi is a
// stand-in that logs each signal, and so are hc, the Herdr app, Pi, gh, origin and gt:
// no case may call one it does not replace.
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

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
  const { dir, home, stub, run, start, needCompiled } = shell;
  needCompiled(ctx);
  for (const cli of ["hc", "herdr-app", "gh", "origin", "gt", "pi"])
    stub(cli, `echo "${cli} $*" >>"${dir}/calls"; exit 1`);
  const profile = join(home, ".local/share/bercail/pi");
  const stack = join(dir, "stack 7");
  const [inbox, out, err] = [join(stack, "desk/inbox"), join(stack, "pass.jsonl"), join(stack, "pass.err")];
  for (const path of [profile, inbox]) mkdirSync(path, { recursive: true });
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
    `set -euo pipefail; source "$ROOT/lib/common.sh"; source "$ROOT/lib/review-desk.sh"; R_STACK="$1"; ${line}`,
    "review",
    stack,
    session,
    out,
    err,
  ];
  // A desk's Pi: it logs every signal it gets, and outlives them.
  const desk = async (name = "up") => {
    const traps = ["TERM", "INT", "HUP", "USR1"].map((s) => `trap 'echo ${s} >>"${dir}/signals"' ${s}`).join("; ");
    const child = start(["bash", "-c", `${traps}; echo up >"${dir}/${name}"; while :; do sleep 0.05; done`]);
    await until(() => read(join(dir, name)));
    return child.pid!;
  };
  const signals = () => read(join(dir, "signals"));
  const turn = (where: "desk" | "headless") =>
    start(bash(`_review_turn "$3" "$4" "a prompt" ${where === "desk" ? '"$2"' : ""}`));
  const asked = async () => {
    await until(() => readdirSync(inbox).some((name) => name.endsWith(".json")));
    const file = join(inbox, readdirSync(inbox)[0]!);
    return { file, request: JSON.parse(read(file)) };
  };
  onTestFinished(() => expect(read(join(dir, "calls"))).toBe(""));
  return { ...shell, stack, inbox, out, err, read, turn, asked, profile, run, bash, deploy, publish, desk, signals };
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
  stub("herdr-app", `[ "$1" = ls ] && cat "${dir}/spaces.json"`);
  const guarded = `[ -L "${stack}/desk-init.lock" ] && [ ! -e "${stack}/desk/pi.json" ] || echo unguarded >>"${dir}/calls"`;
  const starts = `${guarded}; env | grep -E '^(TERM|COLORTERM|BERCAIL_ROOT)=' | sort >"${dir}/env"; for id; do :; done
    ! grep -q pid "${dir}/pi.json" || sed "s/SESSION/$id/" "${dir}/pi.json" >"${stack}/desk/pi.json"`;
  const answers = `ls) cat "${dir}/desks.json" ;; get) cat "${dir}/facts.json" ;; run) ${starts} ;;`;
  stub("hc", `{ printf '%s|' "$@"; echo; } >>"${dir}/hc-calls"; case "$1" in ${answers} esac`);
  // What hc was asked to do, but for the lookups.
  const did = () => read(join(dir, "hc-calls")).match(/^(kill|rm|run)\|[^]*?\|$/gm) ?? [];
  const resumes = () => writeFileSync(join(stack, "desk.json"), JSON.stringify({ session_id: session }));
  const ask = (tree = wt) => bash(`R_WT="${tree}"; _review_desk_session`);
  return { wt, space, did, ask, resumes };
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

it("takes the reviewer's argv as bercail update deployed it, and says what is wrong with one it cannot use", (ctx) => {
  const { home, profile, run, bash, deploy } = setup(ctx);
  const argv = () => run(bash(`_review_pi_argv; printf '[%s]' "\${R_PI[@]}"`));
  expect(argv()).toEqual({ status: 0, output: `[pi][--model][${sol}:high][--no-extensions][-e][a file\n.ts]` });
  rmSync(join(profile, "review.json"));
  const missing = `review-pr needs bstack's Pi profile (${join(profile, "review.json")}); run bercail update`;
  expect(argv()).toEqual({ status: 1, output: `error: ${missing}\n` });
  deploy([]);
  expect(argv()).toEqual({ status: 1, output: "error: invalid reviewer profile; run bercail reconfigure\n" });
  mkdirSync(join(home, ".config/bercail"), { recursive: true });
  writeFileSync(join(home, ".config/bercail/config.toml"), "[bstack]\ngpt_only = true\n");
  expect(argv()).toEqual({ status: 1, output: "GPT-only profile is not ready; run bercail reconfigure\n" });
});

it("checks the profile with the pi-log.sh of its own lib, not of the one an update puts there", (ctx) => {
  const { dir, run, bash } = setup(ctx);
  mkdirSync(join(dir, "lib-old"));
  copyFileSync(join(ROOT, "lib/review-desk.sh"), join(dir, "lib-old/review-desk.sh"));
  writeFileSync(join(dir, "lib-old/pi-log.sh"), "pi_profile_ready() { echo mine >&2; return 1; }\n");
  const argv = bash("_review_pi_argv").map((word) =>
    word.replace("$ROOT/lib/review-desk.sh", `${dir}/lib-old/review-desk.sh`),
  );
  expect(run(argv)).toEqual({ status: 1, output: "mine\n" });
});

it("says nothing of a profile check that a Ctrl-C ended before bercail saw its own", (ctx) => {
  const { dir, run, bash } = setup(ctx);
  mkdirSync(join(dir, "lib"));
  copyFileSync(join(ROOT, "lib/review-desk.sh"), join(dir, "lib/review-desk.sh"));
  writeFileSync(join(dir, "lib/pi-log.sh"), "pi_profile_ready() { kill -INT $$; sleep 1; }\n");
  const argv = bash("_review_pi_argv").map((word) =>
    word.replace("$ROOT/lib/review-desk.sh", `${dir}/lib/review-desk.sh`),
  );
  expect(run(argv)).toEqual({ status: 1, output: "" });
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

it("says why it has no desk", (ctx) => {
  const shell = setup(ctx);
  const { dir, stub, run, stack } = shell;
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
  stub("hc", `[ "$1" = ls ] && echo '${two}' && exit; echo "no core for $1" >&2; exit 1`);
  const said = "Space s1 has ambiguous desks\nno core for run\n";
  expect(why(join(dir, "link/widgets.review-7"))).toBe(
    `${said}error: could not attach the review desk to ${session}\n`,
  );
});

// The gather and ui ask in an if, where an exit status alone would let them carry on.
for (const background of [false, true]) {
  it(`a Ctrl-C while the desk starts ${background ? "does not reach a background pass" : "ends its caller"}`, async (ctx) => {
    const shell = setup(ctx);
    const { dir, bash, start, stack, desk, publish, read } = shell;
    const { wt, space, did, resumes } = inSpace(shell);
    resumes();
    space();
    const pid = await desk();
    const asks = `if _review_desk_session; then echo ready; else echo went on; fi >"${dir}/after" 2>&1`;
    const caller = start(bash(`R_WT="${wt}"; ${background ? `{ ${asks}; } & trap : INT; wait || wait` : asks}`));
    await until(() => did().length);
    const ended = once(caller, "exit");
    process.kill(-caller.pid!, "SIGINT");
    if (background) {
      await sleep(300);
      publish(JSON.stringify({ pid, session, model: sol, pin: null }));
    }
    expect(await ended).toEqual(background ? [0, null] : [null, "SIGINT"]);
    expect([read(join(dir, "after")), did().length, locks(stack)]).toEqual([
      background ? `${session}\nready\n` : "",
      1,
      [],
    ]);
  });
}

for (const signal of ["SIGTERM", "SIGHUP"] as const) {
  it(`a ${signal} to a background pass ends the start of the desk and frees its lock`, async (ctx) => {
    const shell = setup(ctx);
    const { bash, start, stack } = shell;
    const { wt, space, did, resumes } = inSpace(shell);
    resumes();
    space();
    const caller = start(bash(`R_WT="${wt}"; { _review_desk_session; } & wait`));
    await until(() => did().length);
    expect(locks(stack)).toEqual(["desk-init.lock"]);
    process.kill(-caller.pid!, signal);
    // Left alone, it would wait a minute for the desk's Pi.
    await until(() => !locks(stack).length);
  });
}

it("a desk turn sends one request and ends with the desk's answer", async (ctx) => {
  const { inbox, out, err, stack, publish, desk, turn, asked, signals, read } = setup(ctx);
  const reviewer = { pid: await desk(), session, model: sol, pin: null };
  publish(JSON.stringify(reviewer));
  // An earlier turn's files must neither end this one nor cancel it.
  const settled = '{"type":"agent_settled","aborted":false}\n';
  for (const file of [out, `${out}.cancel`]) writeFileSync(file, settled);
  const child = turn("desk");
  const { file, request } = await asked();
  expect(file).toMatch(/\/\d{19}-\d+\.json$/);
  expect(request).toEqual({ prompt: "a prompt", out, pid: child.pid, reviewer });
  expect(existsSync(`${out}.cancel`)).toBe(false);
  renameSync(file, join(stack, "taken"));
  writeFileSync(out, '{"type":"message_end","message":"agent"}\n');
  await sleep(700);
  expect(child.exitCode).toBeNull();
  writeFileSync(out, settled);
  expect(await once(child, "exit")).toEqual([0, null]);
  expect([read(err), readdirSync(inbox), signals()]).toEqual(["", [], ""]);
  expect(existsSync(`${out}.cancel`)).toBe(false);
});

// A caller stops its job with TERM, and timeout(1) the whole group. A closed terminal
// sends HUP to the group: there the caller's own finish (lib/review.sh) ends the turn.
const caller = `source "$ROOT/lib/review.sh"; R_DIR="$R_STACK"; trap _review_run_finish EXIT
  _review_turn "$3" "$4" "a prompt" "$2" & R_CHILD=$!; wait "$R_CHILD"`;
const stops = [
  ["stopped", 1, "SIGTERM"],
  ["timed out with its group", -1, "SIGTERM"],
  ["whose terminal closed", -1, "SIGHUP"],
] as const;
for (const [how, who, signal] of stops) {
  it.for([false, true])(
    `a desk turn ${how} leaves no process or request (the desk took it: %s)`,
    async (taken, ctx) => {
      const { inbox, out, stack, start, bash, publish, desk, turn, asked, signals } = setup(ctx);
      const live = await desk();
      publish(JSON.stringify({ pid: live, session, model: sol, pin: null }));
      const child = signal === "SIGHUP" ? start(bash(caller)) : turn("desk");
      const { file, request } = await asked();
      if (taken) renameSync(file, join(stack, "taken"));
      process.kill(who * child.pid!, signal);
      const [code] = await once(child, "exit");
      // review.ts ends a turn it took when it sees the cancel file, and removes it.
      expect([readdirSync(inbox), existsSync(`${out}.cancel`)]).toEqual([[], taken]);
      expect([alive(request.pid), alive(live), signals()]).toEqual([false, true, ""]);
      expect(code).toBe(signal === "SIGHUP" ? null : 130);
    },
  );
}

it("a Ctrl-C or a closed terminal that reaches only the turn does not end it: that is its caller's to do", async (ctx) => {
  const { inbox, out, publish, desk, turn, asked } = setup(ctx);
  publish(JSON.stringify({ pid: await desk(), session, model: sol, pin: null }));
  const child = turn("desk");
  const { file } = await asked();
  for (const signal of ["SIGINT", "SIGHUP"] as const) child.kill(signal);
  await sleep(700);
  expect([child.exitCode, child.signalCode, existsSync(file)]).toEqual([null, null, true]);
  child.kill("SIGTERM");
  expect(await once(child, "exit")).toEqual([130, null]);
  expect([readdirSync(inbox), existsSync(`${out}.cancel`)]).toEqual([[], false]);
});

it("a desk that is replaced ends the turn, and neither desk is signaled", async (ctx) => {
  const { inbox, out, err, publish, desk, turn, asked, signals, read } = setup(ctx);
  const [first, second] = [await desk(), await desk("other")];
  const record = { pid: first, session, model: sol, pin: null };
  publish(JSON.stringify(record));
  const child = turn("desk");
  await asked();
  publish(JSON.stringify({ ...record, pid: second }));
  expect(await once(child, "exit")).toEqual([1, null]);
  expect(read(err)).toBe("the review desk exited before the turn finished\n");
  expect([readdirSync(inbox), existsSync(`${out}.cancel`), signals()]).toEqual([[], false, ""]);
  expect([alive(first), alive(second)]).toEqual([true, true]);
  // The new desk is not on this session: nothing is asked of it.
  publish(JSON.stringify({ ...record, session: "other" }));
  expect(await once(turn("desk"), "exit")).toEqual([1, null]);
  expect([read(err), readdirSync(inbox)]).toEqual([refusal, []]);
});

it("a headless turn is Pi in the stack dir, on the plan and with its own exit status", async (ctx) => {
  const { env, stub, stack, out, err, turn, read } = setup(ctx);
  Object.assign(env, { ANTHROPIC_API_KEY: "key", ANTHROPIC_BASE_URL: "url", ANTHROPIC_AUTH_TOKEN: "token" });
  stub(
    "pi",
    `pwd; printf '[%s]' "$@"; env | grep -E '^(ANTHROPIC_|BERCAIL_(ROOT|GPT)|PWD=)' | sort; echo why >&2; exit 3`,
  );
  expect(await once(turn("headless"), "exit")).toEqual([3, null]);
  const argv = ["--model", `${sol}:high`, "--no-extensions", "-e", "a file\n.ts", "-p", "--mode", "json"];
  const rest = ["--session-dir", `${stack}/sessions`, "--", "a prompt"];
  const said = `${stack}\n${[...argv, ...rest].map((arg) => `[${arg}]`).join("")}BERCAIL_GPT_SEAT=judge\nPWD=${stack}\n`;
  expect([read(out), read(err)]).toEqual([said, "why\n"]);
});

for (const [who, signal] of [
  [1, "SIGTERM"],
  [-1, "SIGTERM"],
  [1, "SIGKILL"],
] as const) {
  it(`a headless turn ended by ${signal} to ${who < 0 ? "its group" : "the job"} leaves no Pi`, async (ctx) => {
    const { stub, out, turn, read } = setup(ctx);
    stub("pi", 'echo "$$"; exec sleep 60');
    const child = turn("headless");
    await until(() => read(out).includes("\n"));
    // Pi took the job's place, so what ends the job ends Pi.
    expect(Number(read(out))).toBe(child.pid);
    process.kill(who * child.pid!, signal);
    expect(await once(child, "exit")).toEqual([null, signal]);
    expect(alive(child.pid!)).toBe(false);
  });
}
