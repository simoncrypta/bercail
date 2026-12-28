// bercail review-pr run with no PR named (src/reviewRun.ts), through lib/review.sh. Each
// pass is a stand-in for the bercail it starts, which says when it starts and ends. The
// Herdr app is down unless a case says so, and no case may call hc, Pi, gh, gt or origin.
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished, type TestContext } from "vite-plus/test";
import { isolate, ROOT, writeJson } from "./shell.ts";

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

// A pass that works until the test says go.
const held = (dir: string) => `while [ -d "${dir}" ] && [ ! -e "${dir}/go" ]; do sleep 0.05; done`;

const setup = (ctx: TestContext) => {
  const shell = isolate();
  const { dir, env, stub, run, needCompiled } = shell;
  needCompiled(ctx);
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
  for (const cli of ["hc", "gh", "origin", "gt", "pi"]) stub(cli, `echo "${cli} $*" >>"${dir}/calls"; exit 1`);
  onTestFinished(() => expect(read("calls")).toBe(""));
  stub("herdr-app", "exit 1");
  const stack = join(dir, "stack 7");
  const sha = (n: number) => String(n).repeat(40);
  const card = (n: number) => join(stack, `pr-${n}`, sha(n));
  const row = (n: number, more = {}) => ({
    number: n,
    head_sha: sha(n),
    title: "T",
    author: "a",
    base: "main",
    head: "h",
    url: "u",
    thin: [],
    ...more,
  });
  const prs = (...rows: object[]) =>
    writeJson(join(stack, "stack.json"), { owner: "acme", repo: "widgets", worktree: dir, current: 1, prs: rows });
  for (const n of [1, 2, 3, 4]) mkdirSync(card(n), { recursive: true });
  prs(row(1), row(2), row(3));
  // PASS is what each prints and how it exits, with $3 its PR.
  const passes = (pass: string) => {
    const body = `echo "start $*" >>"${dir}/log"; ${pass}`;
    writeFileSync(join(dir, "a bercail"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  env.BERCAIL_SELF = join(dir, "a bercail");
  const script = `set -euo pipefail; source "$ROOT/lib/common.sh"; source "$ROOT/lib/review.sh"; cmd_review_pr run --stack "$1"`;
  const argv = ["bash", "-c", script, "review", stack];
  const log = () => read("log").split("\n").filter(Boolean).sort();
  const starts = (...numbers: number[]) =>
    numbers.map((n) => `start review-pr run ${n} --head ${sha(n)} --stack ${stack}`);
  const has = async (what: string, times: number) => {
    for (let i = 0; i < 400 && log().filter((line) => line.startsWith(what)).length < times; i++) await sleep(25);
    expect(log().filter((line) => line.startsWith(what))).toHaveLength(times);
  };
  return { ...shell, stack, card, row, prs, passes, argv, log, starts, has, all: () => run(argv) };
};

it("runs a pass for each PR that waits for one, all at once, and prints theirs in stack order", (ctx) => {
  const { dir, all, passes, row, prs, card, log, starts, env } = setup(ctx);
  prs(row(3), row(1), row(2, { thin: ["empty_body"] }), row(4));
  // The first waits for the last, prints more than a pipe holds, and has no input to read.
  passes(`[ "$(readlink /proc/self/fd/0)$BERCAIL_ROOT" = /dev/null ] || exit 1; echo lost >&2
    if [ "$3" = 3 ]; then
      i=0
      until grep -qx "end 4" "${dir}/log"; do
        [ -f "${dir}/log" ] && [ "$i" -lt 200 ] || exit 1
        sleep 0.05
        i=$((i+1))
      done
    fi
    echo "{\\"n\\": $3, \\"seconds\\": 2.0, \\"long\\": \\"$(head -c 100000 /dev/zero | tr '\\0' x)\\"}"; echo "end $3" >>"${dir}/log"`);
  const { status, output } = all();
  const said = JSON.parse(output);
  expect([status, said.map((one: { n: number; long: string }) => [one.n, one.long.length])]).toEqual([
    0,
    [
      [3, 1e5],
      [1, 1e5],
      [4, 1e5],
    ],
  ]);
  expect(output).toMatch(/^\[\n {2}\{\n {4}"n": 3,\n {4}"seconds": 2\.0,/);
  expect(log().filter((line) => line.startsWith("start"))).toEqual(starts(1, 3, 4));
  expect(readdirSync(env.TMPDIR!)).toEqual([]);
  // Nothing left to do: ready, running, or thin.
  for (const n of [3, 4]) writeJson(join(card(n), "run.json"), { status: "ready" });
  symlinkSync(String(process.pid), join(card(1), "pass.lock"));
  expect([all(), log()]).toEqual([{ status: 0, output: '{"prs":[]}\n' }, expect.arrayContaining(starts(1, 3, 4))]);
  expect(log().filter((line) => line.startsWith("start"))).toHaveLength(3);
});

it("fails when one of them does, with what the others printed", (ctx) => {
  const { all, passes } = setup(ctx);
  passes(`case "$3" in 1) echo '{"n":1}'; exit 1 ;; 2) exit 1 ;; *) echo '{"n":3}' ;; esac`);
  const { status, output } = all();
  expect([status, JSON.parse(output)]).toEqual([1, [{ n: 1 }, { n: 3 }]]);
});

it("starts none for a damaged stack, or while the review desk cannot take one", (ctx) => {
  const { all, passes, row, prs, stub, stack, home, env, log } = setup(ctx);
  env.BERCAIL_HERDR_LAYOUT = `${ROOT}/config/worktrunk/herdr-layout.sh`;
  passes("exit 0");
  prs(row(1), row(2, { thin: undefined }));
  const damaged = `error: could not select passes for ${stack}; check stack.json and retry\n`;
  expect(all()).toEqual({ status: 1, output: damaged });
  prs(row(1), row(2));
  stub("herdr-app", "exit 0");
  const profile = `${home}/.local/share/bercail/pi/review.json`;
  const desk = `error: review-pr needs bstack's Pi profile (${profile}); run bercail update\n`;
  expect(all()).toEqual({ status: 1, output: desk });
  expect(log()).toEqual([]);
});

it("starts them without a desk, and asks the app nothing, where bercail's Herdr helper is not installed", (ctx) => {
  const { dir, all, passes, stub, log, starts } = setup(ctx);
  stub("herdr-app", `echo "herdr-app $*" >>"${dir}/calls"`);
  passes("echo 1");
  expect([all(), log()]).toEqual([{ status: 0, output: "[\n  1,\n  1,\n  1\n]\n" }, starts(1, 2, 3)]);
});

it("ends at once on a Ctrl-C, and its passes go on", async (ctx) => {
  const { dir, start, argv, passes, has, env } = setup(ctx);
  passes(`${held(dir)}; echo '{}'; echo "end $3 $?" >>"${dir}/log"`);
  const child = start(argv);
  await has("start", 3);
  const ended = once(child, "exit");
  process.kill(-child.pid!, "SIGINT");
  expect(await ended).toEqual([null, "SIGINT"]);
  writeFileSync(join(dir, "go"), "");
  await has("end", 3);
  expect(readdirSync(env.TMPDIR!)).toEqual([]);
});

it("in the background of a script a Ctrl-C does not reach it, and a kill of the group ends its passes", async (ctx) => {
  const { dir, start, argv, passes, has, log } = setup(ctx);
  passes(`${held(dir)}; echo '{}'; echo "end $3" >>"${dir}/log"`);
  const caller = start(["bash", "-c", `"$@" >"${dir}/said" & trap : INT; wait || wait`, "caller", ...argv]);
  await has("start", 3);
  const ended = once(caller, "exit");
  process.kill(-caller.pid!, "SIGINT");
  await sleep(300);
  writeFileSync(join(dir, "go"), "");
  expect([await ended, JSON.parse(readFileSync(join(dir, "said"), "utf8"))]).toEqual([
    [0, null],
    [{}, {}, {}],
  ]);
  // These never end by themselves.
  passes(`echo "pid $$" >>"${dir}/log"; while [ -d "${dir}" ]; do sleep 0.05; done`);
  const killed = start(["bash", "-c", '"$@" & wait', "caller", ...argv]);
  await has("pid", 3);
  const pids = log().flatMap((line) => (line.startsWith("pid ") ? [Number(line.slice(4))] : []));
  process.kill(-killed.pid!, "SIGTERM");
  for (let i = 0; i < 400 && pids.some(alive); i++) await sleep(25);
  expect(pids.filter(alive)).toEqual([]);
});
