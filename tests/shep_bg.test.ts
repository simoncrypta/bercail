import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT, writeJson } from "./shell.ts";
import { read, shep } from "./shep.ts";

// bd knows bc-1 only in repo. hc logs run's argv and answers get/ls from the env.
function background(ctx: TestContext) {
  const shell = shep(ctx);
  const { dir, stub, env, checked, command } = shell;
  const repo = join(dir, "repo");
  const calls = join(dir, "hc-run");
  mkdirSync(repo);
  env.REPO = repo;
  env.HC_RUN_LOG = calls;
  stub(
    "bd",
    `if [ "$PWD" = "$REPO" ] && [ "$1 $2" = 'show bc-1' ]; then
      printf '%s\\n' '[{"id":"bc-1","title":"Wait for CI on PR 12,\\nthen merge it."}]'
    else
      echo '{"error":"no issues found matching the provided IDs","schema_version":1}'
      exit 1
    fi`,
  );
  stub(
    "hc",
    `case "$1" in
    get) [ "$2" = "$HC_LIVE" ] || { echo '{"error":{"kind":"not_found"}}'; exit 5; }
         echo '{"state":"live"}' ;;
    ls) echo "$HC_LS" ;;
    run) printf '%s\\n' "$@" >"$HC_RUN_LOG"
         while [ "$#" -gt 0 ] && [ "$1" != --name ]; do shift; done
         printf '{"address":"t20","agent":"env","cwd":"/x","name":"%s","state":"live","turn":0}\\n' "$2" ;;
  esac`,
  );
  const bg = (issue = "bc-1", cwd = repo) => JSON.parse(checked("bg", "--issue", issue, "--cwd", cwd));
  function refused(...args: string[]) {
    const result = command("bg", ...args);
    expect(result.status, result.output).toBe(args.length ? 1 : 2);
    return result.output.trimEnd();
  }
  return { ...shell, repo, calls, bg, refused };
}

it("shep bg runs bash and shep_wait on the lead's guard as shep-bg, with no lead skills and one assigned issue", (ctx) => {
  const { repo, calls, share, state, guard, bg } = background(ctx);
  const title = "Wait for CI on PR 12, then merge it";
  expect(bg()).toEqual({ address: "t20", name: "shep-bg-bc-1", cwd: "/x", issue: "bc-1", issue_title: title });
  expect(read(calls).trimEnd().split("\n")).toEqual([
    "run",
    "--bg",
    "--json",
    "--name",
    "shep-bg-bc-1",
    "--cwd",
    repo,
    "--outlive-parent",
    "--no-notify",
    "--rm",
    "--label",
    "bercail.role=agent",
    "--label",
    "bercail.shep=bg",
    "--label",
    "bercail.issue=bc-1",
    "--label",
    `bercail.issue_title=${title}`,
    "--",
    "env",
    "-u",
    "ANTHROPIC_API_KEY",
    "-u",
    "ANTHROPIC_BASE_URL",
    "-u",
    "ANTHROPIC_AUTH_TOKEN",
    "-u",
    "BERCAIL_SHEP_INBOX",
    "BERCAIL_ROLE=shep-bg",
    "BERCAIL_ISSUE=bc-1",
    `BERCAIL_BG_BRIEF=${share}/BACKGROUND.md`,
    `BERCAIL_SHEP_STATE=${state}`,
    `BERCAIL_BG_MAIN=${repo}`,
    `BERCAIL_ISSUE_TITLE=${title}`,
    "TERM=xterm-256color",
    "COLORTERM=truecolor",
    "bercail-desk-agent",
    "--prompt",
    `Your job is beads issue bc-1: ${title}. Run \`bd show bc-1\` (read its comments too) and do exactly what it describes, then stop.`,
    "pi",
    "--model",
    "fake/lead:high",
    "-e",
    "npm:pi-claude-bridge@0.12.0",
    "-e",
    "/x/fallback.ts",
    "-e",
    "/x/web-search.ts",
    "-e",
    guard,
    "-e",
    `${share}/pi/background.ts`,
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-approve",
    "--tools",
    "read,grep,find,ls,bash,shep_wait,web_search,web_ask",
    "--system-prompt",
    `${share}/BACKGROUND.md`,
  ]);
});

it("shep bg runs on the GPT model deploy resolved, else Fable, else the lead's", (ctx) => {
  const { bg, calls, lead } = background(ctx);
  const fable = "claude-bridge/claude-fable-5-2#high";
  function model(gpt: string, fallback: string) {
    writeFileSync(
      join(dirname(lead), "models"),
      `claude=claude-bridge/claude-opus-5-5#high\nfable=${fallback}\ngpt=${gpt}\n`,
    );
    bg();
    return read(calls);
  }
  expect(model("openai/gpt-6.3-astra#high", fable)).toContain("\npi\n--model\nopenai/gpt-6.3-astra:high\n-e\n");
  expect(model("", fable)).toContain("\npi\n--model\nclaude-bridge/claude-fable-5-2:high\n-e\n");
  expect(model("", "")).toContain("\npi\n--model\nfake/lead:high\n-e\n");
});

function planUsage(ctx: TestContext) {
  const { home, lead, bg, calls } = background(ctx);
  const dir = join(home, ".local/state/omarchy/agents/usage");
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const usage = (plan: string, limits: object[], more: object = {}) =>
    writeJson(join(dir, `${plan}.json`), { limits, limitsStale: false, limitsFetchedAt: now, ...more });
  const pin = (line: string) => writeFileSync(join(dirname(lead), "models"), `${line}\n`);
  return { bg, calls, pin, usage, now };
}

it("shep bg takes its first deployed model before GPT", (ctx) => {
  const { bg, calls, pin } = planUsage(ctx);
  pin("gpt=openai/gpt-6.3-astra#high\nlist_shep=fake/main\nlist_background=fake/worker:low fake/other");
  bg();
  expect(read(calls)).toContain("\npi\n--model\nfake/worker:low\n-e\n");
});

it("shep bg starts on GPT even when limited and reports the last reset of its full plan windows", (ctx) => {
  const { bg, calls, pin, usage, now } = planUsage(ctx);
  const resetsAt = new Date(now + 86_400_000).toISOString();
  usage("codex", [
    { label: "Weekly", percent: 1, resetsAt },
    { label: "Session", percent: 1, resetsAt: new Date(now + 3_600_000).toISOString() },
    { label: "Monthly", percent: 0.999, resetsAt: new Date(now + 172_800_000).toISOString() },
  ]);
  for (const provider of ["openai", "openai-codex"]) {
    const model = `${provider}/gpt-6.3-astra:high`;
    pin(`gpt=${provider}/gpt-6.3-astra#high`);
    expect(bg()).toMatchObject({ address: "t20", limited: { model, resetsAt } });
    expect(read(calls)).toContain(`\npi\n--model\n${model}\n`);
  }
});

it("shep bg counts Fable Weekly only for Fable", (ctx) => {
  const { bg, pin, usage, now } = planUsage(ctx);
  const resetsAt = new Date(now + 60_000).toISOString();
  usage("claude", [{ label: "Fable Weekly", title: "Fable Weekly", percent: 1, resetsAt }]);
  pin("fable=claude-bridge/claude-opus-5-5#high");
  expect(bg()).not.toHaveProperty("limited");
  pin("fable=claude-bridge/claude-fable-5-2#high");
  expect(bg().limited).toEqual({ model: "claude-bridge/claude-fable-5-2:high", resetsAt });
});

it("shep bg counts an Astra title or exact model id alongside the plan, not a different version", (ctx) => {
  const { bg, pin, usage, now } = planUsage(ctx);
  const titled = (title: string) => ({ label: title, title, percent: 1 });
  const plan = { label: "Session", percent: 1, resetsAt: new Date(now + 60_000).toISOString() };
  pin("gpt=openai/gpt-6.3-astra#high");
  usage("codex", [titled("GPT 6.2 Astra Session"), titled("Sol")]);
  expect(bg()).not.toHaveProperty("limited");
  for (const title of ["Astra Monthly", "gpt-6.3-astra", "GPT 6.3 Astra Session"]) {
    usage("codex", [plan, titled(title)]);
    expect(bg().limited, title).toEqual({ model: "openai/gpt-6.3-astra:high", resetsAt: null });
  }
});

it("shep bg warns only for the worker's fresh, full plan and leaves an unknown reset null", (ctx) => {
  const { bg, pin, usage, now } = planUsage(ctx);
  const full = { label: "Session", percent: 1 };
  pin("gpt=openai/gpt-6.3-astra#high");
  usage("claude", [
    { ...full, resetsAt: null },
    { label: "Weekly", percent: 1, resetsAt: new Date(now + 60_000).toISOString() },
  ]);
  expect(bg()).not.toHaveProperty("limited");
  for (const more of [
    { limitsStale: true },
    { limitsFetchedAt: now - 36 * 60_000 },
    { limitsFetchedAt: now + 60_000 },
    { limitsFetchedAt: "unknown" },
  ]) {
    usage("codex", [full], more);
    expect(bg(), JSON.stringify(more)).not.toHaveProperty("limited");
  }
  usage("codex", [
    { ...full, percent: 0.999 },
    { ...full, percent: 2 },
    { ...full, resetsAt: new Date(now - 1).toISOString() },
    { ...full, title: "One model only" },
  ]);
  expect(bg()).not.toHaveProperty("limited");
  for (const provider of ["claude-bridge", "pi-claude-cli"]) {
    const model = `${provider}/claude-fable-5-2`;
    pin(`fable=${model}`);
    expect(bg().limited).toEqual({ model, resetsAt: null });
  }
});

it("shep bg refuses a live duplicate, an issue bd does not know there, and no issue", (ctx) => {
  const { dir, repo, env, calls, refused } = background(ctx);
  env.HC_LIVE = "shep-bg-bc-1";
  expect(refused("--issue", "bc-1", "--cwd", repo)).toMatch(/shep-bg-bc-1 is already running.*hc kill shep-bg-bc-1/);
  delete env.HC_LIVE;
  const unknown = refused("--issue", "bc-1");
  expect(unknown).toContain(`bd does not know bc-1 in ${dir}`);
  expect(unknown).toContain("--cwd");
  expect(refused()).toContain("usage: bercail shep bg --issue ID");
  expect(existsSync(calls)).toBe(false);
});

it("shep bg keys a trail's worker by main checkout, not by the trail number alone", (ctx) => {
  const { dir, env, stub, run, calls, bg, refused } = background(ctx);
  const repo = join(dir, "app");
  let other = join(dir, "other/app");
  // The worker name keeps only four hex digits; don't let the fixtures collide.
  const hash = (path: string) => createHash("sha256").update(path).digest("hex").slice(0, 4);
  while (hash(other) === hash(repo)) other = `${dirname(other)}x/app`;
  function git(cwd: string, ...args: string[]) {
    const result = run(["git", "-C", cwd, ...args]);
    expect(result.status, result.output).toBe(0);
  }
  for (const [cwd, project] of [
    [repo, "proj"],
    [other, "proj2"],
  ] as const) {
    mkdirSync(cwd, { recursive: true });
    git(cwd, "init", "-q");
    git(cwd, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "base", "--allow-empty");
    git(cwd, "remote", "add", "origin", `entire://entire.example/et/${project}/app`);
  }
  env.ENTIRE_BIN = join(dir, "bin/entire");
  stub(
    "entire",
    `case "$1 $2 $3" in
    'repo view --json') echo '{"id":"R-app"}' ;;
    'trail show 3') echo '{"number":3,"id":"T3","title":"Wait for the trail gates","status":"open","phase":"planning","repoIds":["R-app"],"changes":[]}' ;;
    *) echo "project trail #$3 not found in et/proj" >&2; exit 1 ;;
  esac`,
  );
  const name = `shep-bg-app-${hash(repo)}-trail-3`;
  expect(bg("trail:3", repo)).toMatchObject({ name, issue: "trail:3", issue_title: "Wait for the trail gates" });
  expect(read(calls)).toContain("\nbercail.issue=trail:3\n");
  expect(read(calls)).toContain("Run `bercail job show trail:3` (its body and comments)");
  git(repo, "worktree", "add", "-qb", "wait", `${repo}.wait`);
  env.HC_LIVE = name;
  expect(refused("--issue", "trail:3", "--cwd", `${repo}.wait`)).toContain(`${name} is already running`);
  expect(bg("trail:3", other).name).toBe(`shep-bg-app-${hash(other)}-trail-3`);
  delete env.HC_LIVE;
  expect(refused("--issue", "trail:8", "--cwd", repo)).toBe(
    `bercail shep: Entire has no trail:8 for ${repo} (bercail job show trail:8 --repo ${repo}); run it from the job's repo or pass --cwd`,
  );
});

it("shep bg says Entire has no trail only when Entire says so, or it is another repo's", (ctx) => {
  const { dir, repo, env, stub, run, refused, calls } = background(ctx);
  expect(run(["git", "init", "-q", repo]).status).toBe(0);
  env.ENTIRE_BIN = join(dir, "bin/entire");
  function answer(show: string, view = `echo '{"id":"R-app"}'`) {
    stub("entire", `case "$1" in repo) ${view} ;; *) ${show} ;; esac`);
    return refused("--issue", "trail:3", "--cwd", repo);
  }
  const none = "Entire has no trail:3";
  expect(answer("echo 'project trail #3 not found in et/proj' >&2; exit 1")).toContain(none);
  expect(answer(`echo '{"number":3,"repoIds":["R-other"]}'`)).toContain(none);
  for (const [said, show, view] of [
    ["dial tcp: no route to host", "echo 'dial tcp: no route to host' >&2; exit 1"],
    ["did not return trail 3", `echo '{"error":"token expired"}'`],
    ["a title that is not text", `echo '{"number":3,"title":5,"repoIds":["R-app"]}'`],
    ["did not say which repos it belongs to", `echo '{"number":3}'`],
    ["returned no repo id", `echo '{"number":3,"repoIds":["R-app"]}'`, `echo '{"error":"token expired"}'`],
  ]) {
    const output = answer(show, view);
    expect(output).toContain(said);
    expect(output).not.toContain("Entire has no");
  }
  expect(refused("--issue", "trail:3", "--cwd", dir)).toContain(`git cannot read ${dir}: fatal: not a git repository`);
  expect(existsSync(calls)).toBe(false);
});

it("shep bg gives Entire 20 seconds, then ends it and its helpers, TERM ignored or not", (ctx) => {
  const { dir, repo, env, stub, run, refused } = background(ctx);
  expect(run(["git", "init", "-q", repo]).status).toBe(0);
  env.ENTIRE_BIN = join(dir, "bin/entire");
  env.HELPER = join(dir, "helper");
  stub("entire", `trap '' TERM; sleep 60 & echo $! >"$HELPER"; wait`);
  const since = Date.now();
  expect(refused("--issue", "trail:3", "--cwd", repo)).toBe(
    `bercail shep: Entire gave no answer for trail:3 in ${repo} within 20 seconds`,
  );
  expect(Date.now() - since).toBeLessThan(40_000);
  expect(() => process.kill(Number(read(env.HELPER ?? "")), 0)).toThrow();
});

it("shep bg reads the trail of the --cwd repo, whatever repo GIT_DIR names", (ctx) => {
  const { dir, repo, env, stub, run, bg } = background(ctx);
  const other = join(dir, "other");
  for (const path of [repo, other]) expect(run(["git", "init", "-q", path]).status).toBe(0);
  stub(
    "entire",
    `[ "$1" = trail ] || { echo '{"id":"R"}'; exit; }
    echo '{"number":3,"title":"In '"\${PWD##*/}"'","repoIds":["R"]}'`,
  );
  Object.assign(env, { ENTIRE_BIN: join(dir, "bin/entire"), GIT_DIR: join(other, ".git") });
  expect(bg("trail:3").issue_title).toBe("In repo");
});

it("shep bg starts from a folder that is gone given a full --cwd, and asks for one when not", (ctx) => {
  const { repo, run, calls } = background(ctx);
  const gone = (...args: string[]) =>
    run(
      ["bash", "-c", `mkdir gone && cd gone && rmdir ../gone && exec "$@"`, "gone"].concat(
        join(ROOT, "bin/bercail"),
        "shep",
        "bg",
        "--issue",
        "bc-1",
        ...args,
      ),
    );
  for (const args of [[], ["--cwd", "."], ["--cwd", "../repo"]]) {
    const refusal = gone(...args);
    expect(refusal.status).toBe(1);
    expect(refusal.output).toContain("the folder this runs in is gone; pass the repo's full path with --cwd");
  }
  expect(existsSync(calls)).toBe(false);
  expect(gone("--cwd", repo).status).toBe(0);
  expect(read(calls)).toContain(`\n--cwd\n${repo}\n`);
});

it("shep bg cuts a long title in the label, and ends the prompt's sentence at the cut", (ctx) => {
  const { stub, bg, calls } = background(ctx);
  stub("bd", `echo '[{"id":"bc-1","title":"${"word ".repeat(20)}"}]'`);
  const title = `${"word ".repeat(11)}word…`;
  expect(bg().issue_title).toBe(title);
  expect(read(calls)).toContain(`\nYour job is beads issue bc-1: ${title} Run \`bd show bc-1\``);
});

it("shep bg says why it did not start: no such folder, a bad id, hc failed, is missing or answers oddly", (ctx) => {
  const { dir, repo, env, stub, refused, calls } = background(ctx);
  expect(refused("--issue", "bc-1", "--cwd", `${dir}/gone`)).toBe(
    `bercail shep: no folder ${dir}/gone; pass the repo's checkout with --cwd`,
  );
  expect(refused("--issue", "bc 1", "--cwd", repo)).toBe(
    "bercail shep: issue id 'bc 1' is neither a beads id nor a trail (trail:N)",
  );
  expect(existsSync(calls)).toBe(false);
  stub("hc", '[ "$1" = get ] || echo "no core" >&2; exit 1');
  expect(refused("--issue", "bc-1", "--cwd", repo)).toBe(
    "no core\nbercail shep: hc could not start shep-bg-bc-1; its error is above",
  );
  stub("hc", '[ "$1" = get ] && exit 5; echo started');
  expect(refused("--issue", "bc-1", "--cwd", repo)).toContain("hc started shep-bg-bc-1 but did not answer in JSON");
  env.HC_BIN = `${dir}/none`;
  expect(refused("--issue", "bc-1", "--cwd", repo)).toContain("could not run hc to start shep-bg-bc-1");
});

it("shep mistake accepts a trail id but not a malformed one", (ctx) => {
  const { state, dir, run, checked, command } = shep(ctx);
  const app = join(dir, "app");
  expect(run(["git", "init", "-q", app]).status).toBe(0);
  checked("mistake", "group", "G1", "Wrong trail", "--against", "process");
  checked(
    "mistake",
    "wrong-trail",
    "Read the gates on the wrong head",
    "--group",
    "G1",
    "--repo",
    app,
    "--issue",
    "trail:3",
  );
  expect(JSON.parse(read(join(state, "mistakes.jsonl"))).issue).toBe("trail:3");
  expect(command("mistake", "wrong-trail", "x", "--issue", "trail:x;y")).toEqual({
    status: 1,
    output: expect.stringContaining("is neither a beads id nor a trail (trail:N)"),
  });
});

it("shep bg prints bd's error when bd gives no answer in time, not that bd does not know the issue", (ctx) => {
  const { refused, repo, calls, stub } = background(ctx);
  stub("bd", "exec sleep 30");
  expect(refused("--issue", "bc-1", "--cwd", repo)).toBe(`bd show bc-1 in ${repo} failed: no answer within 10 seconds`);
  expect(existsSync(calls)).toBe(false);
});

it("shep bg prints bd's error when another bd's maintenance holds the workspace, not that bd does not know the issue", (ctx) => {
  const { refused, repo, calls, stub } = background(ctx);
  const error =
    "a maintenance operation is running on this workspace; retry when it completes: workspacegate: held by another bd process: workspace gate busy";
  stub("bd", `echo '${JSON.stringify({ error })}'; exit 1`);
  expect(refused("--issue", "bc-1", "--cwd", repo)).toBe(`bd show bc-1 in ${repo} failed: ${error}`);
  expect(existsSync(calls)).toBe(false);
});

it("a guarded lead without a model lets Shep use its own pin, but cannot supply a background model", (ctx) => {
  const { repo, lead, guard, launch, refused } = background(ctx);
  writeFileSync(lead, JSON.stringify(["pi", "-e", guard]));
  expect(launch("run").args).toContain(` --model claude-bridge/claude-opus-5-5:high --no-extensions -e ${guard} `);
  expect(refused("--issue", "bc-1", "--cwd", repo)).toContain("no GPT, Fable or lead model");
});

it("background Shep can use Fable when the lead leaves its model to Pi", (ctx) => {
  const { lead, guard, bg, calls } = background(ctx);
  writeFileSync(lead, JSON.stringify(["pi", "-e", guard]));
  writeFileSync(join(dirname(lead), "models"), "fable=claude-bridge/claude-fable-5-2#high\ngpt=\n");
  bg();
  expect(read(calls)).toContain("\npi\n--model\nclaude-bridge/claude-fable-5-2:high\n-e\n");
});

it("shep run, discuss and bg start no Pi without the lead's guard, and say to run bercail update", (ctx) => {
  const { repo, lead, guard, log, calls, refused, checked } = background(ctx);
  const missing = `bercail shep: bstack's lead profile ${lead} is missing, or names no model or guard; run bercail update`;
  function denied(message = missing) {
    const ended = `${message}\n\nShep (pi) exited with code 1. Press Enter to close.`;
    expect(checked("run")).toBe(ended);
    expect(checked("discuss", "Q1@1")).toBe(ended);
    expect(refused("--issue", "bc-1", "--cwd", repo)).toBe(message);
    expect(read(log)).toBe("");
    expect(existsSync(calls)).toBe(false);
  }
  unlinkSync(guard);
  denied(`bercail shep: the guard ${guard} is missing; run bercail update`);
  writeFileSync(guard, "");
  for (const profile of [
    ["pi", "--model", "fake/lead:high", "--append-system-prompt", guard],
    ["pi", "--model", "", "-e", guard],
    // Relative to the launcher, not Pi's workspace.
    ["pi", "--model", "fake/lead:high", "-e", "guard.ts"],
  ]) {
    writeFileSync(lead, JSON.stringify(profile));
    denied();
  }
  unlinkSync(lead);
  denied();
});

for (const args of [["shep"], ["shep", "status"], ["shep", "diagram"]]) {
  it(`${args.join(" ")} in a source-only install gives release instructions and no stdout`, (ctx) => {
    const { dir, env, log } = isolateCli(ctx);
    env.BERCAIL_LIB = join(dir, "lib");
    cpSync(join(ROOT, "lib"), env.BERCAIL_LIB, { recursive: true, filter: (path) => !path.endsWith("/libexec") });
    const input = args[1] === "diagram" ? 'flowchart TD\nclick A "url"\n' : "";
    const result = spawnSync(join(ROOT, "bin/bercail"), args, { cwd: dir, env, encoding: "utf8", input });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("bercail shep needs the compiled bercail");
    expect(result.stderr).toContain("mise use -g packslip:github.com/simoncrypta/bercail");
    expect(read(log)).toBe("");
  });
}

it("shep status lists live background Sheps", (ctx) => {
  const { env, checked } = background(ctx);
  env.HC_LS = JSON.stringify({
    terminals: [
      {
        address: "t20",
        name: "shep-bg-bc-1",
        state: "live",
        status: { state: "working" },
        labels: { "bercail.issue": "bc-1", "bercail.issue_title": "Wait for CI" },
      },
    ],
  });
  expect(checked("status")).toMatch(/background Sheps:\n- shep-bg-bc-1 \(t20\) working: bc-1 Wait for CI$/);
});

it("shep status gets labels by address for compact hc rows, keeping list order and state even if a worker exits", (ctx) => {
  const { env, stub, checked } = shep(ctx);
  env.HC_LS = JSON.stringify({
    hidden_finished: 0,
    terminals: [
      {
        address: "t110x",
        agent: "pi",
        cwd: "/x",
        name: "shep-bg-bercail-4ydlq",
        state: "live",
        status: "working",
        turn: 1,
      },
      { address: "t9", name: "shep-bg-gone", state: "live", status: "idle" },
      { address: "t3", name: "shep-bg-app-abcd-trail-3", state: "live" },
    ],
  });
  stub(
    "hc",
    `case "$*" in
       'ls --json --label bercail.shep=bg') echo "$HC_LS" ;;
       'get t110x --json') echo '{"status":{"state":"idle"},"labels":{"bercail.issue":"bercail-4ydlq","bercail.issue_title":"Wait for CI"}}' ;;
       'get t3 --json') echo '{"status":{"state":"blocked"},"labels":{"bercail.issue":"trail:3","bercail.issue_title":"Wait for the trail gates"}}' ;;
       *) exit 5 ;;
     esac`,
  );
  expect(checked("status").split("\n").slice(-4)).toEqual([
    "background Sheps:",
    "- shep-bg-bercail-4ydlq (t110x) working: bercail-4ydlq Wait for CI",
    "- shep-bg-gone (t9) idle: ? ",
    "- shep-bg-app-abcd-trail-3 (t3) blocked: trail:3 Wait for the trail gates",
  ]);
});

it("shep status includes a tick that arrived while hc listed the workers", (ctx) => {
  const { home, stub, checked } = shep(ctx);
  mkdirSync(join(home, ".local/state/bercail/routines"), { recursive: true });
  stub(
    "hc",
    `echo '{"at":1765000000}' >"$XDG_STATE_HOME/bercail/routines/tick.json"
     echo '{"terminals":[]}'`,
  );
  expect(checked("status")).toMatch(
    /routine loop: not running \(last tick 2025-12-06 05:46\); .*\nbackground Sheps: none$/,
  );
});

it("shep status counts notices after hc and reads the heartbeat after the notice scan", (ctx) => {
  const { home, stub, checked } = shep(ctx);
  mkdirSync(join(home, ".local/state/bercail/routines"), { recursive: true });
  stub("hc", `mkdir -p "$XDG_STATE_HOME/bercail/shep/inbox"; echo '{"terminals":[]}'`);
  stub(
    "find",
    `case "$1" in */shep/inbox)
       echo '{"at":1765000000}' >"$XDG_STATE_HOME/bercail/routines/tick.json"
       echo notice.json ;;
     esac`,
  );
  const report = checked("status");
  expect(report).toContain("desk notices: 1 queued");
  expect(report).toContain("routine loop: not running (last tick 2025-12-06 05:46)");
});

it("shep status reports a lock probe that cannot launch on stderr", (ctx) => {
  const { dir, env, home, config } = shep(ctx);
  const state = join(home, ".local/state/bercail/routines");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, ".loop.lock"), "");
  writeFileSync(config, '[routine.deps]\nrun = "deps"\nevery = "2h"\n');
  writeFileSync(join(dir, "bin/flock"), `#!${dir}/absent-interpreter\n`, { mode: 0o755 });
  const result = spawnSync(join(ROOT, "bin/bercail"), ["shep", "status"], { cwd: dir, env, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("routine loop: running, never ticked");
  expect(result.stderr).toContain(join(dir, "bin/flock"));
});

it("shep status keeps the lock probe's diagnostic when flock cannot open the file", (ctx) => {
  const { home, stub, command } = shep(ctx);
  const dir = join(home, ".local/state/bercail/routines");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".loop.lock"), "");
  stub("flock", 'echo "flock: cannot open $2" >&2; exit 66');
  const result = command("status");
  expect(result.status, result.output).toBe(0);
  expect(result.output).toContain(`flock: cannot open ${dir}/.loop.lock\n`);
});

it("shep status lists only live workers in hc order after the routine loop, without jq", (ctx) => {
  const { dir, env, stub, log, command } = shep(ctx);
  env.HC_BIN = join(dir, "bin/my-hc");
  env.HC_LS = JSON.stringify({
    terminals: [
      { state: "live", address: "t9", name: false, status: { state: false } },
      { state: "dead", address: "t5" },
      {
        state: "live",
        address: "t2",
        name: "",
        status: { state: "blocked" },
        labels: { "bercail.issue": "bc-2", "bercail.issue_title": "  Keep spaces  " },
      },
      { state: "live", address: "t1" },
    ],
  });
  stub("my-hc", `printf '%s\\n' "$*" >>"$LOG"; printf '%s\\n' "$HC_LS"`);
  stub("jq", "exit 1");
  const result = command("status");
  expect(result.status, result.output).toBe(0);
  expect(read(log).trimEnd().split("\n").sort()).toEqual([
    "get t1 --json",
    "get t9 --json",
    "ls --json --label bercail.shep=bg",
  ]);
  expect(result.output.split("\n").slice(-6)).toEqual([
    expect.stringMatching(/^routine loop:/),
    "background Sheps:",
    "- t9 (t9) ?: ? ",
    "-  (t2) blocked: bc-2   Keep spaces  ",
    "- t1 (t1) ?: ? ",
    "",
  ]);
});

for (const [reason, script] of [
  ["is unavailable", ""],
  ["returns invalid JSON", "echo '{'"],
  ["fails after returning a worker", `echo '{"terminals":[{"state":"live","address":"t2"}]}'; echo failed >&2; exit 1`],
  ["omits the terminal list", `echo '{}'`],
  ["returns an empty state", `echo '{"terminals":[{"address":"t1","state":"","status":"working"}]}'`],
  ["returns a malformed worker", `echo '{"terminals":[{"state":"live"}]}'`],
]) {
  it(`shep status reports an unreadable background listing when hc ${reason}`, (ctx) => {
    const { dir, env, stub, command } = shep(ctx);
    if (script) stub("hc", script);
    else env.HC_BIN = join(dir, "missing-hc");
    const result = command("status");
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(/routine loop: .*\nbackground Sheps: cannot read hc ls --json\n$/);
  });
}

it("shep status reports no background Sheps when hc has no live workers", (ctx) => {
  const { stub, checked } = shep(ctx);
  stub("hc", `echo '{"terminals":[{"state":"dead"}]}'`);
  expect(checked("status")).toMatch(/routine loop: .*\nbackground Sheps: none$/);
});
