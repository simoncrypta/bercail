import { copyFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { cli, read } from "./shep.ts";
import { json, shepContext, writeJson } from "./shep_context.ts";
import { ROOT } from "./shell.ts";

// Only kvm's open changes in the building phase are in review here. Trail 7
// waits on approvals, trail 6 passed its gates, and web is another repo.
function trailFixture(ctx: TestContext, shell = shepContext(ctx)) {
  const { repo, repos, git, worktree, record, entire, ok, fail } = shell;
  const kvm = repo("kvm");
  rmSync(join(kvm, ".beads"), { recursive: true });
  git(kvm, "remote", "add", "origin", "entire://aws-us-east-2.entire.io/et/lab/kvm");
  writeFileSync(repos, `${kvm}\n`);
  const fix = worktree(kvm, "fix");
  record({ path: fix, branch: "fix", issue: "trail:7", space: "sp3" });
  const data = entire();
  const file = (key: string) => join(data, `${key}.json`);
  const list = file("list");
  const seven = file("show-7");
  function reset() {
    writeJson(list, {
      items: [
        { number: 8, phase: "complete" },
        { number: 7, phase: "building" },
        { number: 6, phase: "building" },
        { number: 5, phase: "planning" },
      ].map((t) => ({ ...t, status: "open" })),
      nextPageToken: null,
    });
    writeJson(seven, {
      number: 7,
      title: "Read the gateway frames",
      changes: [
        {
          repository: "kvm",
          number: 9,
          branch: "fix",
          status: "open",
          updatedAt: "2026-11-19T10:00:00Z",
          url: "https://entire.com/et/lab/-/trails/7/changes/kvm/9",
          mergeability: {
            head_sha: "abc",
            mergeable: false,
            gates: [
              { gate_key: "approvals", blocking: true, status: "pending" },
              { gate_key: "findings", blocking: true, status: "passed" },
              { gate_key: "checks", blocking: false, status: "failed" },
            ],
          },
        },
        { repository: "kvm", number: 4, branch: "old", status: "merged", url: "u4", mergeability: null },
        { repository: "web", number: 2, branch: "fix", status: "open", url: "u-web", mergeability: null },
      ],
    });
    writeJson(file("show-6"), {
      number: 6,
      title: "Pin the transport",
      changes: [
        {
          repository: "kvm",
          number: 11,
          branch: "pin",
          status: "open",
          updatedAt: "2026-11-18T10:00:00Z",
          url: "https://entire.com/et/lab/-/trails/6/changes/kvm/11",
          mergeability: {
            head_sha: "def",
            mergeable: true,
            gates: [{ gate_key: "approvals", blocking: true, status: "passed" }],
          },
        },
      ],
    });
    writeJson(file("findings-kvm-9"), {
      counts: { Open: 3, OpenHigh: 1, OpenMedium: 0, OpenLow: 2, Resolved: 4 },
      findings: [],
    });
    writeJson(file("findings-kvm-11"), { counts: { Open: 0, OpenHigh: 0, OpenMedium: 0, OpenLow: 0 }, findings: [] });
  }
  reset();
  const queue = () => JSON.parse(ok("queue", "--repo", kvm, "--json"));
  const unknown = () => JSON.parse(fail("queue", "--repo", kvm, "--json"));
  return { ...shell, kvm, fix, file, list, seven, reset, queue, unknown };
}

it("shep brief distinguishes a failed trail read from a missing trail", (ctx) => {
  const { kvm, stub, fail } = trailFixture(ctx);
  const brief = () => fail("brief", "trail:7", "--repo", kvm);
  stub("entire", "echo offline >&2; exit 1");
  const offline = brief();
  expect(offline).toContain("offline");
  expect(offline).not.toContain("Entire has no trail:7");
  stub("entire", "echo 'project trail #7 not found' >&2; exit 1");
  expect(brief()).toContain(`Entire has no trail:7 for ${kvm}`);
});

it("shep queue and board: an Entire repo's trail changes in review, with their open findings, gates and trail links", (ctx) => {
  const { kvm, fix, queue, ok, log } = trailFixture(ctx);
  expect(ok("queue", "--repo", kvm)).toBe(`Review queue: 0 lines in 2 changes
~/Work/kvm: 0 of 1000 lines
- trail 6: Pin the transport · change kvm/11 · no open findings · gates: every blocking gate passed · https://entire.com/et/lab/-/trails/6/changes/kvm/11
- trail 7: Read the gateway frames · change kvm/9 · 3 open findings (1 high, 2 low) · gates: waiting on approvals · https://entire.com/et/lab/-/trails/7/changes/kvm/9
~/Work/kvm: 0 of 1000 lines wait on the person; a new desk fits its review budget.`);
  const item = queue().items[1];
  expect(item).toMatchObject({
    kind: "trail",
    trail: 7,
    counts: true,
    space: "sp3",
    path: fix,
    gates: { state: "pending" },
  });
  expect(item.findings).toEqual({ open: 3, high: 1, medium: 0, low: 2 });
  expect(ok("board")).toContain(
    "\n- trail 7: Read the gateway frames · change kvm/9 · 3 open findings (1 high, 2 low) · ",
  );
  expect(read(log)).not.toMatch(/^entire (?!trail (list|show|finding list) )/m);
  expect(read(log)).not.toMatch(/^entire trail (show|finding list) .*(\b[58]\b|web)/m);
});

it("shep board and brief show a trail's desk, report and blockers", (ctx) => {
  const { kvm, fix, desk, hc, list, file, seven, checked, ok } = trailFixture(ctx);
  desk("t9", fix, "working", { "bercail.issue": "trail:7", "bercail.space": "sp3" });
  const items = [
    { number: 7, title: "Read the gateway frames", phase: "planning", status: "open" },
    { number: 5, title: "Investigate the transport", phase: "planning", status: "open", body: "Blocked by: #7" },
    { number: 8, title: "Close me", phase: "complete", status: "open" },
    { number: 9, title: "Ship the export", phase: "review", status: "open" },
  ];
  writeJson(list, { items, nextPageToken: null });
  for (const trail of items) {
    if (trail.number !== 8) writeJson(file(`show-${trail.number}`), { ...trail, repoIds: ["R-kvm"], changes: [] });
  }
  const comment = [join(ROOT, "bin/bercail"), "job", "comment", "trail:7"];
  checked([...comment, "--repo", kvm], 0, { input: "bercail handoff: stage bstack\n" });
  checked(comment, 0, { cwd: fix, env: { BEADS_ACTOR: "desk t9" }, input: "The gateway closes after 15 minutes.\n" });
  checked([...comment, "--repo", kvm], 0, { env: { BEADS_ACTOR: "shep" }, input: "Asked Simon about the timeout.\n" });
  const board = ok("board").split("\n");
  expect(board).toContain("~/Work/kvm: 2 jobs, 1 other open issues");
  expect(board).toContain("- trail:9: Ship the export [review] · no desk · -");
  expect(board).toContain("- trail:7: Read the gateway frames [planning] · desk t9 working · fix");
  expect(board).toContain("~/Work/kvm: blocked, not started: trail:5 by #7");
  const brief = ok("brief", "trail:7", "--repo", kvm);
  expect(brief.split("\n")).toContain("desk t9 working · space sp3 · branch fix · worktree ~/Work/kvm.fix");
  expect(brief).toMatch(/latest report: comment 2 of 3, desk t9 at .*The gateway closes after 15 minutes\./s);
  expect(ok("brief", "trail:5", "--repo", kvm).split("\n")).toContain("blocked: waits on #7");

  // Only the project list still knows #7. Complete #8 needs no close.
  const closed = { ...json(seven), status: "closed" };
  writeJson(list, { items: items.slice(1), nextPageToken: null });
  writeJson(seven, closed);
  writeJson(file("list-project"), { items: [...items.slice(1), closed], nextPageToken: null });
  writeJson(join(hc, "ls.json"), { terminals: [] });
  rmSync(join(hc, "t9.json"));
  expect(ok("brief", "trail:5", "--repo", kvm).split("\n")).toContain("ready: #7 closed or merged");
  const ready = ok("board");
  expect(ready.split("\n")).toContain("~/Work/kvm: ready, not started: trail:5");
  expect(ready).not.toMatch(/trail:7|trail:8|complete trail|--status closed/);
});

it("shep board keeps 20 trail pages and warns about omitted jobs and reviews, but JSON refuses a partial list", (ctx) => {
  const { list, file, log, ok, fail } = trailFixture(ctx);
  for (let page = 1; page <= 20; page++) {
    const items = Array.from({ length: 100 }, (_, i) => {
      const number = (page - 1) * 100 + i + 1;
      if (number === 5) return { number, status: "open", phase: "planning", body: "Blocked by: #2000" };
      if (number === 9) return { number, status: "open", phase: "review", title: "Ship the export" };
      return { number, status: "open", phase: "complete", title: "Old trail", body: "Blocked by: #3000" };
    });
    writeJson(page === 1 ? list : file(`list-p${page}`), { items, nextPageToken: `p${page + 1}` });
  }
  const board = ok("board");
  expect(board).toContain("- trail:9: Ship the export [review]");
  expect(board).toContain("~/Work/kvm: ready, not started: trail:5");
  expect(board).not.toMatch(/Old trail|UNKNOWN/);
  expect(board).toMatch(/~\/Work\/kvm: .*older trails.*review/);
  expect(read(log).match(/^entire /gm)).toHaveLength(20);
  expect(read(log).match(/^entire trail list .*--status open/gm)).toHaveLength(20);
  expect(fail("board", "--json")).toContain("Board incomplete: UNKNOWN");
});

it("shep board: a truncated project blocker list warns and leaves a missing blocker not checked", (ctx) => {
  const { file, list, log, ok } = trailFixture(ctx);
  writeJson(list, { items: [{ number: 5, status: "open", phase: "planning", body: "Blocked by: #99" }] });
  writeJson(file("list-project"), { items: [], nextPageToken: "more" });
  const board = ok("board");
  expect(board).toContain("~/Work/kvm: blocker list incomplete");
  expect(board).toContain("blocked, not started: trail:5 by #99 (not checked)");
  expect(board).not.toMatch(/no such trail|UNKNOWN/);
  expect(read(log).match(/^entire /gm)).toHaveLength(21);
});

it("shep board reports an unavailable or unreadable trail list as incomplete", (ctx) => {
  const { list, checked, hc } = trailFixture(ctx);
  function incomplete() {
    const out = checked(["bash", "-c", 'exec "$@" 2>"$HC_DATA/err"', "bash", ...cli, "board"], 1);
    expect(out).toMatch(/^Other repos: ~\/Work\/kvm \(UNKNOWN \(Entire unavailable\)\)/m);
    expect(read(join(hc, "err"))).toContain("Board incomplete: UNKNOWN");
  }
  rmSync(list);
  incomplete();
  writeJson(list, { error: "response shape changed" });
  incomplete();
});

it("shep queue: a trail change Entire shows as a draft says its approvals wait on entire trail ready", (ctx) => {
  const { seven, queue } = trailFixture(ctx);
  const trail = json(seven);
  const change = trail.changes[0];
  change.readyForReview = false;
  writeJson(seven, trail);
  expect(queue().items[1].gates).toEqual({
    state: "pending",
    text: "waiting on approvals; a draft, so approvals wait on entire trail ready",
  });
  change.mergeability.gates[0].status = "failed";
  writeJson(seven, trail);
  expect(queue().items[1].gates).toEqual({
    state: "failed",
    text: "approvals failed; a draft, so approvals wait on entire trail ready",
  });
  change.readyForReview = true;
  change.mergeability.gates[0].status = "pending";
  writeJson(seven, trail);
  expect(queue().items[1].gates.text).toBe("waiting on approvals");
});

it("shep queue: a trail change with auto-merge on says Entire merges it once its gates pass", (ctx) => {
  const { seven, queue } = trailFixture(ctx);
  const trail = json(seven);
  const change = trail.changes[0];
  change.autoMerge = { enabled: true, available: true };
  writeJson(seven, trail);
  expect(queue().items[1].gates).toEqual({
    state: "pending",
    text: "waiting on approvals; auto-merge is on, so Entire merges it once every blocking gate passes",
  });
  change.mergeability.gates[0].status = "passed";
  change.mergeability.mergeable = true;
  writeJson(seven, trail);
  expect(queue().items[1].gates).toEqual({
    state: "ready",
    text: "every blocking gate passed; auto-merge is on, so Entire merges it",
  });
  change.mergeability = null;
  writeJson(seven, trail);
  expect(queue().items[1].gates).toEqual({
    state: "unknown",
    text: "no gate state yet; auto-merge is on, so Entire merges it once every blocking gate passes",
  });
  change.autoMerge.enabled = false;
  writeJson(seven, trail);
  expect(queue().items[1].gates.text).toBe("no gate state yet");
});

it("shep queue: a failed or malformed trail read is UNKNOWN, never a queue without the trail", (ctx) => {
  const { file, list, reset, queue, unknown, log } = trailFixture(ctx);
  for (const [key, body] of [
    ["findings-kvm-9", null],
    ["findings-kvm-9", "not json"],
    ["findings-kvm-9", "{}"],
    ["findings-kvm-9", ""],
    ["show-7", '{"changes":{"a":1}}'],
    ["show-7", ""],
    ["list", '{"nextPageToken":null}'],
    ["list", '{"items":[],"nextPageToken":false}'],
    ["list", ""],
  ] as const) {
    reset();
    if (body === null) rmSync(file(key));
    else writeFileSync(file(key), body);
    expect(unknown(), `${key}: ${body}`).toMatchObject({ status: "unknown", items: null });
  }
  reset();
  const first = json(list);
  const [six] = first.items.splice(2, 1);
  writeJson(list, { items: first.items, nextPageToken: "p2" });
  writeJson(file("list-p2"), { items: [six], nextPageToken: null });
  writeFileSync(log, "");
  expect(queue().items).toMatchObject([{ trail: 6 }, { trail: 7 }]);
  expect(read(log).match(/^entire trail list /gm)).toHaveLength(2);
  rmSync(file("list-p2"));
  expect(unknown().status).toBe("unknown");
});

it("shep queue: a trail worker that dies is UNKNOWN, never a trail with nothing in review", (ctx) => {
  const { beforeRead, unknown } = trailFixture(ctx);
  beforeRead("entire", `if [ "$1 $2 $3" = 'trail show 7' ]; then kill -KILL "$$"; fi`);
  expect(unknown()).toMatchObject({ status: "unknown", items: null });
});

it("shep queue: a trail's open changes have their findings read at once", (ctx) => {
  const { barrier, beforeRead, seven, file, queue } = trailFixture(ctx);
  const trail = json(seven);
  trail.changes.push({ repository: "kvm", number: 12, branch: "more", status: "open", url: "u12", mergeability: null });
  writeJson(seven, trail);
  copyFileSync(file("findings-kvm-11"), file("findings-kvm-12"));
  // Both reads must start inside the 4s findings deadline.
  barrier();
  beforeRead(
    "entire",
    `case "$*" in
    'trail finding list --trail kvm/9 '*|'trail finding list --trail kvm/12 '*) meet findings "\${5#*/}" 2 || exit 1 ;;
  esac`,
  );
  expect(queue().items).toMatchObject([
    { trail: 6, number: 11 },
    { trail: 7, number: 9 },
    { trail: 7, number: 12 },
  ]);
});

it("shep queue and board: one trail list a refresh, and a show and findings only for each trail in review, however many trails", (ctx) => {
  const { kvm, log, record, list, ok } = trailFixture(ctx);
  for (const args of [["queue", "--repo", kvm], ["board"]]) {
    writeFileSync(log, "");
    ok(...args);
    expect(read(log).match(/^entire /gm)).toHaveLength(5);
    expect(read(log).match(/^entire trail list /gm)).toHaveLength(1);
  }
  // A full page with 96 more trails, none in review, even the one with a handoff.
  record({ path: `${kvm}.plan`, branch: "plan", issue: "trail:20", space: "sp4" });
  const page = json(list);
  for (let number = 20; number < 116; number++) {
    page.items.push({ number, status: "open", phase: number % 2 === 0 ? "planning" : "complete" });
  }
  writeJson(list, page);
  writeFileSync(log, "");
  ok("queue", "--repo", kvm);
  expect(read(log).match(/^entire /gm)).toHaveLength(5);
  expect(read(log).match(/^entire trail show /gm)).toHaveLength(2);
  expect(read(log).match(/^entire trail finding list /gm)).toHaveLength(2);
});

it("shep queue: a page of large findings is read from Entire's output, not from an argument", (ctx) => {
  const { kvm, file, ok } = trailFixture(ctx);
  writeJson(file("findings-kvm-9"), {
    counts: { Open: 100, OpenHigh: 0, OpenMedium: 100, OpenLow: 0 },
    findings: Array.from({ length: 100 }, () => ({ body: "x".repeat(4000), severity: "medium", status: "open" })),
  });
  expect(ok("queue", "--repo", kvm)).toContain(
    "- trail 7: Read the gateway frames · change kvm/9 · 100 open findings (100 medium) · ",
  );
});

it("the routine's longer queue budget does not extend the trail list's own deadline", (ctx) => {
  const { kvm, beforeRead, config, env, dir, checked } = trailFixture(ctx);
  delete env.BERCAIL_SHEP_QUEUE_WAIT;
  env.FREE_KIB = join(dir, "free");
  writeFileSync(env.FREE_KIB, "6291456");
  env.NODE_OPTIONS = `--import="${ROOT}/tests/free_memory.mjs"`;
  writeFileSync(config, `[routine.offer]\nrun = "issues"\nevery = "4h"\nrepo = "${kvm}"\n`);
  beforeRead("entire", `if [ "$1 $2" = 'trail list' ]; then sleep 5; fi`);
  const out = checked([join(ROOT, "bin/bercail"), "routine", "run", "offer", "--dry-run"], 1);
  expect(out).toContain(`the review queue of ${kvm} could not be read`);
});

it("a Node start slower than 4s leaves the board's Decisions and the queue's trails known under the tests' budgets", (ctx) => {
  const shell = shepContext(ctx);
  const { dir, env, ok } = shell;
  const slow = join(dir, "slow.cjs");
  writeFileSync(slow, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4500);\n");
  env.NODE_OPTIONS = `--require ${slow}`;
  // The board reads no Entire repo: its own list bound stays at 6s.
  expect(ok("board")).toContain("\nDecisions:\n- nothing");
  const { queue } = trailFixture(ctx, shell);
  expect(queue().items).toMatchObject([{ trail: 6 }, { trail: 7 }]);
});

it("desk job reads an Entire trail job with no beads", (ctx) => {
  const { kvm, fix, desk, seven, record, log, checked } = trailFixture(ctx);
  writeJson(seven, {
    ...json(seven),
    title: "Read the gateway frames",
    body: "Ask line one\nAsk line two",
    url: "https://entire.com/et/lab/-/trails/7",
    repoIds: ["R-kvm"],
  });
  desk("t9", fix, "working", { "bercail.issue": "trail:7", "bercail.space": "sp3" });
  record({ path: fix, branch: "fix", issue: "trail:7", desk: "t9", space: "sp3", repo: kvm });
  checked([join(ROOT, "bin/bercail"), "job", "comment", "trail:7"], 0, {
    cwd: fix,
    env: { BEADS_ACTOR: "autopilot t9" },
    input: "Trail report\nline two\n",
  });
  writeFileSync(log, "");
  const out = checked([join(ROOT, "bin/bercail"), "desk", "job", "t9"]);
  expect(JSON.parse(out)).toMatchObject({
    desk: "t9",
    space: "sp3",
    repo: kvm,
    worktree: fix,
    issue: "trail:7",
    state: "working",
    title: "Read the gateway frames",
    request: "Ask line one\nAsk line two",
    url: "https://entire.com/et/lab/-/trails/7",
    report: "Trail report\nline two",
    staged: { files: 0, lines: 0, leftOut: 0, highStakes: [], review: "optional" },
  });
  expect(read(log)).not.toMatch(/^bd /m);
});
