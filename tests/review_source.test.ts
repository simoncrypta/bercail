// The checkout bercail review-pr makes its worktree beside (src/reviewSource.ts):
// one on disk, from the caller's folder, a Herdr space or ~/Work, else a clone.
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, isolateCli, ROOT } from "./shell.ts";

it("Ctrl-C during branch lookup stops the calling script, but a backend exit of 130 does not", async (ctx) => {
  const { dir, stub, run, start, needCompiled } = isolateCli(ctx);
  needCompiled(ctx);
  expect(run(["git", "init", "-q"]).status).toBe(0);
  const caller = ["bash", "-c", '"$@"; echo "continued $?"', "caller", `${ROOT}/bin/bercail`, "review-pr", "topic"];
  stub("gh", 'echo "$*" >"$LOG"; while [ -d "$HOME" ]; do sleep 0.05; done');
  const child = start(caller);
  const ended = once(child, "exit");
  await expect.poll(() => readFileSync(join(dir, "log"), "utf8"), { timeout: 10000 }).toMatch(/^pr list --head topic /);
  process.kill(-child.pid!, "SIGINT");
  expect(await ended).toEqual([null, "SIGINT"]);

  expect(run(["git", "remote", "add", "origin", "https://origin.cursor.com/acme/widgets.git"]).status).toBe(0);
  stub("gh", "exit 1");
  stub("origin", "exit 130");
  expect(run(caller)).toEqual({ status: 0, output: "continued 130\n" });
});

it("a numeric reply is not a fractional count of open PRs", (ctx) => {
  const { stub, run, needCompiled } = isolateCli(ctx);
  needCompiled(ctx);
  expect(run(["git", "init", "-q"]).status).toBe(0);
  stub("gh", "echo 1.5");
  expect(run([`${ROOT}/bin/bercail`, "review-pr", "topic"])).toEqual({
    status: 1,
    output: "error: no open PR for branch topic\n",
  });
});

const setup = (ctx: TestContext) => {
  const { run, dir, home, env, stub, need, needCompiled } = isolate();
  need(ctx, "git", "sort");
  needCompiled(ctx);
  Object.assign(env, { CALLS: join(dir, "calls"), HERDR_APP_BIN: join(dir, "bin/herdr-app") });
  for (const cli of ["gh", "origin"]) stub(cli, "exit 1");
  const calls = () => (existsSync(env.CALLS!) ? readFileSync(env.CALLS!, "utf8") : "");
  const sh = (script: string) => {
    const { status, output } = run(["bash", "-ec", script]);
    expect(status, output).toBe(0);
    return output.trim();
  };
  // A checkout at PATH whose origin is URL.
  const repo = (path: string, url: string) =>
    sh(`git init -q -b main "${path}"; git -C "${path}" remote add origin "${url}"
      git -C "${path}" -c user.name=t -c user.email=t@e commit -q --allow-empty -m base; cd "${path}"; pwd -P`);
  const review = (cwd: string, ...args: Array<string>) => {
    const script = `rc=0; out="$(node "$ROOT/tests/review_source_probe.ts" "$@" 2>"$CALLS.err")" || rc=$?
      printf '%s' "$out"; exit "$rc"`;
    const { status, output } = run(["bash", "-c", script, "review", ...args], { cwd });
    return { status, output, error: readFileSync(`${env.CALLS}.err`, "utf8") };
  };
  const find = (cwd = dir, host = "github.com") => review(cwd, "find-source", host, "acme", "widgets");
  const clone = (backend = "gh", host = "github.com", seconds = "60") =>
    review(dir, "clone-source", host, "acme", "widgets", backend, seconds);
  env.REVIEWS = join(env.XDG_STATE_HOME!, "bercail/reviews/github.com/acme/widgets");
  const entry = (url: string) => run(["node", `${ROOT}/tests/review_source_probe.ts`, "entry", url, env.TMPDIR!]);
  return { dir, home, env, stub, calls, sh, repo, find, clone, entry };
};
const found = (output: string) => ({ status: 0, output, error: "" });

const url = "https://github.com/acme/widgets/pull/007";
const view = (n: number) =>
  `echo '{"number":${n},"title":"test","headRefOid":"${"a".repeat(40)}","baseRefName":"main","headRefName":"topic"}'`;

it("entry views the number before cloning, locks discovery only and announces the stack before gather", (ctx) => {
  const { home, env, entry, calls, stub, sh } = setup(ctx);
  const main = join(home, "Work/widgets");
  stub(
    "gh",
    `echo "$1 $2 $3" >>"$CALLS"
    case "$1 $2" in
      'pr view') [ ! -L "$REVIEWS/gh.lock" ] && ${view(7)} ;;
      'repo clone') git init -q "$4" && git -C "$4" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main ;;
      'api --hostname'|'pr list') [ -L "$REVIEWS/gh.lock" ] && echo '[]' ;;
      *) exit 9 ;;
    esac`,
  );
  const stack = `${env.REVIEWS}/stack-7`;
  const fields = [url, "gh", "github.com", "acme", "widgets", "7", "0", stack, main, `${main}.review-7`, "7"];
  expect(entry(url)).toEqual({ status: 0, output: `bercail review-pr: the stack is ${stack}\n${fields.join("\0")}\0` });
  expect(calls()).toBe("pr view 7\nrepo clone github.com/acme/widgets\napi --hostname github.com\npr list --base\n");
  const order = JSON.parse(readFileSync(join(env.TMPDIR!, "order.json"), "utf8"));
  expect(order).toEqual({ via: "github", trunk: "main", numbers: [7] });
  expect(sh('ls -A "$REVIEWS"')).toBe("");
  expect(readFileSync(join(main, ".git/bercail-review-repo"), "utf8")).toBe("github.com/acme/widgets\n");
});

it("entry refuses busy discovery without taking the other owner's lock", (ctx) => {
  const { repo, entry, sh, stub } = setup(ctx);
  repo("home/Work/widgets", "https://github.com/acme/widgets");
  sh(`mkdir -p "$REVIEWS"; ln -s ${process.pid} "$REVIEWS/gh.lock"`);
  stub("gh", view(7));
  expect(entry(url)).toEqual({ status: 1, output: "error: gh stack discovery is busy; try again when it ends\n" });
  expect(sh('readlink "$REVIEWS/gh.lock"')).toBe(String(process.pid));
});

it.for([
  ["hangup", 'kill -HUP "$PPID"; exec sleep 1'],
  ["replacement", 'mv "$SRC" "$SRC.old"; : >"$SRC"'],
  ["denied", 'chmod 600 "$SRC"'],
])("entry releases the lock without starting gather on %s", ([stop, interrupt], ctx) => {
  if (stop === "denied" && process.getuid?.() === 0) ctx.skip("root can enter a mode 600 directory");
  const { env, repo, entry, stub, sh } = setup(ctx);
  env.SRC = repo("home/Work/widgets", "https://github.com/acme/widgets");
  const gh = `case "$1 $2" in
    'pr view') ${view(7)} ;;
    'repo view') echo '{"defaultBranchRef":{"name":"main"}}' ;;
    'api --hostname') ${interrupt}; echo '[]' ;;
    'pr list') echo '[]' ;;
  esac`;
  stub("gh", gh);
  const { status, output } = entry(url);
  if (stop === "denied") sh('chmod 700 "$SRC"');
  expect(sh('ls -A "$REVIEWS"')).toBe("");
  expect(status).toBe(stop === "hangup" ? 129 : 1);
  if (status === 1) expect(output).toMatch(/the stack is .*stack-7\nerror: .*(not a directory|permission denied)/i);
});

it("entry rejects a mismatched view before making a checkout", (ctx) => {
  const { entry, stub, calls } = setup(ctx);
  stub("gh", `echo "$1 $2" >>"$CALLS"; ${view(8)}`);
  const output = "error: PR view 7 -R github.com/acme/widgets: invalid PR data for #7\n";
  expect(entry(url)).toEqual({ status: 1, output });
  expect(calls()).toBe("pr view\n");
});

it("find-source is the main checkout of the caller's repo, from a worktree of it or a folder below", (ctx) => {
  const { dir, sh, repo, find } = setup(ctx);
  const main = repo("src", "git@github.com:Acme/Widgets.git");
  sh("git -C src worktree add -q --detach ../wt; mkdir wt/sub");
  expect(find(join(dir, "wt/sub"))).toEqual(found(main));
});

for (const [url, host, is] of [
  ["https://github.com/acme/widgets/", "github.com", true],
  ["https://origin-staging.cursor.com/git/acme/widgets.git", "origin.cursor.com", true],
  ["https://origin.cursor.com/acme/widgets", "github.com", false],
  ["https://github.com/acme/widgets", "origin.cursor.com", false],
  ["https://github.com/not-acme/widgets", "github.com", false],
  ["https://github.com/acme/widgets-2", "github.com", false],
] as const) {
  it(`find-source: origin ${url} is ${is ? "" : "not "}acme/widgets on ${host}`, (ctx) => {
    const { repo, find } = setup(ctx);
    const main = repo("src", url);
    expect(find(main, host)).toEqual(found(is ? main : ""));
  });
}

it("find-source takes a clone made here by its marker, for that repo only", (ctx) => {
  const { sh, repo, find } = setup(ctx);
  const main = repo("src", "work-alias:mirror");
  sh("echo github.com/acme/other >src/.git/bercail-review-repo");
  expect(find(main)).toEqual(found(""));
  sh("echo github.com/acme/widgets >src/.git/bercail-review-repo");
  expect(find(main)).toEqual(found(main));
});

it("find-source asks the running Herdr app's spaces next, in sorted order, then ~/Work", (ctx) => {
  const { dir, home, env, stub, calls, repo, find } = setup(ctx);
  const url = "https://github.com/acme/widgets";
  const second = repo("home/Work/acme-widgets", url);
  expect(find()).toEqual(found(second));
  const first = repo("home/Work/widgets", url);
  expect(find()).toEqual(found(first));
  const [a, b] = [repo("a", url), repo("b", url)];
  const spaces = [b, join(dir, "gone"), null, "", a].map((folder) => ({ folder }));
  writeFileSync(join(dir, "spaces.json"), JSON.stringify({ spaces }));
  stub(
    "herdr-app",
    `echo "$*" >>"$CALLS"; case "$1" in status) exit "\${DOWN:-0}" ;; ls) cat "${dir}/spaces.json" ;; esac`,
  );
  // Without bercail's Herdr helper the app is not asked.
  expect(find()).toEqual(found(first));
  expect(calls()).toBe("");
  mkdirSync(join(home, ".config/worktrunk"), { recursive: true });
  writeFileSync(join(home, ".config/worktrunk/herdr-layout.sh"), "");
  expect(find()).toEqual(found(a));
  expect(calls()).toBe("status\nls\n");
  // Nor when the caller's folder is a checkout.
  expect(find(b)).toEqual(found(b));
  expect(calls()).toBe("status\nls\n");
  env.DOWN = "1";
  expect(find()).toEqual(found(first));
  expect(calls()).toBe("status\nls\nstatus\n");
});

const cloning = `echo "\${0##*/} $*" >>"$CALLS"; echo cloning; git init -q "$4"`;

it("clone-source clones to ~/Work/<repo> and marks it, then finds it there without a clone", (ctx) => {
  const { home, stub, calls, clone } = setup(ctx);
  const dest = join(home, "Work/widgets");
  stub("gh", cloning);
  expect(clone()).toEqual({ status: 0, output: dest, error: "cloning\n" });
  expect(readFileSync(join(dest, ".git/bercail-review-repo"), "utf8")).toBe("github.com/acme/widgets\n");
  expect(clone()).toEqual(found(dest));
  expect(calls().replace(home, "~")).toMatch(
    /^gh repo clone github\.com\/acme\/widgets ~\/Work\/[^/]+\/source -- --quiet\n$/,
  );
});

it("clone-source uses ~/Work/<owner>-<repo> when the first path is taken, with origin for an Origin repo", (ctx) => {
  const { home, stub, calls, repo, clone } = setup(ctx);
  repo("home/Work/widgets", "https://github.com/else/widgets");
  const dest = join(home, "Work/acme-widgets");
  stub("origin", cloning);
  expect(clone("origin", "origin.cursor.com")).toEqual({ status: 0, output: dest, error: "cloning\n" });
  expect(calls().replace(home, "~")).toMatch(/^origin repo clone acme\/widgets ~\/Work\/[^/]+\/source\n$/);
  expect(existsSync(join(home, "Work/widgets/.git/bercail-review-repo"))).toBe(false);
});

it("clone-source refuses two taken paths before any clone", (ctx) => {
  const { home, stub, calls, sh, clone } = setup(ctx);
  stub("gh", cloning);
  sh('mkdir -p "$HOME/Work/widgets"; echo mine >"$HOME/Work/acme-widgets"');
  const paths = `${home}/Work/widgets or ${home}/Work/acme-widgets`;
  expect(clone()).toEqual({
    status: 1,
    output: "",
    error: `error: refusing to overwrite ${paths}; neither is a checkout of github.com/acme/widgets\n`,
  });
  expect(calls()).toBe("");
});

it("clone-source refuses a path taken during the clone, even an empty directory", (ctx) => {
  const { home, sh, stub, clone } = setup(ctx);
  stub("gh", 'git init -q "$4" && mkdir -p "$HOME/Work/widgets"');
  expect(clone()).toEqual({ status: 1, output: "", error: `error: refusing to overwrite ${home}/Work/widgets\n` });
  expect(sh('ls -A "$HOME/Work/widgets"')).toBe("");
  expect(sh('ls -A "$HOME/Work"')).toBe("widgets");
});

it("clone-source reports a failed rename and releases its reservation for a retry", (ctx) => {
  const { home, env, sh, stub, clone } = setup(ctx);
  const dest = join(home, "Work/widgets");
  // A symlink passes the marker write but cannot be renamed over a directory.
  env.REAL_GIT = sh("command -v git");
  stub("git", 'if [ -L "$2" ]; then echo "$2/.git"; else exec "$REAL_GIT" "$@"; fi');
  stub("gh", 'git init -q "$4.checkout" && ln -s "$4.checkout" "$4"');
  expect(clone()).toMatchObject({ status: 1, error: expect.stringContaining("rename") });
  expect(sh('ls -A "$HOME/Work"')).toBe("");
  stub("gh", cloning);
  expect(clone()).toEqual({ status: 0, output: dest, error: "cloning\n" });
});

it("clone-source never marks a surrounding checkout when the clone left an empty folder", (ctx) => {
  const { repo, sh, stub, clone } = setup(ctx);
  const work = repo("home/Work", "https://github.com/else/work");
  stub("gh", 'mkdir "$4"');
  expect(clone().status).toBe(1);
  expect(existsSync(join(work, ".git/bercail-review-repo"))).toBe(false);
  expect(sh('ls -A "$HOME/Work"')).toBe(".git");
});

it("clone-source stops on a failed clone, or one that left no checkout", (ctx) => {
  const { home, stub, clone } = setup(ctx);
  stub("gh", "echo denied >&2; exit 4");
  const failed = `error: could not clone github.com/acme/widgets to ${home}/Work/widgets\n`;
  expect(clone()).toEqual({ status: 1, output: "", error: `denied\n${failed}` });
  stub("gh", "exit 0");
  expect(clone()).toMatchObject({ status: 1, output: "", error: expect.stringContaining("cannot change to") });
});

it("clone-source gives a clone past its deadline time to remove what it fetched", (ctx) => {
  const { env, sh, stub, clone } = setup(ctx);
  // gh ends at once; its git, like a real clone, cleans up.
  stub(
    "gh",
    `git init -q "$4"
    (trap 'sleep 0.4; rm -rf "$4"; echo cleaned >>"$CALLS"; exit' TERM; echo ready >"$CALLS"; while :; do sleep 0.05; done) &
    wait`,
  );
  expect(clone("gh", "github.com", "1")).toMatchObject({ status: 1, output: "" });
  expect(readFileSync(env.CALLS!, "utf8")).toBe("ready\ncleaned\n");
  expect(sh('ls -A "$HOME/Work"')).toBe("");
});
