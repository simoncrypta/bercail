// The launcher and early refusals: none of these commands should reach a forge or run a pass.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

const cli = join(ROOT, "bin/bercail");
const review = [cli, "review-pr"];

function fixture(ctx: TestContext) {
  const shell = isolate();
  shell.need(ctx, "git", "jq");
  shell.needCompiled(ctx);
  const { dir, env, stub, run, home } = shell;
  const log = join(dir, "log");
  mkdirSync(log);
  env.LOG = log;
  for (const name of ["gh", "pi", "setsid", "tuicr"]) stub(name, `echo "$*" >>"$LOG/${name}"; exit 1`);
  // An installed layout with the app down makes run fall back to headless passes.
  env.BERCAIL_HERDR_LAYOUT = join(ROOT, "config/worktrunk/herdr-layout.sh");
  env.HERDR_APP_BIN = join(dir, "bin/herdr-app");
  stub("herdr-app", 'echo "$*" >>"$LOG/herdr"; exit 1');
  const profile = join(home, ".local/share/bercail/pi");
  const extension = join(profile, "extensions/review.ts");
  mkdirSync(join(profile, "extensions"), { recursive: true });
  writeFileSync(extension, "");
  const reviewer = ["pi", "--model", "fake/model", "-e", extension, "--tools", "read,grep,find,ls"];
  writeJson(join(profile, "review.json"), reviewer);
  const reviews = join(env.XDG_STATE_HOME!, "bercail/reviews/github.com/acme/widgets");
  const stack = join(reviews, "stack-7");
  const pr = { number: 7, head_sha: "first" };
  function sparse() {
    mkdirSync(join(stack, "pr-7/first"), { recursive: true });
    writeJson(join(stack, "stack.json"), { current: 7, prs: [pr] });
  }
  const command = (...args: string[]) => run([...review, ...args]);
  return { ...shell, command, profile, reviews, stack, pr, sparse, log };
}

it("refuses direct gather without a launcher before discovery or cloning", (ctx) => {
  const { home, reviews, log, run } = fixture(ctx);
  const url = "https://github.com/acme/widgets/pull/7";
  const out = run(["node", join(ROOT, "src/main.ts"), "review-pr", url, "--no-run"], { cwd: home });
  expect(out.status).toBe(1);
  expect(out.output).toContain("error: start review-pr through bin/bercail");
  for (const path of [join(log, "gh"), join(home, "Work/widgets"), reviews]) expect(existsSync(path), path).toBe(false);
});

it("rejects ui --version on stderr instead of using the version as a saved stack", (ctx) => {
  const { env, dir } = fixture(ctx);
  expect(spawnSync(cli, ["review-pr", "ui", "--version"], { cwd: dir, env, encoding: "utf8" })).toMatchObject({
    status: 2,
    stdout: "",
    stderr: "bercail review-pr: unknown option --version; run bercail review-pr --help\n",
  });
});

it("lists review commands and rejects unknown commands, bad URLs and unknown options", (ctx) => {
  const { run, command, dir, env } = fixture(ctx);
  const stdout = (...args: string[]) => spawnSync(cli, args, { cwd: dir, env, encoding: "utf8" }).stdout;
  expect(stdout("help")).toContain("review-pr close");
  expect(run([cli, "nope"])).toEqual({ status: 2, output: "error: unknown command: nope; run bercail help\n" });
  const usage = stdout("review-pr");
  expect(usage).toContain("open [N]");
  expect(usage).toContain("close [<PR url> | N] [--force]");
  expect(command("https://github.com/acme/widgets/issues/1").output).toContain("not a pull request URL");
  expect(command("run", "--bogus")).toEqual({ status: 2, output: "error: unknown argument: --bogus\n" });
  expect(command("ui", "--bogus")).toEqual({
    status: 2,
    output: "bercail review-pr: unknown option --bogus; run bercail review-pr --help\n",
  });
});

it("keeps background help running when its foreground caller gets Ctrl-C", (ctx) => {
  const { log, run, need } = fixture(ctx);
  need(ctx, "setsid");
  writeFileSync(
    join(log, "interrupt.cjs"),
    `require('node:fs').writeFileSync(process.env.LOG + '/reached', '');
    process.kill(-Number(process.env.INT_GROUP), 'SIGINT');`,
  );
  const caller = `trap : INT; export INT_GROUP=$$; NODE_OPTIONS="--require=\\"$LOG/interrupt.cjs\\"" "$@" & job=$!; wait "$job" || wait "$job"`;
  const out = run(["bash", "-c", 'command -p setsid -w bash -c "$@"', "_", caller, "caller", ...review, "help"]);
  expect(existsSync(join(log, "reached")), out.output).toBe(true);
  expect(out.status).toBe(0);
  expect(out.output).toContain("Usage: bercail review-pr <command>");
});

it("refuses a flag as the stack or head value before starting a pass", (ctx) => {
  const { dir, command } = fixture(ctx);
  const stack = join(dir, "--");
  mkdirSync(join(stack, "pr-7/head"), { recursive: true });
  writeJson(join(stack, "stack.json"), { current: 7, prs: [{ number: 7, head_sha: "head" }] });
  const missing = (flag: string) => ({
    status: 2,
    output: `bercail review-pr: Missing value for flag ${flag}. Expected: string; run bercail review-pr --help\n`,
  });
  expect(command("run", "--stack", "--")).toEqual(missing("--stack"));
  expect(command("run", "7", "--stack", "./--", "--head", "--")).toEqual(missing("--head"));
  expect(existsSync(join(stack, "pr-7/head/run.json"))).toBe(false);
});

it("refuses incomplete stack metadata without keeping locks", (ctx) => {
  const { stack, command, sparse } = fixture(ctx);
  sparse();
  for (const sub of ["select", "checkout", "open", "rereview"]) {
    const out = command(sub, "--stack", stack);
    expect(out.status, sub).toBe(1);
    expect(out.output).toContain("stack.json");
    for (const lock of ["context.lock", "pr-7/first/open.lock"]) {
      expect(lstatSync(join(stack, lock), { throwIfNoEntry: false }), sub).toBeUndefined();
    }
  }
});

it("refuses the PR directory itself as a head without writing a result there", (ctx) => {
  const { stack, command, sparse } = fixture(ctx);
  sparse();
  const out = command("run", "7", "--head", ".", "--stack", stack);
  expect(out.status).toBe(1);
  expect(existsSync(join(stack, "pr-7/run.json"))).toBe(false);
  expect(out.output).toContain("no run dir for PR #7");
});

it("validates the second row before starting the first eligible pass", (ctx) => {
  const { stack, command, log, pr } = fixture(ctx);
  for (const path of ["pr-7/first", "pr-8/last"]) mkdirSync(join(stack, path), { recursive: true });
  const prs = [
    { ...pr, thin: [] },
    { number: 8, head_sha: "last" },
  ];
  writeJson(join(stack, "stack.json"), { current: 7, prs });
  const out = command("run", "--stack", stack);
  expect(existsSync(join(log, "pi"))).toBe(false);
  expect(out.status).toBe(1);
  expect(out.output).toContain("check stack.json");
});

it("refuses a branch on Entire before calling gh", (ctx) => {
  const { run, log, command } = fixture(ctx);
  const init = `git init -q -b main; git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
    git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets`;
  expect(run(["bash", "-ec", init]).status).toBe(0);
  const out = command("feature");
  expect(out.status).not.toBe(0);
  expect(out.output).toContain("a repo hosted on Entire has trails");
  expect(existsSync(join(log, "gh"))).toBe(false);
});

it("publishes a read-only Pi reviewer with only the review rules and description standard", (ctx) => {
  const { profile, home, run } = fixture(ctx);
  const publish = `source "$ROOT/lib/common.sh"
    source "$ROOT/lib/bstack.sh"
    cp -R "$ROOT/bstack" "$TMPDIR/src"
    echo '{"gptOnly":false,"models":"","lead":"","build":"","judge":"claude-bridge/claude-opus-5-5#high","gpt":"","fable":""}' >"$TMPDIR/resolved.json"
    run_compiled bstack publish-profile "$TMPDIR" "$ROOT"`;
  const out = run(["bash", "-ec", publish]);
  expect(out.status, out.output).toBe(0);
  const argv = json(join(profile, "review.json")).join(" ");
  expect(argv).toContain("--model claude-bridge/claude-opus-5-5:high");
  expect(argv).toContain("--tools read,grep,find,ls");
  expect(argv).toContain(`-e ${profile}/extensions/review.ts`);
  expect(argv).toContain("--no-skills --no-prompt-templates --no-context-files");
  expect(argv).toContain(`--append-system-prompt ${profile}/agents/bstack-pr-review.md`);
  expect(argv).toContain(`--append-system-prompt ${home}/.agents/skills/describe/standard.md`);
  expect(argv).not.toMatch(/-e .*guard\.ts/);
});
