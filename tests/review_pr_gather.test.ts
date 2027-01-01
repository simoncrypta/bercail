// Drive the launcher with a local PR head and the installed layout. No case should start a real desk or pass.
import { once } from "node:events";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { reply } from "./review_pr_fixture.ts";
import { absent, cli, fixture, gather, launcher, noRun, pulls, size, text, url } from "./review_pr_launcher.ts";
import { json, ROOT, writeJson } from "./shell.ts";

it("Ctrl-C before the gather program runs stops it without opening a desk", (ctx) => {
  const { dir, bash, log, stack, invoke } = fixture(ctx, "up");
  renameSync(`${dir}/bin/node`, `${dir}/bin/real-node`);
  bash(
    "node",
    `if [[ $2 == review-pr && $3 == ${url} ]]; then : >"$LOG/reached"; kill -INT "$$"; fi
    exec "\${0%/*}/real-node" "$@"`,
  );
  expect(invoke(gather).signal).toBe("SIGINT");
  expect(statSync(`${log}/reached`).isFile()).toBe(true);
  expect(size(`${log}/hc`)).toBe(0);
  absent(`${log}/spawned`, stack);
});

it("Ctrl-C during PR view stops the calling shell before its failure handler", async (ctx) => {
  const { bash, log, start } = fixture(ctx);
  bash(
    "gh",
    `[[ $1 == pr && $2 == view ]] || exit 1
    : >"$LOG/view"
    while [[ -d $LOG && $SECONDS -lt 60 ]]; do sleep .05; done`,
  );
  const caller = 'cd "$WORK" || exit 1; "$@" || echo "error: PR view failed"';
  const child = start(["bash", "-c", caller, "caller", ...noRun]);
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  const ended = once(child, "close");
  await vi.waitFor(() => statSync(`${log}/view`), { timeout: 30_000 });
  process.kill(-child.pid!, "SIGINT");
  expect(await ended, output).toEqual([null, "SIGINT"]);
  expect(output).not.toContain("error:");
});

it.for(["pr view", "repo clone"])("Ctrl-C reaching Origin %s first leaves a clean retry", (step, ctx) => {
  const { bash, env, home, invoke, log } = fixture(ctx);
  const args = [cli, "review-pr", "https://review.cursor.com/pr/acme/widgets/7", "--no-run"];
  env.STOP_INPUT = step;
  bash(
    "origin",
    `if [[ "$1 $2" == "$STOP_INPUT" ]]; then
      if [[ $2 == clone ]]; then mkdir -p "$4/.git" || exit 1; fi
      echo "$1 $2" >"$LOG/interrupted"
      kill -INT "$$"
    fi
    case "$1 $2" in
      'pr view') cat "$FIX/pr-7.json" ;;
      'repo clone') git clone -q "$REMOTE" "$4" ;;
      'stack view') echo '{"trunk":"main","members":[{"branch":"retry","parent":"main","number":7}]}' ;;
      'pr checks') echo '[]' ;;
      *) exit 1 ;;
    esac`,
  );
  const out = invoke(args);
  expect(text(`${log}/interrupted`)).toBe(`${step}\n`);
  expect(out.signal, out.output).toBe("SIGINT");
  expect(out.output).not.toContain("error:");
  const checkout = `${home}/Work/widgets`;
  absent(checkout, `${checkout}.review-7`);
  if (step === "repo clone") expect(readdirSync(`${home}/Work`)).toEqual([]);
  delete env.STOP_INPUT;
  const retry = invoke(args);
  expect(retry.status, retry.output).toBe(0);
  expect(JSON.parse(retry.stdout).worktree).toBe(`${checkout}.review-7`);
});

function graphite(ctx: TestContext) {
  const f = fixture(ctx);
  writeJson(`${f.work}/.git/.graphite_repo_config`, { trunk: "main" });
  f.ok("git", "-C", f.work, "update-ref", "refs/branch-metadata/retry", "HEAD");
  return f;
}

it.for(["private", "source"])("a read-only %s clone stage reports both failures without a trace", (kind, ctx) => {
  if (process.platform !== "linux" || process.getuid?.() === 0) ctx.skip("needs Linux directory permissions");
  const { bash, dir, home, invoke, log, stack, work, wrap } = graphite(ctx);
  bash("gt", "exit 1");
  const dest = kind === "private" ? stack.replace(/stack-7$/, "gt-sync") : `${home}/Work/widgets`;
  wrap(
    "git",
    `if [[ $1 == clone ]]; then
      "$REAL_GIT" "$@" || exit 1
      source=\${!#}
      echo "\${source%/*}" >"$LOG/stage"
      exec chmod 500 "\${source%/*}"
    fi`,
  );
  const out = invoke(noRun, kind === "private" ? work : dir);
  const stage = text(`${log}/stage`).trim();
  chmodSync(stage, 0o700);
  expect(out.status, out.output).toBe(1);
  expect(out.stderr.trim().split("\n"), out.stderr).toHaveLength(1);
  expect(out.stderr).toContain(`${stage}/source`);
  expect(out.stdout).toBe("");
  expect(out.stderr).toContain(dest);
  expect(out.stderr).toMatch(/rename.*clean up.*permissions/i);
  expect(out.stderr.match(/EACCES/g)).toHaveLength(2);
  absent(dest);
});

it("a plain gt get exit 130 still reports the failed step", (ctx) => {
  const { bash, invoke } = graphite(ctx);
  bash("gt", "[[ $1 == get ]] || exit 1; echo denied >&2; exit 130");
  const out = invoke();
  expect(out.status, out.output).toBe(1);
  expect(out.output).toContain("gt get retry failed in the private clone: denied");
});

it.for(["gt get", "git clone"])("Ctrl-C reaching %s first leaves Graphite ready to retry", (step, ctx) => {
  const { bash, file, invoke, log, ok, work, wrap } = graphite(ctx);
  ok("git", "-C", work, "branch", "retry");
  const stop = `echo "$1" >"$LOG/interrupted"; kill -INT "$$"`;
  if (step === "git clone") {
    wrap("git", `if [[ $1 == clone && ! -f $LOG/interrupted ]]; then mkdir -p "\${!#}/.git" || exit 1; ${stop}; fi`);
  }
  bash(
    "gt",
    `case "$1" in
      get) if [[ ! -f $LOG/interrupted ]]; then ${stop}; fi ;;
      log) printf '◉ retry\\n◯ main\\n' ;;
      branch) printf 'PR #7\\nParent: main\\n' ;;
      *) exit 1 ;;
    esac`,
  );
  const out = invoke();
  expect(text(`${log}/interrupted`).trim()).toBe(step.split(" ")[1]);
  expect(out.signal, out.output).toBe("SIGINT");
  expect(out.output).not.toMatch(/error:|gt get .* failed/);
  absent(file, `${work}.review-7`);
  const retry = invoke();
  expect(retry.status, retry.output).toBe(0);
  expect(json(file).via).toBe("graphite");
});

it("the gather measures elapsed time even when Bash uses a decimal comma", (ctx) => {
  const { file, invoke } = fixture(ctx);
  const out = invoke(["bash", "-c", 'unset EPOCHREALTIME; EPOCHREALTIME=1,25; source "$0"', ...noRun]);
  expect(out.status, out.output).toBe(0);
  for (const report of [JSON.parse(out.stdout), json(file)]) expect(typeof report.gather_s).toBe("number");
});

it("HUP to the input reader that owns context.lock releases it without a desk or pass", (ctx) => {
  const { env, file, lock, log, invoke } = fixture(ctx, "up");
  env.STOP_READER = lock;
  const out = invoke(gather);
  expect(out.code, out.output).toBe(129);
  absent(lock, `${lock}.reap`, `${log}/spawned`, file);
  expect(size(`${log}/hc`)).toBe(0);
});

it("TERM to the lock owner during layout waits for the space under the lock and never launches", (ctx) => {
  const { work, env, file, lock, log, invoke } = fixture(ctx, "up");
  env.LOCK = lock;
  env.BERCAIL_HERDR_LAYOUT = `${log}/layout helper`;
  writeFileSync(
    env.BERCAIL_HERDR_LAYOUT,
    `_wt_herdr_app_running() { return 0; }
    _wt_generate_session_name() { printf 'custom %s' "$1"; }
    wt_herdr_layout_create() {
      kill -TERM "$(readlink "$LOCK")"
      printf '%s %s %s\\n' "$WT_HERDR_NO_DESK" "$1" "$2" >"$LOG/layout"
      return 1
    }`,
  );
  const out = invoke(gather);
  expect(out.code, out.output).toBe(143);
  expect(out.output).toContain(`warning: the Herdr space for ${work}.review-7 did not open; passes not started`);
  expect(text(`${log}/layout`)).toBe(`1 custom ${work}.review-7 ${work}.review-7\n`);
  expect(json(file)).toMatchObject({ space: null, gather_s: expect.any(Number) });
  absent(lock, `${log}/spawned`);
});

function stopSpaceWrite(ctx: TestContext, stop: string, status: number | null, signal: string | null) {
  const { env, file, stack, lock, log, wrap, invoke } = fixture(ctx, "up");
  env.LOCK = lock;
  env.STOP = stop;
  wrap(
    "jq",
    `if [[ $* == *'stack.json' && $* == *'.space'* ]]; then
      if [[ $STOP == owner ]]; then
        "$REAL_JQ" "$@" || exit $?
        [[ ! -L $LOCK ]] || touch "$LOG/held"
        exit 0
      fi
      [[ $STOP != plain ]] || exit 130
      kill -INT "$$"
    fi`,
  );
  const out = invoke(gather);
  expect(out, out.output).toMatchObject({ status, signal });
  expect(json(file).root).toBe(7);
  if (stop === "owner") {
    expect(statSync(`${log}/held`).isFile()).toBe(true);
    expect(size(`${log}/hc`)).toBe(0);
    expect(json(file).space).toBe("s1");
  }
  expect(out.output).not.toContain("error:");
  absent(lock, `${stack}/desk.json`, `${log}/spawned`);
}

it("TERM to the lock owner lets the space write finish but starts no desk", (ctx) => {
  stopSpaceWrite(ctx, "owner", null, "SIGTERM");
});

it("Ctrl-C while saving the review space keeps the published stack and starts no desk", (ctx) => {
  stopSpaceWrite(ctx, "interrupt", null, "SIGINT");
});

it("a plain jq exit 130 while saving the review space is not a signal and keeps the stack", (ctx) => {
  stopSpaceWrite(ctx, "plain", 130, null);
});

it("a zero-padded PR URL uses the same full view for discovery and gather", (ctx) => {
  const { fix, log, invoke } = fixture(ctx);
  copyFileSync(`${fix}/pr-7.json`, `${fix}/pr-007.json`);
  const padded = `${pulls}007`;
  const out = invoke([cli, "review-pr", padded, "--no-run"]);
  expect(out.status, out.output).toBe(0);
  const report = JSON.parse(out.stdout);
  expect([report.url, report.prs[0].number]).toEqual([padded, 7]);
  expect(text(`${log}/gh`).match(/^pr view .*closingIssuesReferences/gm)).toHaveLength(1);
});

function failedListing(ctx: TestContext, listing: string) {
  const { saved, log, lock, env, wrap, invoke } = fixture(ctx);
  const dir = saved();
  const source = `${dir}/source/lib/retry.sh`;
  copyFileSync(source, `${log}/before`);
  writeFileSync(`${dir}/template.md`, "previous template\n");
  writeFileSync(`${dir}/pr.json`, "previous PR\n");
  env.LISTING = listing;
  wrap("git", `if [[ " $* " == *" $LISTING "* ]]; then echo 'path listing failed' >&2; exit 1; fi`);
  const out = invoke();
  expect(out.status, out.output).toBe(1);
  expect(out.output).toContain("path listing failed");
  expect(readFileSync(source)).toEqual(readFileSync(`${log}/before`));
  expect(text(`${dir}/template.md`)).toBe("previous template\n");
  expect(text(`${dir}/pr.json`)).toBe("previous PR\n");
  absent(lock);
}

it("a failed path listing refuses the gather before replacing the previous source snapshot", (ctx) => {
  failedListing(ctx, "diff-tree");
});

it("a failed template listing refuses the gather rather than reporting no template", (ctx) => {
  failedListing(ctx, "ls-tree -r --name-only");
});

it("Ctrl-C during preparation is not a failed gather and leaves saved files alone", async (ctx) => {
  const { stack, log, saved, ok, wrap, start, need } = fixture(ctx);
  need(ctx, "mkfifo", "diff");
  saved();
  ok("cp", "-R", stack, `${log}/before`);
  wrap(
    "git",
    `if [[ $1 == diff-tree ]]; then
      files=("$TMPDIR"/*/base-7)
      base="\${files[0]}"
      mv "$base" "$LOG/base" && mkfifo "$base" && ln "$base" "$LOG/pipe" || exit 1
    fi`,
  );
  const child = start(["bash", "-ec", 'cd "$WORK"; exec "$@" >"$LOG/output" 2>&1', "caller", ...noRun]);
  const ended = once(child, "exit");
  // Only an open reader lets a nonblocking writer in. Signal before sending any bytes, without a background writer.
  const fd = await vi.waitFor(() => openSync(`${log}/pipe`, constants.O_WRONLY | constants.O_NONBLOCK), {
    timeout: 30_000,
  });
  try {
    const base = readFileSync(`${log}/base`);
    child.kill("SIGINT");
    try {
      writeFileSync(fd, base);
    } catch (error) {
      // The reader may already have handled Ctrl-C and closed the pipe.
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") throw error;
    }
  } finally {
    closeSync(fd);
  }
  expect(await ended).toEqual([null, "SIGINT"]);
  expect(text(`${log}/output`)).not.toContain("error:");
  ok("diff", "-r", `${log}/before`, stack);
});

it.skipIf(process.platform !== "linux")("a gather keeps the controlling terminal for checkout hooks", (ctx) => {
  const { bash, dir, need, ok, run, work } = fixture(ctx);
  need(ctx, "script");
  ok("git", "-C", work, "config", "core.hooksPath", `${dir}/bin`);
  bash(
    "post-checkout",
    `echo "checkout hook on tty" >/dev/tty || exit 8
    read -r -t 5 answer </dev/tty || exit 9
    if [[ $answer == interrupt ]]; then kill -INT -- "-$CALLER" || exit 10; fi
    echo "finished $answer" >/dev/tty`,
  );
  const command = `export CALLER=$$; exec "$ROOT/bin/bercail" review-pr ${url} --no-run`;
  for (const [answer, status] of [
    ["interrupt", 130],
    ["retry", 0],
    ["redirected", 0],
  ] as const) {
    const redirect = answer === "redirected" ? ' </dev/null >"$LOG/out" 2>&1' : "";
    const result = run(["script", "-qefc", command + redirect, "/dev/null"], {
      cwd: work,
      env: { SHELL: "/bin/sh" },
      input: `${answer}\n`,
    });
    expect(result.status, result.output).toBe(status);
    expect(result.output).toContain(`finished ${answer}`);
    expect(result.output).not.toContain("error:");
  }
});

it("Ctrl-C during worktree add leaves the review worktree usable on retry", async (ctx) => {
  const { bash, dir, env, invoke, lock, log, ok, start, work } = fixture(ctx);
  env.LOCK = lock;
  ok("git", "-C", work, "config", "core.hooksPath", `${dir}/bin`);
  bash(
    "post-checkout",
    `if [[ ! -f $LOG/checkout ]]; then
      : >"$LOG/checkout"
      kill -INT -- "-$CALLER"
      # The hook can leave a job behind. Git ending must not kill it.
      (while [[ -L $LOCK && $SECONDS -lt 10 ]]; do sleep .05; done
       [[ ! -L $LOCK ]] && : >"$LOG/released") &
    fi`,
  );
  const caller = 'cd "$WORK"; export CALLER=$$; exec "$@" >"$LOG/output" 2>&1';
  const child = start(["bash", "-ec", caller, "caller", ...noRun]);
  expect(await once(child, "close"), text(`${log}/output`)).toEqual([null, "SIGINT"]);
  expect(statSync(`${log}/checkout`).isFile()).toBe(true);
  expect(text(`${log}/output`)).not.toContain("error:");
  absent(lock);
  await vi.waitFor(() => statSync(`${log}/released`), { timeout: 10_000 });
  const retry = invoke();
  expect(retry.status, retry.output).toBe(0);
  expect(JSON.parse(retry.stdout).worktree).toBe(`${work}.review-7`);
});

// Give the child-only SIGINT cases their own session, never the test runner's terminal.
async function stoppedGather(start: ReturnType<typeof fixture>["start"], args = noRun) {
  const child = start(["bash", "-ec", 'cd "$WORK"; exec "$@"', "caller", ...args]);
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  expect(await once(child, "close"), output).toEqual([null, "SIGINT"]);
  expect(output).toContain("stack files unchanged");
  expect(output).not.toContain("error:");
  return output;
}

it("Ctrl-C looking up the marker of a new worktree is not a failed marker write", async (ctx) => {
  const { work, file, wrap, start } = fixture(ctx);
  wrap("git", `if [[ $2 == *.review-7 && $4 == --absolute-git-dir ]]; then kill -INT "$$"; fi`);
  await stoppedGather(start);
  expect(statSync(`${work}.review-7`).isDirectory()).toBe(true);
  absent(file);
});

it("TERM to the lock owner waits for the publisher before removing scratch and unlocking", (ctx) => {
  const { saved, pr, file, log, lock, env, wrap, invoke } = fixture(ctx);
  saved();
  pr("Updated", "body", []);
  env.LOCK = lock;
  wrap(
    "mv",
    `"$REAL_MV" "$@" || exit $?
    if [[ $* == */snapshot-7* ]]; then kill -TERM "$(readlink "$LOCK")"; fi
    if [[ $* == */stack.json* && -L $LOCK ]]; then echo held >"$LOG/locked"; fi
    exit 0`,
  );
  const out = invoke();
  expect(out.code, out.output).toBe(143);
  expect(json(file).prs[0].title).toBe("Updated");
  expect(size(`${log}/locked`)).toBeGreaterThan(0);
  absent(lock);
});

it("a HUP to a background gather reaches what it runs as a HUP", async (ctx) => {
  const { log, lock, start, wrap } = fixture(ctx, "up");
  wrap(
    "jq",
    `if [[ $* == *'stack.json' && $* == *'.space = '* ]]; then
      trap '' TERM
      trap 'echo HUP >"$LOG/received"; exit 129' HUP
      kill -HUP -- "-$CALLER"
      for ((i = 0; i < 150; i++)); do sleep .02; done
    fi`,
  );
  const caller = 'cd "$WORK" || exit 1; export CALLER=$$; "$@" & trap : HUP; wait $! || wait $!';
  const child = start(["bash", "-c", caller, "caller", ...noRun]);
  // The gather has its own process group but holds the caller's pipe until it ends.
  child.stdout.resume();
  expect(await once(child, "close")).toEqual([129, null]);
  expect(statSync(`${log}/received`).isFile()).toBe(true);
  absent(lock);
});

it("Ctrl-C while a command looks for its stack ends its git, then the command", async (ctx) => {
  const { log, start, bash } = fixture(ctx);
  bash(
    "git",
    `trap '' INT; trap 'exit 1' TERM; echo "$$" >"$LOG/git"
    kill -INT -- "-$PPID"; for ((i = 0; i < 100; i++)); do sleep .1; done`,
  );
  for (const sub of ["run", "ui", "summarize", "rereview"]) {
    writeFileSync(`${log}/git`, "");
    const child = start(["bash", "-c", 'exec "$@" 2>"$LOG/err"', "caller", cli, "review-pr", sub]);
    expect(await once(child, "exit"), sub).toEqual([null, "SIGINT"]);
    expect(text(`${log}/err`), sub).toBe("");
    const pid = Number(text(`${log}/git`));
    expect(() => process.kill(pid, 0), sub).toThrowError(expect.objectContaining({ code: "ESRCH" }));
  }
});

it("without a review worktree, ui and run leave the caller's space and desk alone", (ctx) => {
  const { stack, file, log, invoke } = fixture(ctx, "up");
  mkdirSync(`${stack}/pr-7/first`, { recursive: true });
  writeFileSync(file, '{"current":7,"prs":[{"number":7,"head_sha":"first"}]}\n');
  writeFileSync(`${log}/hc`, "");
  writeFileSync(`${log}/herdr`, "");
  for (const sub of ["ui", "run"]) {
    const out = invoke([cli, "review-pr", sub, "--stack", stack]);
    expect(out.status, out.output).toBe(1);
    expect(out.output).toContain("stack.json");
  }
  expect(text(`${log}/hc`)).not.toMatch(/^(kill|rm|run)( |$)/m);
  expect(text(`${log}/herdr`)).not.toMatch(/^do tab\.new( |$)/m);
  absent(`${stack}/desk.json`, `${log}/spawned`);
  expect(size(`${log}/pi.runs`)).toBe(0);
});

it("no-source fallback is ~/Work/<repo>, or ~/Work/<owner>-<repo> if that path is taken", (ctx) => {
  const { home, ok } = fixture(ctx);
  const clone = (name: string) =>
    ok("node", `${ROOT}/tests/review_source_probe.ts`, "clone-source", "github.com", "acme", name, "gh", "60");
  expect(clone("fresh")).toBe(`${home}/Work/fresh`);
  writeFileSync(`${home}/Work/occupied`, "occupied\n");
  expect(clone("occupied")).toBe(`${home}/Work/acme-occupied`);
  expect(text(`${home}/Work/occupied`)).toBe("occupied\n");
  expect(clone("occupied")).toBe(`${home}/Work/acme-occupied`);
});

const close = [cli, "review-pr", "close"];
const close7 = [...close, "7"];

// Gather through the launcher, including the desk or headless pass that close will find.
function closeFixture(ctx: TestContext, app: "up" | "down") {
  const f = launcher(ctx, app);
  const { bash, file, invoke, log, ok, work } = f;
  const review = `${work}.review-7`;
  const git = (...args: string[]) => ok("git", "-C", work, ...args);
  const registered = () => git("worktree", "list", "--porcelain");
  function kept() {
    expect(statSync(review).isDirectory()).toBe(true);
    expect(statSync(file).isFile()).toBe(true);
    expect(registered()).toContain("widgets.review-7");
  }
  function succeeds(args: string[], cwd = work) {
    const out = invoke(args, cwd);
    expect(out.status, out.output).toBe(0);
    return out.output;
  }
  function gatherSpace(args: string[], cwd = work) {
    const { status, stdout, output } = invoke(args, cwd);
    expect(status, output).toBe(0);
    const desk = json(`${log}/desk.json`);
    expect(desk.labels["bercail.space"], output).toBe("s1");
    const pi = json(`${JSON.parse(stdout).stack}/desk/pi.json`);
    expect(pi.session).toBe(desk.labels["bercail.review.session"]);
    process.kill(pi.pid, 0);
  }
  function refuses(args: string[], cwd = work) {
    const out = invoke(args, cwd);
    expect(out.status, out.output).toBeGreaterThan(0);
    return out.output;
  }

  if (app === "up") {
    bash(
      "pi",
      `for arg in "$@"; do
        [[ $prev != --session-id ]] || sid="$arg"
        [[ $prev != --model ]] || model="\${arg%%:*}"
        prev="$arg"
      done
      jq -n --argjson pid "$$" --arg s "$sid" --arg model "$model" '{pid:$pid,session:$s,model:$model}' >desk/pi.json
      while [[ -f "$LOG/desk.json" && -f desk/pi.json && $SECONDS -lt 120 ]]; do sleep .05; done`,
    );
  } else {
    f.respond("```json\n" + JSON.stringify(reply) + "\n```");
  }
  return { ...f, review, git, registered, kept, succeeds, gatherSpace, refuses };
}

async function reviewed7(ctx: TestContext) {
  const f = closeFixture(ctx, "down");
  try {
    f.succeeds([cli, "review-pr", `${url}/files`]);
  } finally {
    await f.settle();
  }
  expect(json(`${f.stack}/pr-7/${f.sha}/run.json`).status).toBe("ready");
  return f;
}

function space7(ctx: TestContext) {
  const f = closeFixture(ctx, "up");
  f.gatherSpace(noRun, "/");
  return f;
}

function stackSource(ctx: TestContext) {
  const f = closeFixture(ctx, "up");
  return { ...f, ...f.stackSource() };
}

it("foreground Ctrl-C does not reach a background gather opening its space", async (ctx) => {
  const { file, log, start } = closeFixture(ctx, "up");
  // start gives the caller its own group. The fake app interrupts it at space.new.
  const caller = `cd "$WORK" || exit 1
    export BERCAIL_TEST_INT_GROUP=$$
    trap 'touch "$LOG/interrupted"' INT
    "$@" & job=$!
    wait "$job" || wait "$job"`;
  const child = start(["bash", "-c", caller, "caller", ...noRun]);
  child.stdout.resume();
  expect(await once(child, "close")).toEqual([0, null]);
  expect(statSync(`${log}/interrupted`).isFile()).toBe(true);
  expect(json(file).space).toBe("s1");
});

it("a gather with no ready card starts no stack summary, so none holds the stack", (ctx) => {
  const { stack } = space7(ctx);
  absent(`${stack}/summary.log`);
});

const queue = [cli, "review-pr", `${pulls}22`];
const middle = [...queue, "--no-run"];

it("a mismatched forge response stops the gather before replacing any saved PR", (ctx) => {
  const { fix, invoke, threePrs } = stackSource(ctx);
  const { stack, sha21 } = threePrs();
  const saved = `${stack}/pr-21/${sha21}`;
  mkdirSync(saved, { recursive: true });
  writeFileSync(`${saved}/pr.json`, "previous PR\n");
  const tip = `${fix}/pr-23.json`;
  writeJson(tip, { ...json(tip), number: 24 });
  const out = invoke(middle);
  expect(out.status, out.output).toBe(1);
  expect(text(`${saved}/pr.json`)).toBe("previous PR\n");
  expect(out.output).toContain("invalid PR data for #23");
  absent(`${stack}/context.lock`, `${stack}/stack.json`);
});

it("a gather queues only its own heads even if the stack changes between launches", (ctx) => {
  const { bash, invoke, log, threePrs } = stackSource(ctx);
  const { stack, sha21, sha23 } = threePrs();
  // A second gather replaces the tip once the first has released the lock.
  bash(
    "setsid",
    `set -eu
    [[ $3 == review-pr && $4 == run && $6 == --head && $8 == --stack ]]
    [[ ! -L "$9/context.lock" ]]
    echo "$5 $7" >>"$LOG/queued"
    echo "launched $5"
    if [[ $5 == 21 ]]; then
      mkdir -p "$9/pr-23/replacement"
      jq '.prs[2].head_sha = "replacement"' "$9/stack.json" >"$9/new"
      mv -f "$9/new" "$9/stack.json"
    fi`,
  );
  const out = invoke(queue);
  expect(out.status, out.output).toBe(0);
  expect(json(`${stack}/stack.json`).prs[2].head_sha).toBe("replacement");
  expect(text(`${log}/queued`)).toBe(`21 ${sha21}\n23 ${sha23}\n`);
  expect(text(`${stack}/pr-23/${sha23}/pass.log`)).toBe("launched 23\n");
  const { prs } = JSON.parse(out.stdout);
  expect([prs[0].pass, prs[2].head_sha, prs[2].pass]).toEqual(["started", "replacement", "waiting"]);
});

it("a switch stopped by Ctrl-C keeps the previous stack without reporting a failed step", async (ctx) => {
  const { start, log, need, ok, succeeds, threePrs, wrap } = stackSource(ctx);
  need(ctx, "diff");
  const { stack, sib, sha21, sha22 } = threePrs();
  succeeds(middle);
  succeeds([cli, "review-pr", "select", "22", "--stack", stack]);
  writeFileSync(`${stack}/pr-21/${sha21}/intent.md`, "previous notes\n");
  ok("cp", "-R", stack, `${log}/before`);
  wrap("git", `if [[ " $* " == *' switch '* ]]; then printf '\\tfile-in-the-way\\n' >&2; kill -INT "$$"; fi`);
  expect(await stoppedGather(start, middle)).toContain("file-in-the-way");
  ok("diff", "-r", `${log}/before`, stack);
  expect(ok("git", "-C", sib, "rev-parse", "HEAD")).toBe(sha22);
});

it("gather prints a command that saves the detached commit without switching or blocking the next review", (ctx) => {
  const { invoke, ok, saved, sha, work } = fixture(ctx);
  saved();
  const wt = `${work}.review-7`;
  const git = (...args: string[]) => ok("git", "-C", wt, ...args);
  git("commit", "-q", "--allow-empty", "-m", "mine");
  const mine = git("rev-parse", "HEAD");
  const result = invoke();
  expect(result.status, result.output).toBe(0);
  expect(JSON.parse(result.stdout).worktree).toBe(wt);
  expect(git("rev-parse", "HEAD")).toBe(sha);
  const path = ok("bash", "-c", 'printf %q "$1"', "bash", wt);
  const command = `git -C ${path} branch review-save-${mine} ${mine}`;
  expect(result.stderr.split("\n")).toContain(command);
  ok("bash", "-c", command);
  expect(git("rev-parse", `review-save-${mine}`)).toBe(mine);
  expect(git("branch", "--show-current")).toBe("");
  expect(git("rev-parse", "HEAD")).toBe(sha);
  saved();
});

it("a stop transferring the second snapshot names what was published and keeps the old stack files", (ctx) => {
  const { invoke, log, need, ok, succeeds, threePrs, wrap } = stackSource(ctx);
  need(ctx, "diff");
  const { stack, sha21, sha22 } = threePrs();
  succeeds(middle);
  const first = `${stack}/pr-21/${sha21}`;
  writeFileSync(`${first}/template.md`, "stale\n");
  writeFileSync(`${first}/intent.md`, "old\n");
  writeFileSync(`${stack}/pr-22/${sha22}/source/previous`, "old\n");
  ok("cp", "-R", stack, `${log}/before`);
  wrap("mv", `if [[ $* == */snapshot-22* ]]; then kill -INT "$$"; fi`);
  const out = invoke(middle);
  expect(out.code, out.output).toBe(130);
  expect(out.output).toContain("published through PR #21");
  expect(out.output).toContain("PR #22");
  expect(out.output).not.toContain("error:");
  absent(`${stack}/context.lock`, `${first}/template.md`);
  expect(text(`${first}/intent.md`).replace(/\n+$/, "")).not.toBe("old");
  for (const pr of ["pr-22", "pr-23"]) ok("diff", "-r", `${log}/before/${pr}`, `${stack}/${pr}`);
  for (const file of ["stack.json", "stack.md"])
    expect(readFileSync(`${stack}/${file}`)).toEqual(readFileSync(`${log}/before/${file}`));
});

it("Ctrl-C between two launches ends the launcher, starts no other pass and prints no report", async (ctx) => {
  const { bash, log, need, start, threePrs } = stackSource(ctx);
  need(ctx, "setsid");
  const { stack, sha21 } = threePrs();
  // Both wait for release. Only the detached pass should still be there to see it.
  bash(
    "setsid",
    `echo "$*" >>"$LOG/launched"
    echo "$$" >"$LOG/launcher"
    echo "$$" >>"$LOG/spawned"
    command -p setsid -f bash -c '
      echo "$$" >>"$LOG/spawned"
      : >"$LOG/ready"
      while [[ ! -f $LOG/release && $SECONDS -lt 30 ]]; do sleep .05; done
      [[ -f $LOG/release ]] && : >"$LOG/passed"'
    while [[ ! -f $LOG/release && $SECONDS -lt 30 ]]; do sleep .05; done`,
  );
  const child = start(["bash", "-ec", 'cd "$WORK"; exec "$@" >"$LOG/report" 2>"$LOG/err"', "owner", ...queue]);
  child.stdout.resume();
  const ended = once(child, "close");
  try {
    await vi.waitFor(() => statSync(`${log}/ready`), { timeout: 30_000 });
    child.kill("SIGINT");
    expect(await ended, text(`${log}/err`)).toEqual([null, "SIGINT"]);
    expect(text(`${log}/report`)).toBe("");
    expect(text(`${log}/launched`)).toBe(`-f ${cli} review-pr run 21 --head ${sha21} --stack ${stack}\n`);
    absent(`${stack}/context.lock`);
    const pid = Number(text(`${log}/launcher`));
    expect(() => process.kill(pid, 0)).toThrowError(expect.objectContaining({ code: "ESRCH" }));
  } finally {
    writeFileSync(`${log}/release`, "");
  }
  await vi.waitFor(() => statSync(`${log}/passed`), { timeout: 30_000 });
});

it("a gather whose first pass does not start exits with the launcher's status", (ctx) => {
  const { bash, invoke, log, threePrs } = stackSource(ctx);
  threePrs();
  // Refuse the launch itself. A worker exiting 42 after detaching would not fail the gather.
  bash("setsid", 'echo "$*" >>"$LOG/launched"; exit 42');
  const out = invoke(queue);
  expect(out.status, out.output).toBe(42);
  expect(text(`${log}/launched`).match(/\n/g)).toHaveLength(1);
});

it("a failed stack.md write leaves the previous stack, CI, notes and diff in place", (ctx) => {
  const { bash, dir, invoke, log, succeeds, threePrs } = stackSource(ctx);
  const { stack, sha21 } = threePrs();
  succeeds(middle);
  for (const ext of ["json", "md"]) copyFileSync(`${stack}/stack.${ext}`, `${log}/before.${ext}`);
  const first = `${stack}/pr-21/${sha21}`;
  const saved = {
    "pr.json": "saved PR\n",
    "intent.md": "saved notes\n",
    "source/previous": "saved source\n",
    "template.md": "saved template\n",
    "diff.patch": "saved diff\n",
    "ci.json": "[]\n",
  };
  for (const [name, value] of Object.entries(saved)) writeFileSync(`${first}/${name}`, value);
  // Block the last scratch write after preparing all three notes.
  renameSync(`${dir}/bin/gh`, `${dir}/bin/real-gh`);
  bash(
    "gh",
    `if [[ $2 == checks ]]; then for order in "$TMPDIR"/*/order.json; do mkdir -p "\${order%/*}/stack.md"; done; fi
    exec "\${0%/*}/real-gh" "$@"`,
  );
  const out = invoke(middle);
  expect(out.status, out.output).toBe(1);
  expect(out.output).toContain("could not prepare the review notes and checks for stack #21");
  for (const [name, value] of Object.entries(saved)) expect(text(`${first}/${name}`), name).toBe(value);
  for (const ext of ["md", "json"])
    expect(readFileSync(`${stack}/stack.${ext}`)).toEqual(readFileSync(`${log}/before.${ext}`));
  absent(`${stack}/context.lock`);
});

it("a middle PR gathers its 3-PR stack root to tip, diffs each PR against its parent, and a dirty worktree refuses a regather", (ctx) => {
  const { dir, fix, git, invoke, log, need, ok, srcHead, succeeds, threePrs, untouched } = stackSource(ctx);
  need(ctx, "diff");
  const { stack, sib, sha21, sha22, sha23 } = threePrs();
  const file = `${stack}/stack.json`;
  const second = `${stack}/pr-22/${sha22}`;
  const tip = `${stack}/pr-23/${sha23}`;
  const head = () => ok("git", "-C", sib, "rev-parse", "HEAD");
  function report(args: string[], cwd?: string) {
    const out = invoke(args, cwd);
    expect(out.status, out.output).toBe(0);
    return JSON.parse(out.stdout);
  }
  const main = ok("git", "-C", `${dir}/seed`, "rev-parse", "main");
  const out = report(middle);
  expect(out).toMatchObject({ stack, worktree: sib });
  expect(json(file).prs).toMatchObject([
    { number: 21, base_sha: main },
    { number: 22, base_sha: sha21 },
    { number: 23, base_sha: sha22 },
  ]);
  expect(head()).toBe(sha21);
  expect(text(`${stack}/stack.md`)).toContain("1. #21");
  expect(out.prs).toMatchObject([
    { thin: [], linear: [], pass: "waiting" },
    { thin: ["empty_body", "no_linked_issue"], linear: [], pass: "waiting" },
    { thin: [], linear: ["ENG-23"], pass: "waiting" },
  ]);
  expect(text(`${tip}/intent.md`)).toContain("Detected, not fetched: ENG-23");
  expect(report([cli, "review-pr", `${pulls}23`, "--no-run"])).toMatchObject({ stack, worktree: sib });
  expect(report([cli, "review-pr", "s2", "--no-run"]).stack).toBe(stack);
  const diff = text(`${second}/diff.patch`);
  expect(diff).toContain("S2ONLY");
  expect(diff).not.toContain("S1ONLY");
  const notes = text(`${second}/intent.md`);
  expect(notes).toContain(`commit ${sha22}`);
  expect(notes).not.toContain(`commit ${sha21}`);
  expect(notes).not.toContain(`commit ${sha23}`);
  absent(`${tip}/source/package-lock.json`);
  expect(size(`${second}/source/lib/s2.sh`)).toBeGreaterThan(0);

  succeeds([cli, "review-pr", "select", "23", "--stack", stack], ROOT);
  expect(head()).toBe(sha23);
  expect(json(file).current).toBe(23);
  expect(git("rev-parse", "HEAD")).toBe(srcHead);
  const state = report([cli, "review-pr", "state", "--stack", stack], ROOT);
  expect(state.current).toBe(23);
  expect(state.prs.map((pr: { number: number }) => pr.number)).toEqual([21, 22, 23]);
  expect(state.prs.map((pr: { thin: string[]; pass: string }) => (pr.thin.length ? "thin" : pr.pass))).toEqual([
    "waiting",
    "thin",
    "waiting",
  ]);
  expect(state.header).toContain("1. #21");
  succeeds([cli, "review-pr", "select", "22", "--stack", stack], ROOT);
  expect(head()).toBe(sha22);

  // Editing the body at the same head would overwrite the selected PR's notes.
  const body = "Adds the second slice for ENG-22.";
  const pr = `${fix}/pr-22.json`;
  writeJson(pr, { ...json(pr), body });
  function snapshot(name: string) {
    mkdirSync(`${log}/${name}`);
    ok("bash", "-ec", 'cp -Rf "$1"/stack.{json,md} "$1"/pr-* "$2/"', "snapshot", stack, `${log}/${name}`);
  }
  snapshot("before");
  const edit = `${sib}/review-pr-dirty-note`;
  writeFileSync(edit, "note\n");
  const refused = invoke(middle);
  expect(refused.status, refused.output).toBe(1);
  expect(refused.output).toContain("local changes");
  expect(text(edit)).toBe("note\n");
  expect(json(file).current).toBe(22);
  expect(head()).toBe(sha22);
  absent(`${stack}/context.lock`);
  snapshot("after");
  ok("diff", "-r", `${log}/before`, `${log}/after`);

  rmSync(edit);
  succeeds(middle);
  expect(json(file).current).toBe(21);
  expect(head()).toBe(sha21);
  expect(json(`${second}/pr.json`).body).toBe(body);
  expect(text(`${second}/intent.md`)).toContain("Detected, not fetched: ENG-22");
  untouched();
});

it("a stack cycle is an error", (ctx) => {
  const { env, fix, invoke, threePrs, untouched } = stackSource(ctx);
  const { sha21, sha22 } = threePrs();
  function cycle(number: number, sha: string, head: string, base: string) {
    const listed = { number, baseRefName: `cycle-${base}`, headRefName: `cycle-${head}`, url: `${pulls}${number}` };
    writeJson(`${fix}/pr-${number}.json`, {
      ...listed,
      title: `cycle ${head}`,
      body: head,
      author: { login: "dana" },
      isDraft: false,
      headRefOid: sha,
      baseRefOid: sha,
      closingIssuesReferences: [],
      files: [],
      statusCheckRollup: [],
    });
    writeJson(`${fix}/list-head-cycle-${head}.json`, [listed]);
  }
  cycle(51, sha21, "a", "b");
  cycle(52, sha22, "b", "a");
  const before = new Set(readdirSync(env.TMPDIR!));
  const out = invoke([cli, "review-pr", `${pulls}51`]);
  expect(out.status, out.output).toBeGreaterThan(0);
  expect(out.output).toContain("cycle");
  expect(readdirSync(env.TMPDIR!).filter((name) => !before.has(name))).toEqual([]);
  untouched();
});

it("no checkout around: fallback sibling, rollup CI and a queued head left behind", (ctx) => {
  const { dir, docsPr, env, home, invoke, ok, pr, succeeds } = closeFixture(ctx, "up");
  const old = docsPr();

  const reviews = `${env.XDG_STATE_HOME}/bercail/reviews/github.com/acme/remote-only`;
  const stack = `${reviews}/stack-8`;
  const checkout = `${home}/Work/acme-remote-only`;
  const head = () => ok("git", "-C", `${checkout}.review-8`, "rev-parse", "HEAD");
  const args = [cli, "review-pr", "https://github.com/acme/remote-only/pull/8"];
  mkdirSync(reviews, { recursive: true });
  mkdirSync(`${home}/Work`, { recursive: true });
  writeFileSync(`${home}/Work/remote-only`, "occupied\n");
  env.FAKE_NO_CHECKS = "1";
  const first = invoke(args, "/");
  delete env.FAKE_NO_CHECKS;
  expect(first.status, first.output).toBe(0);
  expect(statSync(checkout).isDirectory()).toBe(true);
  expect(head()).toBe(old);
  expect(JSON.parse(first.stdout).prs[0].ci).toEqual({ fail: 1 });

  // A pass on the old head holds the stack's only worktree in place.
  const next = ok(
    "bash",
    "-ec",
    "cd seed && git switch -q docs && echo again >>README && git commit -qam again && git rev-parse HEAD",
  );
  ok("git", "-C", `${dir}/seed`, "push", "-q", env.REMOTE!, "HEAD:refs/pull/8/head");
  pr("Docs", "", [], 8, next);
  symlinkSync(String(process.pid), `${stack}/context.lock`);
  const busy = invoke(args);
  expect(busy.status, busy.output).toBeGreaterThan(0);
  expect(busy.stderr).toContain("the review stack is busy");
  expect(head()).toBe(old);
  rmSync(`${stack}/context.lock`);
  succeeds(args);
  expect(head()).toBe(next);
  expect(size(`${stack}/pr-8/${next}/intent.md`)).toBeGreaterThan(0);

  const queued = invoke([cli, "review-pr", "run", "8", "--head", old, "--stack", stack], ROOT);
  expect(queued.status, queued.output).toBeGreaterThan(0);
  expect(json(`${stack}/pr-8/${old}/run.json`).reason).toContain("not the gathered head");
  absent(`${stack}/pr-8/${next}/run.json`);
});

function listed(number: number, baseRefName: string, headRefName: string, isCrossRepository = false) {
  return { number, baseRefName, headRefName, isCrossRepository, url: `${pulls}${number}` };
}

function discovery({ dir, env, fix, invoke, ok, work }: ReturnType<typeof fixture>) {
  const seed = (...args: string[]) => ok("git", "-C", `${dir}/seed`, ...args);
  const main = seed("rev-parse", "main");
  const reviews = `${env.XDG_STATE_HOME}/bercail/reviews/github.com/acme/widgets`;
  function pr(
    number: number,
    baseRefName: string,
    headRefName: string,
    title: string,
    body: string,
    fields: {
      isCrossRepository?: boolean;
      baseRefOid?: string;
      headRefOid?: string;
      closingIssuesReferences?: object[];
    } = {},
  ) {
    writeJson(`${fix}/pr-${number}.json`, {
      number,
      title,
      body,
      url: `${pulls}${number}`,
      author: { login: "dana" },
      isDraft: false,
      baseRefName,
      headRefName,
      headRefOid: main,
      baseRefOid: main,
      closingIssuesReferences: [],
      files: [{ path: `lib/${headRefName}.sh`, additions: 1, deletions: 0, changeType: "ADDED" }],
      statusCheckRollup: [],
      ...fields,
    });
    return listed(number, baseRefName, headRefName, fields.isCrossRepository);
  }
  function crossRepoPrs() {
    const feat = pr(71, "main", "feat", "Internal feat", "An internal PR.", { isCrossRepository: false });
    const fork = pr(72, "main", "main", "Cross fork", "From a fork.", { isCrossRepository: true });
    pr(73, "main", "develop", "Develop", "Based on develop.", { isCrossRepository: false });
    writeJson(`${fix}/list-base-main.json`, [listed(99, "main", "other"), feat]);
    writeJson(`${fix}/list-head-main.json`, [fork]);
  }
  function discover(number: number) {
    const out = invoke(
      [
        "node",
        `${ROOT}/tests/review_source_probe.ts`,
        "discover",
        "github.com/acme/widgets",
        `${fix}/pr-${number}.json`,
        work,
        `${dir}/sync`,
        "gh",
      ],
      ROOT,
    );
    expect(out.status, out.output).toBe(0);
    return { order: JSON.parse(out.stdout), stderr: out.stderr };
  }
  return { main, reviews, seed, pr, crossRepoPrs, discover };
}

it("a branched stack or duplicate heads review only the entry PR", (ctx) => {
  const f = fixture(ctx);
  const { fix, invoke } = f;
  const { discover, pr, reviews } = discovery(f);
  const root = pr(41, "main", "fork-a", "Fork root", "Root of a fork.");
  const mid = pr(42, "fork-a", "up-b", "Fork mid", "Middle of a fork.");
  const leaf = pr(44, "up-b", "up-b2", "Fork leaf", "Leaf of a fork.");
  writeJson(`${fix}/list-base-fork-a.json`, [mid, listed(43, "fork-a", "up-c")]);
  writeJson(`${fix}/list-head-fork-a.json`, [root]);
  writeJson(`${fix}/list-head-up-b.json`, [mid]);
  writeJson(`${fix}/list-base-up-b.json`, [leaf]);
  function alone(number: number) {
    const { order, stderr } = discover(number);
    expect(order.numbers).toEqual([number]);
    expect(stderr).toContain(`branched stack; reviewing PR #${number} alone`);
  }
  for (const number of [42, 44, 41]) alone(number);

  pr(47, "twin-head", "feat47", "Twin", "Two parents.");
  writeJson(`${fix}/list-head-twin-head.json`, [listed(48, "main", "twin-head"), listed(49, "main", "twin-head")]);
  alone(47);

  const out = invoke([cli, "review-pr", `${pulls}42`, "--no-run"]);
  expect(out.status, out.output).toBe(0);
  expect(JSON.parse(out.stdout).stack).toBe(`${reviews}/stack-42`);
  absent(`${reviews}/stack-41`);
});

it("trunk is origin/HEAD: cross-repo children stay and a develop root keeps its trunk", (ctx) => {
  const f = fixture(ctx);
  const { fix, log } = f;
  const { crossRepoPrs, discover, pr } = discovery(f);
  crossRepoPrs();
  writeFileSync(`${log}/gh`, "");
  expect(discover(71).order.numbers).toEqual([71]);
  expect(text(`${log}/gh`)).not.toContain("--head main");
  expect(discover(72).order.numbers).toEqual([72]);
  expect(discover(73).order.numbers).toEqual([73]);

  const parent = pr(81, "main", "feat81", "Feat parent", "Parent.");
  const child = pr(82, "feat81", "forkfeat", "Fork child", "Child.", { isCrossRepository: true });
  writeJson(`${fix}/list-head-feat81.json`, [parent]);
  writeJson(`${fix}/list-base-feat81.json`, [child]);
  for (const number of [82, 81]) expect(discover(number).order.numbers).toEqual([81, 82]);

  const release = pr(91, "develop", "rel91", "Release", "Release train.");
  const next = pr(92, "rel91", "rel92", "On release", "Child of the release.");
  writeJson(`${fix}/list-head-rel91.json`, [release]);
  writeJson(`${fix}/list-base-rel91.json`, [next]);
  for (const number of [91, 92]) expect(discover(number).order).toMatchObject({ numbers: [91, 92], trunk: "develop" });
});

it("graphite: a 5-PR stack syncs only in a private clone and a fork entry reviews alone", (ctx) => {
  const f = stackSource(ctx);
  const { bash, dir, env, fix, git, invoke, log, ok, untouched, work } = f;
  const { crossRepoPrs, main, pr, reviews, seed } = discovery(f);
  crossRepoPrs();
  seed("switch", "-q", "main");
  let prev = main;
  for (let i = 1; i <= 5; i++) {
    const name = `g${i}`;
    const number = 30 + i;
    const parent = i === 1 ? "main" : `g${i - 1}`;
    seed("switch", "-qc", name);
    writeFileSync(`${dir}/seed/${name}.txt`, `G${i}\n`);
    seed("add", `${name}.txt`);
    seed("commit", "-qm", name);
    const head = seed("rev-parse", "HEAD");
    seed("push", "-q", env.REMOTE!, `HEAD:refs/pull/${number}/head`);
    pr(number, parent, name, `Graphite ${i}`, i === 2 ? "" : `Graphite slice ${i}.`, {
      headRefOid: head,
      baseRefOid: prev,
      closingIssuesReferences: i === 2 ? [] : json(`${fix}/pr-7.json`).closingIssuesReferences,
    });
    prev = head;
    // gt 1.8.6 leaves Children: empty even for a parent. Only the drawing shows a fork.
    writeFileSync(
      `${fix}/gt-info-${name}`,
      `${name}\n\nPR #${number} graphite\n\nParent: ${parent}\nChildren:\n\ncommit abc\n`,
    );
  }
  writeFileSync(
    `${fix}/gt-log`,
    `◯                        g5
◯                        g4
◉                        g3
◯                        g2
◯                        g1
◯                        main
`,
  );
  bash(
    "gt",
    `printf '%s\\n' "$*" >>"$LOG/gt"
    cwd="" branch="" prev=""
    for a in "$@"; do
      [[ $prev == --cwd ]] && cwd="$a"
      [[ $prev == --branch ]] && branch="$a"
      prev="$a"
    done
    if [[ $cwd == "$WORK" || $cwd == "$WORK/"* ]]; then
      echo "gt must not run against the source checkout" >&2
      exit 3
    fi
    case "$1" in
      get) git -C "$cwd" branch -f "$2" HEAD ;;
      log)
        cur="$(git -C "$cwd" branch --show-current)" || exit 1
        if [[ -n $cur && -f $FIX/gt-log-$cur ]]; then cat "$FIX/gt-log-$cur"
        else cat "$FIX/gt-log"; fi ;;
      branch)
        [[ -f $FIX/gt-info-$branch ]] || { echo "no gt info for $branch" >&2; exit 2; }
        cat "$FIX/gt-info-$branch" ;;
      *) echo "fake gt: $*" >&2; exit 2 ;;
    esac`,
  );
  function review(number: number) {
    const out = invoke([cli, "review-pr", `${pulls}${number}`, "--no-run"]);
    expect(out.status, out.output).toBe(0);
    return { report: JSON.parse(out.stdout), stderr: out.stderr };
  }
  const common = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  const config = `${git(...common)}/.graphite_repo_config`;
  git("update-ref", "refs/branch-metadata/g1", "HEAD");
  writeFileSync(config, '{"trunk":"main"}\n');
  writeFileSync(`${log}/gt`, "");
  const { report } = review(33);
  rmSync(config);
  expect(report.stack).toBe(`${reviews}/stack-31`);
  const stack = json(`${reviews}/stack-31/stack.json`);
  expect(stack.prs.map((pr: { number: number }) => pr.number)).toEqual([31, 32, 33, 34, 35]);
  expect(stack).toMatchObject({ via: "graphite", trunk: "main" });
  expect(report.prs[1].thin).toEqual(["empty_body", "no_linked_issue"]);
  const calls = text(`${log}/gt`);
  for (const arg of ["--no-checkout", "--remote-upstack", "--no-restack", "get g1 ", "gt-sync"])
    expect(calls).toContain(arg);
  expect(calls).not.toContain(work);

  writeFileSync(config, '{"trunk":"main"}\n');
  expect(review(72).report.prs).toMatchObject([{ number: 72 }]);
  expect(text(`${log}/gt`)).toBe(calls);

  // The leaf's log omits the sibling. The second log, from the root, shows the fork.
  pr(61, "groot", "gleaf", "gt leaf", "Leaf of a graphite fork.");
  writeFileSync(
    `${fix}/gt-log-gleaf`,
    `◯                        gleaf
◯                        groot
◯                        main
`,
  );
  writeFileSync(
    `${fix}/gt-log-groot`,
    `◯                        gleaf
│ ◯                      gsib
◯─┘                      groot
◯                        main
`,
  );
  const fork = review(61);
  expect(fork.stderr).toContain("branched stack; reviewing PR #61 alone");
  expect(fork.report.prs).toMatchObject([{ number: 61 }]);
  expect(fork.report.stack).toBe(`${reviews}/stack-61`);
  expect(json(`${reviews}/stack-61/stack.json`).via).toBe("github");
  expect(text(`${log}/gt`)).toContain("get groot ");
  rmSync(config);
  git("update-ref", "-d", "refs/branch-metadata/g1");
  expect(ok("git", "-C", `${reviews}/gt-sync`, ...common)).not.toBe(git(...common));
  untouched();
});

it("close from the review worktree removes it, the desk, the run dir and the space, and nothing of yours; again is a no-op", (ctx) => {
  const { env, gatherSpace, git, log, registered, review, stack, succeeds, untouched } = stackSource(ctx);
  gatherSpace(noRun, "/");
  const refs = git("for-each-ref");
  writeFileSync(`${log}/herdr`, "");
  writeFileSync(`${log}/hc`, "");
  succeeds(close, review);
  absent(review, stack);
  expect(registered()).not.toContain("widgets.review-7");
  expect(json(env.HERDR_STATE!).spaces).toMatchObject([{ id: "s0" }]);
  expect(text(`${log}/hc`)).toContain("kill t-desk");
  expect(text(`${log}/herdr`).match(/^do .*/gm)).toEqual(["do space.close --id s1 --confirmed true"]);
  expect(git("for-each-ref")).toBe(refs);
  untouched();
  expect(succeeds(close7)).toContain("nothing to close for PR #7");
  expect(succeeds([...close, "--stack", stack], "/")).toContain("nothing to close");
});

it("close refuses a worktree with local changes, and --force drops them; without the Herdr app the rest still goes", async (ctx) => {
  const { git, kept, refuses, review, stack, succeeds } = await reviewed7(ctx);
  const before = git("status", "--porcelain");
  writeFileSync(`${review}/note`, "note\n");
  const out = refuses(close7);
  expect(out).toContain("local changes");
  expect(out).toContain("--force");
  kept();
  expect(statSync(`${review}/note`).isFile()).toBe(true);
  expect(succeeds([...close, url, "--force"])).not.toContain("by hand");
  absent(review, stack);
  expect(git("status", "--porcelain")).toBe(before);
});

it("close with the Herdr app down removes the worktree and run dir and says the space is left to close by hand", (ctx) => {
  const { env, review, stack, succeeds } = space7(ctx);
  delete env.FAKE_HERDR_UP;
  expect(succeeds(close7)).toContain("close the review space there by hand");
  absent(review, stack);
});

it("close --stack with no value prints the close usage and removes nothing", async (ctx) => {
  const { kept, refuses, review } = await reviewed7(ctx);
  expect(refuses([...close, "--stack"], review)).toContain(
    "usage: bercail review-pr close [<PR url> | N] [--stack DIR] [--force]",
  );
  kept();
});

it("close in the background, interrupted alone during space lookup, releases the lock without removing anything", async (ctx) => {
  const { env, kept, lock, log, stack, start } = space7(ctx);
  // Bash starts an async command with INT ignored. Signal only that job while ls holds it in close.
  const caller = `cd "$ROOT"
    HOLD_LIST=1 "$@" & pid=$!
    until [[ -f $LOG/listing ]]; do
      [[ $SECONDS -lt 30 && $(jobs -pr) == "$pid" ]] || exit 1
      sleep .05
    done
    [[ $(jobs -pr) == "$pid" ]]
    kill -INT "$pid"
    touch "$LOG/release"
    wait "$pid"`;
  const child = start(["bash", "-ec", caller, "caller", ...close, "--stack", stack]);
  child.stdout.resume();
  expect(await once(child, "close")).toEqual([130, null]);
  expect(statSync(`${log}/release`).isFile()).toBe(true);
  absent(lock);
  kept();
  expect(json(env.HERDR_STATE!).spaces).toHaveLength(2);
});

it("close with a failing herdr-app ls still removes the worktree and run dir, and names the space it left", (ctx) => {
  const { env, review, stack, succeeds } = space7(ctx);
  env.FAKE_HERDR_LS_FAIL = "1";
  const out = succeeds(close7);
  expect(out).toContain("removed worktree");
  expect(out).toContain("removed run dir");
  expect(out).toContain("close the review space and its desk there by hand");
  absent(review, stack);
});

it("close refuses while a gather, a pass, an open or the desk's summary or start runs, and removes nothing", async (ctx) => {
  const { kept, refuses, sha, stack } = await reviewed7(ctx);
  for (const name of ["context", `pr-7/${sha}/pass`, `pr-7/${sha}/open`, "summary", "desk-init"]) {
    const lock = `${stack}/${name}.lock`;
    symlinkSync(String(process.pid), lock);
    expect(refuses(close7), name).toMatch(/try again when it ends|let it end, then close/);
    kept();
    rmSync(lock);
  }
});

it("close removes only a worktree review-pr made for this stack, and only a run dir under the reviews root", async (ctx) => {
  const { dir, env, file, git, kept, log, ok, refuses, review, sha, stack, work } = await reviewed7(ctx);
  const reviews = `${env.XDG_STATE_HOME}/bercail/reviews`;
  const repo = `${reviews}/github.com/acme/widgets`;
  const marker = `${ok("git", "-C", review, "rev-parse", "--absolute-git-dir")}/bercail-review-stack`;
  writeFileSync(marker, `${repo}/stack-8\n`);
  expect(refuses(close7)).toContain("not this stack's review worktree");
  kept();
  writeFileSync(marker, `${stack}\n`);

  const saved = `${log}/stack.saved`;
  copyFileSync(file, saved);
  writeJson(file, { ...json(saved), worktree: work });
  expect(refuses([...close, "--stack", stack, "--force"], "/")).toContain("main checkout");
  expect(statSync(`${work}/README`).isFile()).toBe(true);
  kept();
  copyFileSync(saved, file);

  ok("git", "-C", review, "commit", "-q", "--allow-empty", "-m", "mine");
  expect(refuses(close7)).toContain("on no branch");
  kept();
  ok("git", "-C", review, "switch", "-q", "--detach", sha);
  expect(refuses([...close, "--stack", `${stack}/pr-7`], "/")).toContain("not a review run dir");

  const other = `${reviews}/ghe.example.com/acme`;
  mkdirSync(other, { recursive: true });
  renameSync(repo, `${other}/widgets`);
  git("remote", "set-url", "origin", "https://github.com/acme/widgets.git");
  expect(refuses(close7)).toContain("no review of this checkout's repo");
  expect(statSync(review).isDirectory()).toBe(true);
  renameSync(`${other}/widgets`, repo);
  expect(refuses(close7, "/")).toContain("pass the PR url");
  kept();

  const stray = `${dir}/stray/stack-7`;
  mkdirSync(stray, { recursive: true });
  copyFileSync(saved, `${stray}/stack.json`);
  expect(refuses([...close, "--stack", stray, "--force"], "/")).toContain("not a review run dir");
  expect(statSync(`${stray}/stack.json`).isFile()).toBe(true);
  kept();
});

it("close by a middle PR closes its whole stack; a worktree on a PR's branch goes and the branch stays; a worktree already gone is unregistered", (ctx) => {
  const { gatherSpace, git, ok, other, registered, review, stack, succeeds, threePrs, untouched } = stackSource(ctx);
  const { stack: root, sib, sha23 } = threePrs();
  gatherSpace(middle);
  succeeds([cli, "review-pr", "checkout", "23", "--stack", root], ROOT);
  expect(ok("git", "-C", sib, "symbolic-ref", "--short", "HEAD")).toBe("s3");
  const out = succeeds([...close, "22"]);
  absent(sib, root);
  expect(git("rev-parse", "s3")).toBe(sha23);
  expect(out).toContain("branch s3 stays");
  untouched();

  // Deleted by hand: git still lists it until close.
  gatherSpace(noRun);
  rmSync(review, { recursive: true });
  succeeds(close7);
  expect(registered()).not.toContain("widgets.review-7");
  absent(stack);
  expect(statSync(other).isDirectory()).toBe(true);
});
