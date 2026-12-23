// What review-pr's reviewer runs as (src/reviewDesk.ts), through lib/review-desk.sh as
// the passes, the summary and the desk's start ask. The desk's Pi is a stand-in that
// logs each signal, and so are hc, Pi, gh, origin and gt: no case may call one.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished, type TestContext } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

const session = "11111111-2222-4333-8444-555555555555";
const sol = "openai/gpt-6.2-sol";
const gptOnly = `gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=${sol}#high\n`;
const refusal =
  "error: cannot verify the review desk model and pin; let it finish, /quit Pi there and reopen the stack\n";

const setup = (ctx: TestContext) => {
  const shell = isolate();
  const { dir, home, stub, run, start, needCompiled } = shell;
  needCompiled(ctx);
  for (const cli of ["hc", "gh", "origin", "gt", "pi"]) stub(cli, `echo "${cli} $*" >>"${dir}/calls"; exit 1`);
  const profile = join(home, ".local/share/bercail/pi");
  const stack = join(dir, "stack 7");
  for (const path of [profile, join(stack, "desk")]) mkdirSync(path, { recursive: true });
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
  ];
  // A desk's Pi: it logs every signal it gets, and outlives them.
  const desk = async () => {
    const traps = ["TERM", "INT", "HUP", "USR1"].map((s) => `trap 'echo ${s} >>"${dir}/signals"' ${s}`).join("; ");
    const child = start(["bash", "-c", `${traps}; echo up >"${dir}/up"; while :; do sleep 0.05; done`]);
    for (let i = 0; i < 400 && !read(join(dir, "up")); i++) await sleep(25);
    return child.pid!;
  };
  const signals = () => read(join(dir, "signals"));
  onTestFinished(() => expect(read(join(dir, "calls"))).toBe(""));
  return { dir, home, profile, run, bash, deploy, publish, desk, signals };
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

it("trusts a desk only while its Pi runs this session on the deployed model and pin", async (ctx) => {
  const { run, bash, deploy, publish, desk, signals } = setup(ctx);
  const live = { pid: await desk(), session, model: sol, pin: null as string | null };
  const verdict = (record: object, written = JSON.stringify(record)) => {
    publish(written);
    return run(bash('_review_desk_identity "$2"')).output;
  };
  // As it wrote it, for review.ts to compare with itself.
  expect(verdict(live)).toBe(`${JSON.stringify(live)}\n`);
  const { pin: _, ...unpinned } = live;
  const wrong = [
    unpinned,
    { ...live, pin: sol },
    { ...live, model: "openai/gpt-6.3-astra" },
    { ...live, session: "other" },
  ];
  // 0 and below would name a process group; the last pid is no one's.
  const pids = [0, -live.pid, 1.5, `${live.pid}`, 2 ** 22 + 1].map((pid) => ({ ...live, pid }));
  for (const record of [...wrong, ...pids]) expect(verdict(record), JSON.stringify(record)).toBe(refusal);
  expect(verdict(live, JSON.stringify(live).replace(`${live.pid}`, `${live.pid}.0`))).toBe(refusal);
  deploy(["pi", "--model", `${sol}:high`], gptOnly);
  expect([verdict(live), verdict({ ...live, pin: sol })]).toEqual([
    refusal,
    `${JSON.stringify({ ...live, pin: sol })}\n`,
  ]);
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
  expect(verdict(live)).toContain(sol);
  deploy(["pi", "--model", ":high"]);
  expect(verdict(live)).toBe("error: empty reviewer model; run bercail reconfigure\n");
  deploy(["pi", "--no-extensions", "-e", "x"]);
  expect(verdict(live)).toBe("error: invalid reviewer profile; run bercail reconfigure\n");
  // A mixed profile with no judge lets Pi choose.
  deploy(["pi", "-e", "x"]);
  expect(verdict({ ...live, model: "local/any" })).toContain("local/any");
  for (const model of ["", "local", "local/a\nb"]) expect(verdict({ ...live, model }), model).toBe(refusal);
  expect(signals()).toBe("");
});
