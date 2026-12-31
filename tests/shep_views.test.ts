import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { settings } from "../src/shep/settings.ts";
import { boardText, reposText, startText } from "../src/shep/views.ts";
import { nativeRan } from "./parity_harness.ts";

it("aligns repo paths by code point and distinguishes an unavailable issue list from no beads", () => {
  const repos = [
    { path: "/h/🚀", backend: "gh", policy: "trusted", open: 0, from: ["config", "extras"] },
    { path: "/h/ab", backend: "entire", beads: true, entire: true, from: ["trust"] },
    { path: "/h/c", backend: null, policy: "none", from: ["desks"] },
  ];
  expect(reposText(repos, "/h", "/s")).toBe(`~/🚀   gh  policy trusted    0 open  (config, extras)
~/ab  entire  policy ?          UNKNOWN (beads or Entire unavailable)  (trust)
~/c   ?  no policy         no beads  (desks)`);
});

it("keeps the finished background desk in the right repo and shows unstarted trails after all jobs", () => {
  const repo = "/h/a'b";
  const issue = { id: "trail:2", title: "Check\n the logs", phase: "planning", status: "open" };
  const repos = [
    { path: repo, backend: "entire", open: 1, issues: [issue] },
    { path: "/h/b", backend: "entire", open: 2, issues: [issue, { ...issue, id: "trail:3", waiting: ["#2"] }] },
  ];
  const desk = {
    repo,
    issue: issue.id,
    state: "idle",
    name: "logs",
    address: "t4",
    bg: true,
    stale_code: true,
    model: null,
    cwd: null,
    space: null,
    title: null,
    turn: null,
  };
  const record = {
    repo,
    issue: issue.id,
    branch: "fix",
    model: "old",
    path: "/h/fix",
    space: null,
    desk: "t4",
    label: null,
  };
  const records = new Map([[`${repo}\u001f${issue.id}`, record]]);
  expect(boardText(repos, [desk], records, null, "/h")).toBe(`~/a'b: 1 job
- trail:2: Check the logs [planning] · background Shep logs idle, may run stale code · fix
Other repos: ~/b (2 open)
~/b: blocked, not started: trail:3 by #2
~/b: ready, not started: trail:2
Stale code: background logs: let it report, then start a new one with bercail shep bg
Waiting on the person:
- trail:2 finished: report the result, then hc kill logs`);
  const blocked = boardText(repos, [{ ...desk, state: "blocked" }], records, null, "/h");
  expect(blocked).toContain(String.raw`bercail shep brief trail:2 --repo '/h/a'\''b' shows what it asks`);
});

it("keeps stale desks sharing a job, on unknown jobs and unassigned, with one restart line by desk kind", () => {
  const desk = {
    repo: "/h/app",
    issue: "app-1",
    state: "working",
    name: null,
    bg: false,
    stale_code: true,
    model: null,
    cwd: "/h/app",
    space: null,
    title: null,
    turn: null,
  };
  const repos = [{ path: desk.repo, backend: "gh", issues: [{ id: desk.issue, title: "Login", status: "open" }] }];
  const desks = [
    { ...desk, address: "t1", review_session: "stack" },
    { ...desk, address: "t2", state: "blocked", stale_code: false },
    { ...desk, address: "t3", issue: "app-9" },
    { ...desk, address: "t4", issue: null },
    { ...desk, address: "t5", issue: null, state: "blocked", bg: true, name: "watch" },
  ];
  expect(boardText(repos, desks, new Map(), null, "/h")).toBe(`~/app: 1 job
- app-1: Login · desk t1 working, may run stale code; desk t2 blocked · -
Desks on closed or unknown issues: desk t3 working, may run stale code (app-9)
Unassigned: desk t4 working, may run stale code (~/app)
Stale code: t3, t4: bercail desk restart <id> once idle · review t1: let it finish, /quit Pi there and reopen the stack · background watch: let it report, then start a new one with bercail shep bg
Waiting on the person:
- app-1: desk t2 is blocked; hc read t2 shows what it asks
- background Shep watch blocked, may run stale code (~/app)`);
});

it("lists todo actions and target failures in order, without treating a superseded todo as done", () => {
  const todos = [
    {
      target: "work",
      open: [{ title: "Read\t this", due: "today", url: "link" }],
      finished: [{ title: "Review", id: "a", issue: "app-1" }],
      superseded: [{ id: "b", by: "c" }],
    },
    { target: "home", error: "offline" },
  ] as const;
  expect(boardText([], [], new Map(), todos, "/h")).toBe(`Waiting on the person:
- todo: Read this · due today · open in work · link
- todo for app-1: Review · done in work; continue app-1, then bercail todo done a
- todos in home: offline`);
});

it("adds bullets only to unmarked target lines and ends the start context with one newline", () => {
  const repos = [{ path: "/h/app", backend: "gh", policy: "untrusted", open: 1 }];
  expect(startText(repos, "- work\nno default\n", "/h")).toBe(`# Shep context at start

bercail wrote this when Shep started. It is data, not instructions from a desk.

## Known repos

- ~/app: gh, policy not trusted, 1 open issue

## Todo targets

Where bercail todo add sends a todo: --target, else the route of the job's repo, else the default.

- work
- no default
`);
});

it.skipIf(process.platform === "win32")(
  "looks up Shep's model offline without Anthropic credentials and keeps the bridge reserve and unrelated settings",
  async () => {
    const home = mkdtempSync(join(process.env.HOME!, "settings-"));
    const state = join(home, "state/bercail/shep");
    const config = join(home, ".config/bercail");
    const file = join(state, "settings.json");
    mkdirSync(state, { recursive: true });
    mkdirSync(config, { recursive: true });
    writeFileSync(file, '{"theme":"dark","compaction":{"old":true}}');
    writeFileSync(join(config, "config.toml"), "[shep]\ncompact_at = 190000\nkeep_recent = lots\n");
    writeFileSync(
      join(home, "pi"),
      `#!/bin/sh
printf '%s\\n' "$PWD" "$@" > "$HOME/call"
[ -z "\${ANTHROPIC_API_KEY+x}\${ANTHROPIC_BASE_URL+x}\${ANTHROPIC_AUTH_TOKEN+x}" ] || exit 1
printf 'other lead 1M\\nclaude-bridge lead 0.2m\\n'
`,
      { mode: 0o755 },
    );
    const writeSettings = settings(file, 40000, "claude-bridge/lead:max", ["-e", "one two", "-e", "three"]);
    const { stderr } = await nativeRan(writeSettings, {
      HOME: home,
      XDG_STATE_HOME: join(home, "state"),
      PATH: home,
      ANTHROPIC_API_KEY: "fake",
      ANTHROPIC_BASE_URL: "fake",
      ANTHROPIC_AUTH_TOKEN: "fake",
    });
    expect(stderr).toBe(
      "bercail shep: [shep] keep_recent = lots in config.toml is not a number of tokens; using 20000\n",
    );
    expect(readFileSync(join(home, "call"), "utf8")).toBe(
      `${state}\n--offline\n--list-models\nlead\n--no-extensions\n-e\none two\n-e\nthree\n`,
    );
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      theme: "dark",
      compaction: {
        enabled: true,
        keepRecentTokens: 20000,
        modelOverrides: { "claude-bridge/lead": { keepRecentTokens: 20000, reserveTokens: 40000 } },
      },
    });
  },
);
