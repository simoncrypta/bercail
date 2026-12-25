// bercail review-pr open (src/reviewOpen.ts): its lock, its Review #N tab and its Origin
// path. What it seeds tuicr with is in tests/review_pr_prepare.test.ts. The Herdr app,
// tuicr and origin are stand-ins that log each call, and whether the lock was held then.
// No case may call hc, Pi, gh or gt.
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished, vi, type TestContext } from "vite-plus/test";
import { isolate, ROOT, writeJson } from "./shell.ts";

const setup = (ctx: TestContext, more = {}) => {
  const shell = isolate();
  const { dir, stub, run, needCompiled } = shell;
  needCompiled(ctx);
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
  for (const cli of ["hc", "gh", "gt", "pi"]) stub(cli, `echo "${cli} $*" >>"${dir}/calls"; exit 1`);
  onTestFinished(() => expect(read("calls")).toBe(""));
  const [stack, wt] = [join(dir, "stack 7"), join(dir, "widgets.review-7")];
  const pr = join(stack, "pr-7", "a".repeat(40));
  for (const path of [pr, wt]) mkdirSync(path, { recursive: true });
  const row = {
    number: 7,
    head_sha: "a".repeat(40),
    title: "T",
    author: "a",
    base: "main",
    head: "h",
    url: "u",
    thin: [],
  };
  const data = { owner: "acme", repo: "widgets", git: "gh", worktree: wt, current: 7, prs: [row], ...more };
  writeJson(join(stack, "stack.json"), data);
  writeJson(join(pr, "pr.json"), { url: "https://origin/7" });
  writeJson(join(pr, "review.json"), { questions: ["Ready?"] });
  const log = `{ [ -L "${pr}/open.lock" ] || printf 'no lock: '; echo "\${0##*/} $*"; } >>"${dir}/did"`;
  const tool = (name: string, body: string) => stub(name, `${log}\n${body}`);
  tool(
    "herdr-app",
    `[ "$1" != ls ] || cat "${dir}/spaces.json"; [ "$1" != do ] || { echo noise; echo "$2 said" >&2; }`,
  );
  tool("tuicr", `[ "$2" = add ] || cat "${dir}/sessions.json"`);
  tool("origin", "echo noise");
  const active = () =>
    writeJson(join(dir, "sessions.json"), [{ kind: "pr", active: true, slug: "gh:acme/widgets/pr/7" }]);
  active();
  // The review space s1 on WT with tabs of these names, beside the person's own s0.
  const space = (...names: string[]) => {
    const tabs = names.map((name, i) => ({ id: `tb${i}`, name }));
    const theirs = { id: "s0", folder: dir, tabs: [{ id: "mine", name: "Review #7" }] };
    writeJson(join(dir, "spaces.json"), { spaces: [theirs, { id: "s1", folder: wt, tabs }] });
  };
  space();
  const argv = ["bash", `${ROOT}/bin/bercail`, "review-pr", "open", "7", "--stack", stack];
  return {
    ...shell,
    stack,
    wt,
    pr,
    tool,
    space,
    active,
    argv,
    open: (extra = {}) => run(argv, { env: extra }),
    did: () => read("did").split("\n").filter(Boolean),
    left: () => readdirSync(pr).filter((name) => !["pr.json", "review.json"].includes(name)),
    tab: `herdr-app do tab.new ${JSON.stringify({ space: "s1", name: "Review #7", folder: wt, argv: ["tuicr", "pr", "7", "--no-update-check"] })}`,
  };
};
const no = (why: string) => ({ status: 1, output: `error: ${why}\n` });

it("opens a fresh Review tab in the review space, then seeds tuicr, all under its lock", (ctx) => {
  const { open, space, did, left, tab } = setup(ctx);
  space("Shell", "Review", "Review #9", "Reviews", "my Review #7", "Review #7");
  const { status, output } = open();
  expect([status, output]).toEqual([
    0,
    expect.stringMatching(/^tab\.new said\n\{\n {2}"session": "gh:acme\/widgets\/pr\/7"/),
  ]);
  expect(did()).toEqual([
    "herdr-app status",
    "herdr-app ls",
    "herdr-app ls",
    ...[1, 2, 5].map((i) => `herdr-app do tab.close --id tb${i} --confirmed true`),
    tab,
    "tuicr review list --repo acme/widgets",
    "tuicr review add --session gh:acme/widgets/pr/7 --input -",
  ]);
  expect(left()).toEqual(["seeded.json"]);
});

it("says why it cannot open the PR, and seeds nothing", (ctx) => {
  const { open, tool, dir, wt, pr, did, left } = setup(ctx);
  // The rest of what each run did is the lookups before it.
  const acts = () => did().filter((line) => /^tuicr| do /.test(line)).length;
  expect(open({ BERCAIL_REVIEW_OPEN_WAIT: "x" })).toEqual(no("BERCAIL_REVIEW_OPEN_WAIT takes a number of seconds"));
  writeJson(join(dir, "spaces.json"), { spaces: [] });
  expect(open()).toEqual(no(`no Herdr space on ${wt}; run bercail review-pr <url> again`));
  tool("herdr-app", "exit 1");
  const down = "the Herdr app is not running; review-pr shows its stack there. Open it, then: bercail review-pr open 7";
  expect(open()).toEqual(no(down));
  expect([acts(), left()]).toEqual([0, []]);
  symlinkSync(String(process.pid), join(pr, "open.lock"));
  expect(open()).toEqual(no("PR #7 is already being opened in tuicr"));
  expect([acts(), readlinkSync(join(pr, "open.lock"))]).toEqual([0, String(process.pid)]);
});

it("a tab the app does not make fails the open, with what the app said", (ctx) => {
  const { open, tool, dir, did, left, tab } = setup(ctx);
  tool("herdr-app", `[ "$1" != ls ] || cat "${dir}/spaces.json"; [ "$1" != do ] || { echo no room >&2; exit 3; }`);
  expect(open()).toEqual({ status: 1, output: "no room\nerror: herdr-app did not open the Review #7 tab\n" });
  expect([did().at(-1), left()]).toEqual([tab, []]);
});

it("needs the names in stack.json, and tuicr or origin on PATH", (ctx) => {
  for (const [git, bin] of [
    ["gh", "tuicr"],
    ["origin", "origin"],
  ] as const) {
    const { dir, run, open, did } = setup(ctx, { git });
    const tools = "bash jq git node env cat sed grep dirname basename readlink uname tr";
    const only = join(dir, "only");
    run(["bash", "-c", `. "${ROOT}/tests/tool_path.sh" && PATH="${process.env.PATH}" tool_path "${only}" ${tools}`]);
    expect(open({ PATH: only })).toEqual(no(`review-pr needs ${bin} on PATH`));
    expect(did()).toEqual([]);
  }
  const { open, stack, did } = setup(ctx, { repo: "" });
  expect(open()).toEqual(no(`missing owner or repo in ${stack}/stack.json; run review-pr <url> again`));
  expect(did()).toEqual([]);
});

it("an Origin PR opens in the browser, with no tab, lock or drafts", (ctx) => {
  const { open, tool, did, left, pr } = setup(ctx, { git: null, via: "origin" });
  const { status, output } = open();
  const note = "Origin opened in the browser; review cards remain in the local context, not seeded into tuicr.";
  expect([status, JSON.parse(output)]).toEqual([0, { number: 7, url: "https://origin/7", context: pr, note }]);
  writeFileSync(join(pr, "pr.json"), "{");
  expect(open().output).toMatch(
    /^warning: cannot read .*pr\.json, so the url is left out\n\{\n {2}"number": 7,\n {2}"url": "",/,
  );
  tool("origin", "echo no login >&2; exit 2");
  expect(open()).toEqual({ status: 1, output: "no login\nerror: could not open Origin PR #7\n" });
  const view = "no lock: origin pr view 7 -R acme/widgets --web";
  expect([did(), left()]).toEqual([[view, view, view], []]);
});

it("an Origin open does not wait for a browser that keeps origin's output open", (ctx) => {
  const { open, tool, dir } = setup(ctx, { git: "origin" });
  const browser = `i=0; while [ $i -lt 100 ] && [ ! -e "${dir}/done" ]; do sleep 0.1; i=$((i+1)); done; : >"${dir}/closed"`;
  tool("origin", `(${browser}) 2>/dev/null &`);
  // Wait for it to end: isolate removes dir next, and with it the done file the loop looks for.
  onTestFinished(async () => {
    writeFileSync(join(dir, "done"), "");
    await vi.waitFor(() => expect(existsSync(join(dir, "closed"))).toBe(true), 10_000);
  }, 20_000);
  expect([open().status, existsSync(join(dir, "closed"))]).toEqual([0, false]);
});

it("a program that a Ctrl-C ended before bercail saw its own is no error, and no draft is tried again", (ctx) => {
  const ended = "kill -INT $$; sleep 1";
  const stopped = { status: 130, output: "" };
  const { open, tool, dir, did, left } = setup(ctx);
  tool("tuicr", `[ "$2" = list ] || { ${ended}; }; cat "${dir}/sessions.json"`);
  tool("herdr-app", `[ "$1" != ls ] || cat "${dir}/spaces.json"`);
  expect([open(), did().filter((line) => line.startsWith("tuicr review add")).length, left()]).toEqual([
    stopped,
    1,
    [],
  ]);
  tool("herdr-app", `[ "$1" != ls ] || cat "${dir}/spaces.json"; [ "$1" != do ] || { ${ended}; }`);
  expect([open(), left()]).toEqual([stopped, []]);
  const origin = setup(ctx, { git: "origin" });
  origin.tool("origin", ended);
  expect(origin.open()).toEqual(stopped);
});

it("a stop of the open alone also stops its seeding, and frees the lock", async (ctx) => {
  const { start, argv, dir, active, did, left } = setup(ctx);
  writeJson(join(dir, "sessions.json"), []);
  const lists = () => did().filter((line) => line.startsWith("tuicr review list")).length;
  const child = start(argv);
  for (let i = 0; i < 400 && !lists(); i++) await sleep(25);
  const ended = once(child, "exit");
  child.kill("SIGTERM");
  await ended;
  const polls = lists();
  // tuicr comes up too late: whatever is left of the open would find it within a second.
  active();
  await sleep(1200);
  expect([polls > 0, lists() - polls, left()]).toEqual([true, 0, []]);
});
