import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { absent, cli, gather, launcher, noRun, pulls, size, text } from "./review_pr_launcher.ts";
import { json, ROOT, writeJson } from "./shell.ts";

const sol = "openai/gpt-6.2-sol";
const clear = (path: string) => writeFileSync(path, "");
const records = (path: string) =>
  text(path)
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));

function desk(ctx: TestContext) {
  const f = launcher(ctx, "up");
  const { env, home, invoke, log, ok, stack, sha } = f;
  const profile = `${home}/.local/share/bercail/pi`;
  const argv = `${profile}/review.json`;
  const pi = `${stack}/desk/pi.json`;
  const summary = `${stack}/stack-summary.json`;
  const hc = `${log}/hc`;
  const requests = `${log}/pi.runs`;
  const terminal = `${log}/desk.json`;
  const state = env.HERDR_STATE!;
  const card = `${stack}/pr-7/${sha}`;
  const run = `${card}/run.json`;
  const review = `${card}/review.json`;
  const session = () => json(`${stack}/desk.json`).session_id;
  const edit = (file: string, filter: string) => writeFileSync(file, ok("jq", filter, file) + "\n");
  const busy = () => edit(terminal, '.status.state = "working" | .labels["bercail.review.session"] = "other-session"');
  const command = (...args: string[]) => [cli, "review-pr", ...args, "--stack", stack];
  function succeeds(args: string[], cwd = ROOT) {
    const out = invoke(args, cwd);
    expect(out.status, out.output).toBe(0);
    return out;
  }
  const call = (...args: string[]) => succeeds(command(...args));
  function refused(...args: string[]) {
    const out = invoke(command(...args), ROOT);
    expect(out.status, out.output).toBeGreaterThan(0);
    return out.output;
  }
  const space = () => JSON.parse(succeeds(noRun, "/").stdout);
  async function ready() {
    space();
    call("run");
    await f.settle();
  }
  function publishSol() {
    mkdirSync(`${home}/.config/bercail`, { recursive: true });
    writeFileSync(`${home}/.config/bercail/config.toml`, "[bstack]\ngpt_only = true\n");
    writeFileSync(`${profile}/models`, `gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=${sol}#high\n`);
    for (const ext of ["fallback", "provider-error", "model-pin"]) clear(`${profile}/extensions/${ext}.ts`);
    edit(argv, `.[2] = "${sol}:high" | . + ["-e", "${profile}/extensions/fallback.ts"]`);
  }
  function unverified(changes: string[]) {
    const identity = text(pi);
    for (const change of changes) {
      writeFileSync(pi, identity);
      edit(pi, change);
      expect(refused("run", "7"), change).toContain("/quit");
    }
    expect(size(requests)).toBe(0);
  }
  async function quit() {
    const { pid } = json(pi);
    clear(`${log}/quit.${pid}`);
    await vi.waitFor(
      () => expect(() => process.kill(pid, 0)).toThrowError(expect.objectContaining({ code: "ESRCH" })),
      { timeout: 30_000 },
    );
  }

  // The real desk agent execs this Pi. Like review.ts it takes each request once,
  // writes a stream to the caller's file and marks the turn settled.
  writeFileSync(`${f.fix}/reply.json`, text(`${ROOT}/tests/review_pr_reply.json`).replaceAll("$SHA7", sha));
  f.bash(
    "pi",
    `model=local/default
    for arg in "$@"; do
      [[ $prev != --session-id ]] || sid="$arg"
      [[ $prev != --model ]] || model="\${arg%%:*}"
      prev="$arg"
    done
    echo "$PWD" >"$LOG/desk.pwd"
    printf '%s\\n' "$@" >"$LOG/desk.argv"
    mkdir -p desk/inbox
    seat=""
    models="$HOME/.local/share/bercail/pi/models"
    if [[ -f $models ]] && grep -qx gpt_only=true "$models"; then seat="$BERCAIL_GPT_SEAT"; fi
    jq -n --argjson pid "$$" --arg s "$sid" --arg model "$model" --arg seat "$seat" \\
      '{pid:$pid,session:$s,model:$model,pin:(if $seat=="judge" then $model else null end)}' >desk/pi.json
    ev() { jq -cn --arg text "$1" '{type:"message_end",message:{role:"assistant",content:[{type:"text",text:$text}],stopReason:"stop"}}'; }
    live() { [[ -f $LOG/desk.json && ! -f $LOG/quit.$$ && $SECONDS -lt 120 ]]; }
    while live; do
      for req in desk/inbox/*.json; do
        [[ -f $req ]] && mv "$req" "$req.taken" || continue
        jq -c .reviewer "$req.taken" >>"$LOG/reviewers"
        caller=$(jq -r .pid "$req.taken") out=$(jq -r .out "$req.taken") prompt=$(jq -r .prompt "$req.taken")
        rm -f "$req.taken"
        env=$(tr '\\0' '\\n' <"/proc/$caller/environ") || continue
        echo "$prompt" >>"$LOG/pi.runs"
        {
          jq -cn --arg id "$sid" '{type:"session",id:$id}'
          if grep -qx FAKE_HOLD=1 <<<"$env"; then
            echo "$caller" >"$LOG/pi.caller"
            while live && [[ ! -f $out.cancel && ! -f $LOG/pi.release ]]; do sleep .05; done
            live && [[ ! -f $out.cancel ]] || exit
          fi
          if grep -qx FAKE_PI=noblock <<<"$env"; then
            ev "I looked at it and it seems fine."
          elif [[ $prompt == *"Stack summary mode"* ]]; then
            reply=$(jq -c '{overview:"The stack improves uploads.",order:[.prs[] | "#\\(.number) \\(.review.why)"],risks:["No backoff"],start_here:["Read retry.sh"]}' summary-input.json)
            ev "$(printf '\`\`\`json\\n%s\\n\`\`\`' "$reply")"
          else
            ev "Read intent.md and diff.patch."
            ev "$(printf 'Three decisions.\\n\\n\`\`\`json\\n%s\\n\`\`\`' "$(cat "$FIX/reply.json")")"
          fi
          echo '{"type":"agent_settled","aborted":false}'
        } >>"$out"
      done
      sleep .05
    done`,
  );
  return {
    ...f,
    argv,
    pi,
    summary,
    hc,
    requests,
    terminal,
    state,
    card,
    run,
    review,
    session,
    edit,
    busy,
    command,
    succeeds,
    call,
    refused,
    space,
    ready,
    publishSol,
    unverified,
    quit,
  };
}

it("a Herdr space Review-<n>_<Repo> on the worktree, its desk, one Stack tab, the bercail-review mod; ui and gather remake a closed Stack tab, keep other tabs, and need the mod", (ctx) => {
  const { argv, call, edit, env, file, hc, log, ok, refused, session, space, stack, state, succeeds, work } = desk(ctx);
  const mod = `${log}/stack.mod`;
  const app = `${log}/herdr`;
  const tabs = '.spaces[] | select(.id == "s1") | .tabs';
  const stackTabs = () => JSON.parse(ok("jq", `[${tabs}[] | select(.name == "Stack")]`, state));
  // Find the checkout through a Herdr space, not the caller's cwd.
  clear(hc);
  expect(space()).toMatchObject({ space: "s1", pass: "waiting" });
  expect(json(file).space).toBe("s1");
  expect(ok("jq", "-r", '.spaces[] | select(.id=="s1") | .name + " " + .folder', state)).toBe(
    `Review-7_Widgets ${realpathSync(`${work}.review-7`)}`,
  );
  expect(ok("git", "-C", work, "worktree", "list", "--porcelain")).toContain("widgets.review-7");
  expect(json(mod)).toMatchObject({ mod: "bercail-review", props: { stack, bercail: cli } });
  absent(`${log}/stack.argv`);
  expect(text(hc)).toContain("--label bercail.space=s1");
  expect(text(hc)).toContain(`--label bercail.review.session=${session()}`);
  expect(text(hc)).toContain(`--cwd ${stack} `);
  expect(text(hc)).toContain(
    `${env.BERCAIL_DESK_AGENT} ${json(argv).join(" ")} --session-dir ${stack}/sessions --session-id ${session()}`,
  );
  expect(text(`${log}/desk.pwd`)).toBe(`${stack}\n`);
  clear(hc);
  space();
  expect(records(mod)).toHaveLength(1);
  expect(ok("jq", '[.spaces[] | select(.name == "Review-7_Widgets")] | length', state)).toBe("1");
  expect(text(hc)).not.toMatch(/^run /m);

  const saved = text(state);
  clear(app);
  rmSync(mod);
  call("ui");
  absent(mod);
  expect(text(app)).toContain("do space.select --id s1");
  expect(text(app)).toContain(`do tab.select --id ${stackTabs()[0].id}`);
  writeFileSync(state, saved);
  edit(state, `(${tabs}) |= map(select(.name != "Stack"))`);
  call("ui");
  expect(records(mod)).toHaveLength(1);
  expect(stackTabs()).toHaveLength(1);
  edit(state, `(${tabs}) += [{id:"keep-shell", name:"Shell", terminals:[{terminal:"t-keep"}]}]`);
  clear(app);
  succeeds(noRun, work);
  expect(ok("jq", `[${tabs}[] | select(.id=="keep-shell")] | length`, state)).toBe("1");
  expect(records(mod)).toHaveLength(1);

  const main = `${env.HERDR_APP_CONFIG_DIR}/mods/bercail-review/main.js`;
  renameSync(main, `${main}.off`);
  expect(refused("ui")).toContain("bercail update");
  writeFileSync(state, saved);
  edit(state, '.spaces |= map(select(.id != "s1"))');
  expect(succeeds(noRun, "/").stderr).toContain("no bercail-review mod");
});

it("checkout puts the PR branch in the review worktree, never moves yours; rereview gathers then passes", async (ctx) => {
  const { call, card, edit, env, file, invoke, log, ok, ready, refused, run, sha, work } = desk(ctx);
  await ready();
  const wt = `${work}.review-7`;
  const git = (...args: string[]) => ok("git", "-C", work, ...args);
  const checkout = () => JSON.parse(call("checkout", "7").stdout);
  const main = git("rev-parse", "main");
  invoke(["git", "-C", work, "branch", "-D", "retry"], ROOT);
  expect(checkout()).toMatchObject({ branch: "retry", note: null, worktree: wt });
  expect(ok("git", "-C", wt, "symbolic-ref", "--short", "HEAD")).toBe("retry");
  expect(ok("git", "-C", wt, "rev-parse", "HEAD")).toBe(sha);
  git("tag", "retry", main);
  call("select", "7");
  git("tag", "-d", "retry");
  expect(invoke(["git", "-C", wt, "symbolic-ref", "-q", "HEAD"]).status).toBe(1);
  git("branch", "-f", "retry", main);
  const other = checkout();
  expect(other.note).toContain("left alone");
  expect(other.branch).toBeNull();
  expect(git("rev-parse", "retry")).toBe(main);
  expect(ok("git", "-C", wt, "rev-parse", "HEAD")).toBe(sha);
  git("branch", "-f", "retry", sha);
  git("switch", "-q", "retry");
  const taken = checkout();
  git("switch", "-q", "main");
  expect(taken.note).toContain(`checked out in ${work}`);
  git("branch", "-D", "retry");
  const pr = `${card}/pr.json`;
  const original = text(pr);
  edit(pr, ".isCrossRepository = true");
  expect(checkout().note).toContain("a fork's branch");
  writeFileSync(pr, original);
  expect(invoke(["git", "-C", work, "rev-parse", "-q", "--verify", "refs/heads/retry"]).status).toBe(1);
  ok("git", "-C", wt, "switch", "-q", "-c", "mine");
  expect(refused("select", "7")).toContain("not detached or on a PR's branch");
  ok("git", "-C", wt, "switch", "-q", "--detach", sha);
  ok("git", "-C", wt, "branch", "-q", "-D", "mine");
  clear(`${log}/gh`);
  edit(run, '.finished_at = "old"');
  env.FAKE_PI = "ok";
  call("rereview", "7");
  expect(text(`${log}/gh`)).toContain("pr view 7");
  expect(json(run).finished_at).not.toBe("old");
  expect(json(run).status).toBe("ready");
  expect(json(file).current).toBe(7);
});

it("a mixed Pi-default reviewer serves passes and summaries only with a known live identity", async (ctx) => {
  const { argv, edit, log, ready, requests, summary, unverified } = desk(ctx);
  edit(argv, "del(.[1:3])");
  await ready();
  expect(json(summary).status).toBe("ready");
  const reviewers = records(`${log}/reviewers`);
  expect(reviewers).toHaveLength(2);
  for (const reviewer of reviewers) expect(reviewer).toMatchObject({ model: "local/default", pin: null });
  clear(requests);
  unverified(["del(.model)", '.model = ""', `.pin = "${sol}"`, '.session = "other"']);
});

it("a mixed review desk cannot take new passes or summaries after switching to GPT-only; quitting resumes on Sol", async (ctx) => {
  const { call, hc, log, pi, publishSol, quit, ready, refused, requests, settle, summary } = desk(ctx);
  await ready();
  const { session } = json(pi);
  publishSol();
  rmSync(summary);
  clear(requests);
  clear(hc);
  expect(refused("run", "7")).toContain("/quit");
  expect(refused("summarize")).toContain("/quit");
  expect(size(requests)).toBe(0);
  expect(text(hc)).not.toMatch(/^(kill|rm|run) /m);
  await quit();
  clear(`${log}/reviewers`);
  call("run", "7");
  await settle();
  expect(json(summary)).toMatchObject({ status: "ready", session_id: session });
  expect(json(pi).pin).toBe(sol);
  expect(records(`${log}/reviewers`)).toEqual([json(pi), json(pi)]);
});

it("a review desk must prove the live model and pin", (ctx) => {
  const { hc, publishSol, space, unverified } = desk(ctx);
  publishSol();
  space();
  clear(hc);
  unverified(["del(.pin)", ".pin = null", '.model = "openai/gpt-6.3-astra"', '.session = "other"', "del(.pid)"]);
  expect(text(hc)).not.toMatch(/^(kill|rm|run) /m);
});

it("one read-only visible desk session, cached ready-stack summary, invalidation, failure, and busy desk protection", async (ctx) => {
  const { busy, call, edit, env, hc, ready, refused, requests, review, run, session, settle, summary, terminal } =
    desk(ctx);
  await ready();
  const id = session();
  expect(json(review).session_id).toBe(id);
  await settle();
  expect(json(summary)).toMatchObject({ status: "ready", session_id: id });
  expect(json(summary).order.join("\n")).toContain("Best guess: make uploads resilient");
  const summaries = () =>
    text(requests)
      .split("\n")
      .filter((line) => line.includes("Stack summary mode")).length;
  const status = () => JSON.parse(call("state").stdout).summary.status;
  const before = summaries();
  expect(before).toBeGreaterThan(0);
  call("summarize");
  expect(summaries()).toBe(before);
  expect(status()).toBe("ready");
  const saved = text(run);
  edit(run, '.status = "blocked"');
  call("summarize");
  expect(summaries()).toBe(before);
  writeFileSync(run, saved);
  edit(review, '.decisions[0].statement = "A new decision at the same SHA"');
  env.FAKE_PI = "noblock";
  refused("summarize");
  delete env.FAKE_PI;
  expect(status()).toBe("failed");
  call("summarize");
  expect(status()).toBe("ready");

  edit(review, '.session_id = "ses_old_headless" | del(.intent_analysis)');
  const legacy = text(review);
  clear(requests);
  call("ui");
  await settle();
  expect(summaries()).toBe(1);
  expect(text(requests)).not.toMatch(/^Review the PR/m);
  expect(text(review)).toBe(legacy);
  const idle = text(terminal);
  busy();
  clear(hc);
  expect(call("ui").output).toContain("is working");
  expect(text(hc)).not.toMatch(/^(run|kill|rm) /m);
  writeFileSync(terminal, idle);
});

it("desk preflight preserves cards, busy gathers wait, a quit desk comes back on its session, a desk that quits or is replaced fails its pass", async (ctx) => {
  const f = desk(ctx);
  const { call, card, hc, log, pi, quit, review, run, session, settle, stack, state, terminal } = f;
  await f.ready();
  const saved = text(run);
  const original = text(review);
  const idle = text(terminal);
  f.busy();
  expect(f.refused("run", "7")).toContain("is working");
  expect(text(run)).toBe(saved);
  expect(text(review)).toBe(original);
  rmSync(run);
  expect(JSON.parse(f.succeeds(gather, f.work).stdout)).toMatchObject({ space: "s1", pass: "waiting" });
  absent(run);
  expect(text(review)).toBe(original);
  writeFileSync(run, saved, { mode: 0o600 });
  writeFileSync(terminal, idle);
  const spaces = text(state);
  f.edit(state, '.spaces |= map(select(.id != "s1"))');
  expect(f.refused("run", "7")).toContain("no Herdr space");
  expect(text(run)).toBe(saved);
  expect(text(review)).toBe(original);
  writeFileSync(state, spaces);

  const id = session();
  await quit();
  clear(hc);
  call("ui");
  expect(session()).toBe(id);
  expect(text(hc)).toContain(`--session-id ${id}`);
  process.kill(json(pi).pid, 0);
  await settle();

  async function interrupted(replace: boolean) {
    const held = `${log}/pi.caller`;
    rmSync(held, { force: true });
    // Bash & ignores INT and QUIT: the launcher waits for its own child, the inbox caller.
    const runner = spawn("bash", ["-c", `trap '' INT QUIT; exec "$@"`, "held", ...f.command("run", "7")], {
      cwd: ROOT,
      env: { ...f.env, FAKE_HOLD: "1" },
    });
    const done = once(runner, "close");
    let output = "";
    for (const stream of [runner.stdout, runner.stderr]) stream.on("data", (s) => (output += s));
    try {
      await vi.waitUntil(() => size(held) > 0, { timeout: 30_000 });
      if (replace) {
        const old = json(pi).pid;
        const caller = Number(text(held));
        const child = () =>
          runner.exitCode === null &&
          runner.signalCode === null &&
          text(`/proc/${runner.pid}/task/${runner.pid}/children`).split(" ").includes(String(caller));
        expect(child()).toBe(true);
        process.kill(caller, "SIGSTOP");
        try {
          await quit();
          call("ui");
          expect(json(pi).pid).not.toBe(old);
        } finally {
          if (child()) process.kill(caller, "SIGCONT");
        }
      } else await quit();
      await vi.waitUntil(() => runner.exitCode !== null, { timeout: 30_000 });
      expect(runner.exitCode, output).toBeGreaterThan(0);
      expect(json(run).reason).toContain("the review desk exited");
    } finally {
      if (runner.exitCode === null && runner.signalCode === null) runner.kill("SIGTERM");
      await done;
    }
  }
  await interrupted(false);
  writeFileSync(run, saved, { mode: 0o600 });
  writeFileSync(review, original, { mode: 0o600 });
  call("ui");
  absent(`${card}/pass.lock`, `${stack}/desk-pass.lock`);
  await settle();
  await interrupted(true);
});

function openDesk(ctx: TestContext) {
  const f = desk(ctx);
  const { log } = f;
  // The first list sees only an inactive session. A draft outside the diff needs a second, unanchored add.
  f.bash(
    "tuicr",
    `case "$1 $2" in
      "review list")
        n=0; [[ ! -f $LOG/tuicr.lists ]] || read -r n <"$LOG/tuicr.lists"
        echo $((n+1)) >"$LOG/tuicr.lists"
        if [[ $n -ge 1 && -f $LOG/tuicr.active ]]; then
          jq -n --arg n "$(cat "$LOG/tuicr.active")" '[{slug:("gh:acme/widgets/pr/" + $n),kind:"pr",active:true}]'
        else echo '[{"slug":"gh:acme/widgets/pr/7","kind":"pr","active":false}]'; fi ;;
      "review add")
        [[ $* == *"--session gh:acme/widgets/pr/$(cat "$LOG/tuicr.active") --input -"* ]] || { echo "bad args: $*" >&2; exit 2; }
        payload=$(cat)
        [[ $(jq -r .file <<<"$payload") != outside.txt ]] || { echo "not in diff" >&2; exit 1; }
        printf '%s\\n' "$payload" >>"$LOG/tuicr.add"
        if [[ -n $FAKE_TUICR_HOLD ]]; then
          touch "$LOG/tuicr.held"
          while [[ -d $LOG && ! -f $LOG/tuicr.release ]]; do sleep .05; done
        fi
        jq -c --arg id "c$(wc -l <"$LOG/tuicr.add" | tr -d ' ')" '{id:$id} + .' <<<"$payload" ;;
      *) echo "fake tuicr: $*" >&2; exit 2 ;;
    esac`,
  );
  async function held(args: string[], cwd: string, vars: typeof f.env, release: string, check: () => Promise<void>) {
    const child = spawn("timeout", ["-k", "2", "65", ...args], { cwd, env: { ...f.env, ...vars } });
    const done = once(child, "close");
    let out = "";
    let err = "";
    child.stdout.on("data", (s) => (out += s));
    child.stderr.on("data", (s) => (err += s));
    try {
      await check();
    } finally {
      clear(`${log}/${release}`);
      await done;
    }
    expect(child.exitCode, out + err).toBe(0);
    return out;
  }
  return { ...f, held, app: `${log}/herdr`, added: `${log}/tuicr.add`, seeded: `${f.card}/seeded.json` };
}

it("open: a broken review leaves seeding open for a retry, even with a draft larger than an argument", (ctx) => {
  const { added, call, command, invoke, review, seeded, space } = openDesk(ctx);
  space();
  writeFileSync(review, "{");
  const broken = invoke(command("open"), ROOT);
  expect(broken.status, broken.output).toBe(1);
  expect(broken.output).toContain(review);
  absent(seeded, added);
  const question = "retry?".repeat(30000);
  writeJson(review, { questions: [question] });
  call("open");
  expect(json(seeded).comments[0].content).toBe(`[AI Agent] ${question}`);
});

it("open: waits for tuicr, seeds [AI Agent] notes once and replaces any Review tab in the space", async (ctx) => {
  const { added, app, call, edit, env, held, log, ok, refused, seeded, space, state, succeeds, work } = openDesk(ctx);
  space();
  env.FAKE_PI = "ok";
  call("run");
  delete env.FAKE_PI;
  clear(app);
  const folder = `${work}.review-7`;
  const open = [cli, "review-pr", "open"];
  const vars = { FAKE_TUICR_HOLD: "1", HC_TERMINAL_ID: "t-elsewhere", BERCAIL_REVIEW_OPEN_WAIT: "5" };
  const out = await held(open, folder, vars, "tuicr.release", async () => {
    await vi.waitUntil(() => existsSync(`${log}/tuicr.held`), { timeout: 30_000 });
    expect(refused("open")).toContain("already being opened");
  });
  const tab = { space: "s1", name: "Review #7", folder, argv: ["tuicr", "pr", "7", "--no-update-check"] };
  expect(text(app).match(/^do tab.new .*"Review #7".*$/gm)).toEqual([`do tab.new ${JSON.stringify(tab)}`]);
  expect(text(app)).not.toContain("bercail-desk");
  expect(Number(text(`${log}/tuicr.lists`))).toBeGreaterThanOrEqual(2);
  expect(JSON.parse(out).session).toBe("gh:acme/widgets/pr/7");
  expect(json(seeded).comments).toMatchObject([
    { id: "c1", file: "lib/upload.sh", line: 12 },
    { id: "c2" },
    { id: "c3" },
  ]);
  expect(text(added).split("\n")[1]).toBe(
    '{"content":"[AI Agent] (outside.txt:40) Was dropping the timeout intended?","type":"note","username":"bstack"}',
  );

  const tabs = '.spaces[] | select(.id == "s1") | .tabs[]';
  const reviews = () => ok("jq", "-r", `${tabs} | .name | select(startswith("Review"))`, state);
  env.BERCAIL_REVIEW_OPEN_WAIT = "5";
  clear(app);
  succeeds(open, folder);
  expect(reviews()).toBe("Review #7");
  expect(text(app)).toContain("do tab.close");
  expect(records(added)).toHaveLength(3);
  edit(state, `(${tabs} | select(.name == "Review #7") | .name) = "Review #9"`);
  clear(app);
  succeeds(open, folder);
  expect(text(app)).toContain("do tab.close");
  expect(text(app)).toContain('"name":"Review #7"');
  expect(reviews()).toBe("Review #7");
});

it("a stack: parallel passes share the desk, a thin PR runs only when named, rereview and direct open target the middle PR", async (ctx) => {
  const { app, dir, edit, env, held, invoke, log, ok, settle, stackSource, state, stub, succeeds, work } =
    openDesk(ctx);
  const { threePrs, untouched } = stackSource();
  const { stack, sib, sha21, sha22, sha23 } = threePrs();
  const command = (...args: string[]) => [cli, "review-pr", ...args, "--stack", stack];
  const call = (...args: string[]) => succeeds(command(...args)).stdout;
  const file = `${stack}/stack.json`;
  const head = () => ok("git", "-C", sib, "rev-parse", "HEAD");
  const first = `${stack}/pr-21/${sha21}`;
  const middle = `${stack}/pr-22/${sha22}`;
  const last = `${stack}/pr-23/${sha23}`;
  succeeds([cli, "review-pr", `${pulls}22`, "--no-run"], work);
  await held(command("run"), ROOT, { FAKE_HOLD: "1" }, "pi.release", async () => {
    await vi.waitFor(
      () => {
        expect(size(`${log}/pi.caller`)).toBeGreaterThan(0);
        expect(lstatSync(`${first}/pass.lock`).isSymbolicLink()).toBe(true);
        expect(lstatSync(`${last}/pass.lock`).isSymbolicLink()).toBe(true);
        absent(`${stack}/context.lock`);
      },
      { timeout: 30_000 },
    );
    absent(`${middle}/pass.lock`);
  });
  for (const card of [first, last]) expect(json(`${card}/run.json`).status).toBe("ready");
  const run = `${middle}/run.json`;
  absent(run);
  call("run", "22");
  expect(json(run).status).toBe("ready");
  const session = json(`${stack}/desk.json`).session_id;
  expect(session).toMatch(/\S/);
  for (const n of [21, 22, 23]) {
    const sha = ok("jq", "-r", `.prs[] | select(.number == ${n}) | .head_sha`, file);
    expect(json(`${stack}/pr-${n}/${sha}/run.json`).session_id).toBe(session);
  }
  expect(JSON.parse(call("state")).header).toContain("Stack one");

  // Refresh the whole stack, but rerun only the middle pass.
  const siblings = () => [first, last].map((card) => text(`${card}/run.json`));
  const before = siblings();
  edit(run, '.finished_at = "old"');
  clear(`${log}/gh`);
  call("rereview", "22");
  for (const n of [21, 22, 23]) expect(text(`${log}/gh`)).toContain(`pr view ${n}`);
  expect(json(run).finished_at).not.toBe("old");
  expect(json(run).status).toBe("ready");
  expect(siblings()).toEqual(before);
  expect([json(file).current, head()]).toEqual([22, sha22]);

  await settle();
  const current = json(file).current;
  call("select", "21");
  const selected = head();
  const spaces = text(state);
  const tabs = [
    { id: "middle-shell", name: "Shell", terminals: [{ terminal: "t-middle" }] },
    { id: "old-review", name: "Review #7", terminals: [{ terminal: "t-old-review" }] },
  ];
  writeJson(state, { spaces: [{ id: "s-middle", folder: sib, tabs }] });
  writeFileSync(`${log}/tuicr.active`, "7\n");
  // The app accepts the command but never starts tuicr. PR #7 must not count as #22.
  const appBin = env.HERDR_APP_BIN;
  stub("idle-app", `[ "$1" = "do" ] || exec "${appBin}" "$@"`);
  env.HERDR_APP_BIN = `${dir}/bin/idle-app`;
  env.BERCAIL_REVIEW_OPEN_WAIT = "1";
  const idle = invoke(command("open", "22"), ROOT);
  expect(idle.status, idle.output).toBeGreaterThan(0);
  expect(idle.output).toContain("did not open PR #22 within 1s");
  expect(text(`${log}/tuicr.active`)).toBe("7\n");
  clear(app);
  env.HERDR_APP_BIN = appBin;
  env.BERCAIL_REVIEW_OPEN_WAIT = "2";
  expect(JSON.parse(call("open", "22")).session).toBe("gh:acme/widgets/pr/22");
  expect(text(app)).toContain('"name":"Review #22"');
  expect(json(`${log}/stack.argv`)).toMatchObject({
    space: "s-middle",
    argv: ["tuicr", "pr", "22", "--no-update-check"],
  });
  expect(text(app)).not.toContain("bercail-desk");
  expect([json(file).current, head()]).toEqual([21, selected]);
  writeFileSync(state, spaces);
  delete env.BERCAIL_REVIEW_OPEN_WAIT;
  call("select", String(current));
  untouched();
});
