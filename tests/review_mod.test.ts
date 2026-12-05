import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
// @ts-expect-error Herdr loads this mod as plain JavaScript.
import Review, { shortRef, textTokens } from "../bercail/mods/bercail-review/main.js";
import { byId, elementRecord, setHerdr, text, theme } from "./herdr-stub.ts";

const root = join(import.meta.dirname, "..");
const posix = it.skipIf(process.platform === "win32");
const bercail = "/bin/bercail";
const title = "Retry flaky uploads";
const why = "Make uploads resilient by retrying failures.";
const question = "Why 5 retries with no backoff?";
const review = {
  schema: "bercail.review/v1",
  pr: 7,
  head_sha: "aaaaaaa1111111",
  why,
  why_source: "diff",
  intent_analysis: {
    confidence: "medium",
    evidence: [{ file: "lib/retry.sh", line: 3, end_line: 9, side: "new" }],
    clues: [{ source: "issue #12", alignment: "less", detail: "Retries omit the requested backoff." }],
    assessment: "Discuss the retry policy.",
  },
  decisions: [
    {
      kind: "behavior",
      statement: "Uploads retry 5 times with no backoff",
      evidence: [{ file: "lib/upload.sh", line: 12, side: "new" }],
      stated: null,
      fits_intent: "partial",
      alternative: "exponential backoff",
      question,
    },
  ],
  unmet_intent: [{ promise: "Log each retry", source: "issue #12", question: "Is logging in another PR?" }],
  questions: [{ text: "Should this ship behind a flag?" }],
};
const ci = [
  { name: "test", bucket: "pass", state: "SUCCESS", workflow: "CI", link: "https://ci/test" },
  { name: "lint", bucket: "fail", state: "FAILURE", workflow: "CI", link: "https://ci/lint" },
];
const prs = [
  { number: 7, title, head_sha: review.head_sha, base: "main", head: "retry", linked: [12], thin: [], draft: false },
  {
    number: 8,
    title: "Docs",
    head_sha: "bbbbbbb2222222",
    base: "retry",
    head: "docs",
    linked: [],
    thin: ["empty_body"],
    draft: true,
  },
].map((pr) => ({ ...pr, author: "dana", url: `https://github.com/acme/widgets/pull/${pr.number}`, linear: [] }));

let box: string;
beforeEach(() => {
  box = mkdtempSync(join(process.env.HOME!, "review-"));
});
afterEach(() => {
  rmSync(box, { recursive: true, force: true });
});

function stateFromRunDir(rows = prs, card = review) {
  const stack = join(box, "stack-7");
  const dir = join(stack, "pr-7", review.head_sha);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(stack, "stack.md"), "# Stack #7 acme/widgets\n");
  writeFileSync(
    join(stack, "stack.json"),
    JSON.stringify({
      schema: "bercail.stack/v1",
      host: "github.com",
      owner: "acme",
      repo: "widgets",
      trunk: "main",
      via: "github",
      root: 7,
      current: 7,
      worktree: join(box, "worktree"),
      source: box,
      space: null,
      prs: rows,
    }),
  );
  writeFileSync(join(dir, "review.json"), JSON.stringify(card));
  writeFileSync(join(dir, "ci.json"), JSON.stringify(ci));
  writeFileSync(join(dir, "run.json"), JSON.stringify({ status: "ready", summary: "1 decision, 3 questions" }));
  return JSON.parse(
    execFileSync("bash", ["bin/bercail", "review-pr", "state", "--stack", stack], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    }),
  );
}

posix("review-pr state supplies the Stack tab with pass states, questions, and header", () => {
  const state = stateFromRunDir();
  expect(state.schema).toBe("bercail.review-ui/v1");
  expect(state.header).toContain("Stack #7 acme/widgets");
  expect(state.prs).toMatchObject([
    { number: 7, pass: "ready", intent: why, review: { intent_analysis: { confidence: "medium" } } },
    { number: 8, pass: "waiting", review: null },
  ]);
  expect(state.prs[0].questions.map(({ at }: { at: string | null }) => at)).toEqual(["lib/upload.sh:12", null, null]);
});

posix("review-pr state omits the header for one PR", () => {
  const state = stateFromRunDir(prs.slice(0, 1));
  expect(state.header).toBeNull();
  expect(state.prs).toHaveLength(1);
});

posix("review-pr state reads cards larger than one shell argument", () => {
  const decisions = Array.from({ length: 3000 }, (_, i) => ({
    ...review.decisions[0],
    statement: `decision ${i} with some words`,
  }));
  const card = { ...review, decisions };
  expect(Buffer.byteLength(JSON.stringify(card))).toBeGreaterThan(128 * 1024);
  expect(stateFromRunDir(prs, card).prs[0].review.decisions).toEqual(decisions);
});

function uiState(current = 7, rows = prs) {
  return {
    stack: join(box, "stack-7"),
    current,
    root: 7,
    owner: "acme",
    repo: "widgets",
    prs: rows.map((pr) =>
      pr.number === 7
        ? {
            ...pr,
            pass: "ready",
            status: "ready",
            intent: why,
            ci,
            review,
            questions: [{ text: question, at: "lib/upload.sh:12" }],
          }
        : { ...pr, pass: "waiting", status: "waiting", intent: "", ci: [], review: null, questions: [] },
    ),
  };
}

// hc's terminals, as the jobs need them: a run here ends at once, one on a backend stays
// live until the test ends it. What each job prints and exits with: review-pr open
// fails, and rereview's pass is blocked.
const OUTCOMES: Record<string, [number, string]> = {
  open: [1, "tuicr did not open"],
  rereview: [0, '{"pass":"waiting"}\n{"status":"blocked","reason":"diff.patch is empty"}'],
};
type Job = {
  address: string;
  state: string;
  exit_code: number | null;
  finished_ms?: number;
  text: string | null; // null: hc read fails
  readThrows?: boolean; // hc read can't start
  labels: Record<string, string>;
};

async function open(initial = uiState(), backend?: string, before: Job[] = []) {
  let status = initial;
  const urls: string[] = [];
  const jobs = new Map(before.map((t) => [t.address, t]));
  let failure: string | undefined;
  let hcDown = false;
  const files: Record<string, string> = backend
    ? { [`${box}/.config/bercail/config.toml`]: `[herdr]\nbackend = "${backend}"` }
    : {};
  const reply = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const herdr = setHerdr({
    home: box,
    focused: { space: "s1" },
    props: { stack: initial.stack, bercail },
    watches: [],
    readTextFile: (path: string) => files[path] ?? null,
    exec(cmd: string, args: string[]) {
      if (cmd === bercail && args[1] === "state") return reply(JSON.stringify(status));
      if (cmd === bercail && args[1] === "checkout") {
        return reply(
          JSON.stringify({
            worktree: "/wt",
            branch: args[2] === "7" ? "retry" : null,
            note: "local branch left alone",
          }),
        );
      }
      if (cmd === "hc" && args[0] === "run") {
        if (failure) throw new Error(failure);
        const [command, ...rest] = args.slice(args.indexOf("--") + 1);
        const labels = Object.fromEntries(
          args
            .filter((_, i) => args[i - 1] === "--label")
            .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
        );
        if (command !== bercail || labels["bercail.stack"] !== initial.stack)
          throw new Error("job escaped its fixture");
        const address = `t${jobs.size + 10}`;
        const [exit_code, text] = OUTCOMES[rest[1]!] ?? [2, ""];
        jobs.set(backend ? `${backend}/${address}` : address, {
          address,
          state: backend ? "live" : "finished",
          finished_ms: Date.now(),
          exit_code,
          text,
          labels,
        });
        return reply(JSON.stringify({ address, state: "live" }));
      }
      const job = jobs.get(args[1]);
      if (cmd === "hc" && args[0] === "get" && hcDown) return { code: 1, stdout: "", stderr: "connection lost" };
      if (cmd === "hc" && args[0] === "get")
        return job ? reply(JSON.stringify(job)) : { code: 3, stdout: "", stderr: `no terminal "${args[1]}"` };
      if (cmd === "hc" && args[0] === "read" && job!.readThrows) throw new Error("read failed");
      if (cmd === "hc" && args[0] === "read")
        return job!.text === null
          ? { code: 1, stdout: "", stderr: "read failed" }
          : reply(JSON.stringify({ text: job!.text.split("\n").slice(-40).join("\n") }));
      if (cmd === "hc" && args[0] === "rm") jobs.delete(args[1]);
      if (cmd === "hc" && args[0] === "ls") {
        const wanted = args.filter((_, i) => args[i - 1] === "--label");
        const terminals = [...jobs.values()].filter((t) =>
          wanted.every((l) => Object.entries(t.labels).some((kv) => kv.join("=") === l)),
        );
        return reply(JSON.stringify({ terminals }));
      }
      return reply();
    },
  });
  const view = new Review();
  let timer!: (cx: unknown) => void;
  let notify: (() => void) | undefined;
  const tasks: Promise<unknown>[] = [];
  const { promise: ready, resolve } = Promise.withResolvers<void>();
  const context = () => {
    let live = true;
    const cx = {
      focus_handle: () => ({ focus: resolve, is_focused: () => true }),
      notify() {
        if (!live) throw new Error("notify after the handler returned");
        notify?.();
      },
      spawn(fn: (context: unknown) => Promise<unknown>) {
        tasks.push(fn(context()));
      },
      open_url: (url: string) => urls.push(url),
      stop_propagation: vi.fn(),
      timer: {
        every: (_ms: number, fn: typeof timer) => {
          timer = fn;
        },
      },
    };
    return Object.assign(cx, {
      end: () => {
        live = false;
      },
    });
  };
  view.init({}, context());
  // Rendering while the state is loading must not select the first PR.
  view.render(context());
  await ready;
  tasks.length = 0; // The local watch task stays pending until the next file event.
  const tree = () => view.render(context());
  const key = (keystroke: string) => {
    const cx = context();
    view.key({ keystroke }, cx);
    cx.end();
    return cx;
  };
  const click = (id: string) => {
    const cx = context();
    byId(tree(), id)!.on.on_click({}, cx);
    cx.end();
  };
  const drain = () => Promise.all(tasks.splice(0));
  const poll = () => {
    timer(context());
    return drain();
  };
  return {
    view,
    herdr,
    urls,
    jobs,
    tree,
    key,
    click,
    drain,
    poll,
    state: (next: typeof initial) => {
      status = next;
    },
    failWith: (message: string) => {
      failure = message;
    },
    hcDown: (down: boolean) => {
      hcDown = down;
    },
    nextRender: () => {
      const event = Promise.withResolvers<void>();
      notify = event.resolve;
      return event.promise;
    },
  };
}

posix("review-pr state renders picker intent, decisions and CI links without losing picker scroll", async () => {
  const { view, tree, key, click, urls, herdr } = await open(stateFromRunDir());
  expect(text(byId(tree(), "row-7"))).toContain(why);
  expect(text(byId(tree(), "row-8"))).toContain("#8 Docs");
  const card = text(byId(tree(), "review-card")).join("");
  expect(card).toContain(question);
  expect(card).toContain(review.decisions[0].statement);
  expect(card).toContain("exponential backoff");
  expect(card).toContain(review.unmet_intent[0].promise);
  expect(byId(tree(), "ci-link-0")?.on.on_click).toBeTypeOf("function");
  click("ci-link-0");
  expect(urls).toEqual(["https://ci/lint"]);
  expect(herdr.notes).toEqual([]);

  view.state = {
    ...view.state,
    summary: {
      status: "ready",
      overview: "Retries across the upload stack.",
      order: ["#7 adds the helper"],
      risks: ["No backoff"],
      start_here: ["Read `retry()` first"],
    },
  };
  const summary = byId(tree(), "stack-summary")!;
  for (const line of ["Retries across the upload stack.", "#7 adds the helper", "No backoff", "Read retry() first"]) {
    expect(text(summary).join("")).toContain(line);
  }
  expect(summary.styles.max_h).toEqual([260]);
  expect(byId(tree(), "review-picker")?.styles.overflow_y_scrollbar).toBeDefined();
  expect(byId(tree(), "review-list")?.styles.h_full).toBeDefined();

  key("j");
  expect(text(byId(tree(), "review-card"))).toContain("Docs");
});

it("legacy, inferred and graded reviews render the data each has", async () => {
  const { view } = await open();
  const pr = uiState().prs[0];
  const inferred = {
    ...review,
    intent_analysis: {
      ...review.intent_analysis,
      clues: [{ source: "linked issues", alignment: "unavailable", detail: "No linked issue clues to compare." }],
    },
  };
  const body = (value: unknown) => text(view.body(theme(), { ...pr, linked: [], review: value })).join("");
  expect(body(inferred)).toContain("Discuss the retry policy.");
  expect(body(inferred)).toContain("No linked issue clues to compare.");
  expect(body(inferred)).not.toContain("Saved review context");

  const legacy = { ...review, intent_analysis: undefined };
  expect(body(legacy)).toContain(why);
  expect(body(legacy)).toContain("Saved review context");
  expect(body(legacy)).not.toContain("Inferred intent");

  const description = {
    grade: "contradicts",
    missing: ["validation"],
    template: "partial",
    questions: [],
    contradictions: [
      { claim: "Retries back off.", detail: "No delay between tries.", evidence: [{ file: "lib/retry.sh", line: 3 }] },
    ],
  };
  expect(body(inferred)).not.toContain("Retries back off.");
  const graded = body({ ...inferred, description });
  for (const line of ["contradicts", "validation", "Retries back off.", "No delay between tries.", "lib/retry.sh:3"]) {
    expect(graded).toContain(line);
  }
});

it("code chips keep native text and expose the full path as a tooltip", () => {
  setHerdr();
  const prose = "calculatePastDueDate uses `account.balance` and past_due in api/src/retry.ts:12, not <Button>.";
  const tokens: { text: string; code: boolean }[] = textTokens(prose);
  expect(tokens.filter((p) => p.code).map((p) => p.text)).toEqual([
    "calculatePastDueDate",
    "account.balance",
    "past_due",
    "api/src/retry.ts:12",
  ]);
  expect(tokens.map((p) => p.text).join("")).toBe(prose.replaceAll("`", ""));
  expect(textTokens("Read/write (i.e. the worker) and e.g. retries, client/server and CI/CD.")).not.toContainEqual(
    expect.objectContaining({ code: true }),
  );
  const path = "api/src/domains/bhph/scheduledPayment/scheduledPayment.ts:42-48";
  expect(shortRef(path)).toBe("scheduledPayment.ts:42-48");
  const chip = elementRecord(new Review().code(theme(), path));
  expect(chip.styles).toMatchObject({
    tooltip: [path],
    font_family: ["JetBrains Mono"],
    whitespace_nowrap: [],
    text_color: ["ansi6"],
  });
});

it("a single PR has a card but no picker or navigation key", async () => {
  const { tree, key } = await open(uiState(7, prs.slice(0, 1)));
  expect(byId(tree(), "review-picker")).toBeFalsy();
  expect(text(byId(tree(), "review-card"))).toContain(title);
  expect(key("j").stop_propagation).not.toHaveBeenCalled();
});

it("the Stack tab opens on the checked-out PR and follows a watched checkout", async () => {
  const { tree, herdr, state, nextRender } = await open(uiState(8));
  expect(text(byId(tree(), "review-card"))).toContain("Docs");
  state(uiState());
  const reloaded = nextRender();
  herdr.watches![0].pending.fire([join(box, "stack-7", "stack.json")]);
  await reloaded;
  expect(text(byId(tree(), "review-card"))).toContain(title);
});

it("the Shell button and key each open a fresh tab in the checkout", async () => {
  const { key, click, drain, herdr, view } = await open();
  click("act-shell");
  await drain();
  key("o");
  await drain();
  expect(herdr.calls).toEqual(
    Array.from({ length: 2 }, () => ["tab.new", { space: "s1", name: "Shell #7", folder: "/wt" }]),
  );
  key("j");
  key("o");
  await drain();
  expect(herdr.calls.at(-1)).toEqual(["tab.new", { space: "s1", name: "Shell #8", folder: "/wt" }]);
  const { stack } = uiState();
  expect(herdr.execs.filter((argv) => argv[0] === bercail && argv[2] === "checkout")).toEqual(
    ["7", "7", "8"].map((number) => [bercail, "review-pr", "checkout", number, "--stack", stack]),
  );
  expect(view.message).toContain("local branch left alone");
});

it("detached Review jobs run in hidden hc terminals, report each outcome once and remove them", async () => {
  const { stack } = uiState();
  const ended = (address: string, stackDir: string, ago: number): Job => ({
    address,
    state: "finished",
    exit_code: 0,
    finished_ms: Date.now() - ago,
    text: "",
    labels: { "bercail.role": "review-job", "bercail.stack": stackDir },
  });
  // Jobs that ended two days ago were forgot by a closed copy, whatever their stack:
  // removed. One that just ended may be another copy's, still to read.
  const day = 86400000;
  const { key, click, drain, poll, herdr, jobs } = await open(uiState(), undefined, [
    ended("t1", stack, 2 * day),
    ended("t2", "/elsewhere/stack-9", 2 * day),
    ended("t3", stack, 1000),
  ]);
  await vi.waitFor(() =>
    expect(herdr.execs.some(([cmd, op, t]) => cmd === "hc" && op === "get" && t === "t3")).toBe(true),
  );
  expect([...jobs.keys()]).toEqual(["t3"]);
  key("c");
  click("act-rereview");
  await drain();
  key("r");
  const launched = herdr.execs.filter(([cmd, op]) => cmd === "hc" && op === "run");
  expect(launched.map((argv) => argv.slice(1))).toEqual(
    ["open", "rereview"].map((op) => [
      "run",
      "--bg",
      "--json",
      "--no-parent",
      "--no-notify",
      "--label",
      "bercail.role=review-job",
      "--label",
      `bercail.stack=${stack}`,
      "--",
      bercail,
      "review-pr",
      op,
      "7",
      "--stack",
      stack,
    ]),
  );
  await poll();
  await poll();
  expect(herdr.notes).toMatchObject([
    { level: "error", body: "tuicr did not open" },
    { level: "warning", body: "diff.patch is empty" },
  ]);
  expect([...jobs.keys()]).toEqual(["t3"]);
});

it("a job that ended but whose output cannot be read is a failure, not done", async () => {
  // Its last lines say whether a pass was blocked: unread, exit 0 proves nothing. A read
  // that exits nonzero or can't start ends it all the same, never asked again.
  for (const unread of [{ text: null }, { readThrows: true }]) {
    const { key, drain, poll, herdr, jobs, view } = await open();
    key("r");
    await drain();
    for (const job of jobs.values()) Object.assign(job, unread);
    await poll();
    expect(herdr.notes, JSON.stringify(unread)).toMatchObject([
      { level: "error", body: expect.stringMatching(/^could not read t\d+: read failed$/) },
    ]);
    expect(view.jobs).toEqual([]);
  }
});

it("a job hc can't ask about for a moment is asked again, and its end is reported once", async () => {
  // The backend drops its line for one poll while the re-review runs there.
  const { key, drain, poll, herdr, jobs, view, hcDown } = await open(uiState(), "box");
  key("r");
  await drain();
  hcDown(true);
  await poll();
  expect(view.jobs, "the job is still followed").toHaveLength(1);
  expect(herdr.notes, "nothing said yet").toEqual([]);
  expect(
    herdr.execs.some(([cmd, op]) => cmd === "hc" && op === "rm"),
    "its terminal stays",
  ).toBe(false);
  hcDown(false);
  jobs.get("box/t10")!.state = "finished";
  await poll();
  await poll();
  expect(herdr.notes).toMatchObject([{ level: "warning", body: "diff.patch is empty" }]);
  expect(view.jobs).toEqual([]);
  expect([...jobs.keys()]).toEqual([]);
});

it("a detach that cannot start reports the error and does not block re-review", async () => {
  const { failWith, click, key, drain, herdr, view } = await open();
  failWith("no such folder: /gone");
  click("act-review");
  key("r");
  await drain();
  expect(view.jobs).toEqual([]);
  key("r");
  await drain();
  expect(herdr.notes).toMatchObject(
    Array.from({ length: 3 }, () => ({ level: "error", body: "no such folder: /gone" })),
  );
});

it("a backend polls instead of watching and runs every Stack command there", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  try {
    const { herdr, view, key, drain, poll } = await open(uiState(), "box");
    const reads = () => herdr.execs.filter((argv) => argv[0] === bercail && argv[2] === "state");
    expect(herdr.watches).toEqual([]);
    await poll();
    expect(reads()).toHaveLength(1);
    now.mockReturnValue(16_000);
    await poll();
    expect(reads()).toHaveLength(2);
    key("c");
    await drain();
    // The job runs on box; hc here reaches its terminal there, which is read until it ends.
    const run = herdr.execs.find(([cmd, op]) => cmd === "hc" && op === "run")!;
    expect(run.slice(6, 8)).toEqual(["--on", "box"]);
    expect(view.jobs.map((j: { address: string }) => j.address)).toEqual(["box/t10"]);
    await poll();
    expect(view.jobs).toHaveLength(1);
    expect(herdr.execs.at(-1)?.slice()).toEqual(["hc", "get", "box/t10", "--json"]);
    for (const argv of herdr.execs)
      expect(Object.getOwnPropertyDescriptor(argv, "on")?.value).toBe(argv[0] === "hc" ? null : "box");
  } finally {
    now.mockRestore();
  }
});
