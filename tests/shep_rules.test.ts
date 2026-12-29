import { appendFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { read } from "./shep.ts";
import { json, shepContext } from "./shep_context.ts";

it("shep remember, list and forget keep dated rules with their scope in Shep's preferences file", (ctx) => {
  const { ok, fail, usage, state } = shepContext(ctx);
  const today = new Date().toISOString().slice(0, 10);
  const merge = `${today} [bercail] Merge bercail work straight to master and push`;
  const rule = "Never block: waits go to a background Shep (\\n stays)";
  const all = `${today} [all] ${rule}`;
  const scoped = `${today} [bercail-cm0] Answer its approval prompts`;
  expect(ok("list")).toBe('no standing rules yet; add one with: bercail shep remember "RULE" [--scope SCOPE]');
  expect(ok("remember", "Merge bercail work straight to master\n  and push", "--scope", "bercail")).toBe(
    `remembered: ${merge}`,
  );
  expect(ok("remember", rule)).toBe(`remembered: ${all}`);
  ok("remember", "Answer its approval prompts", "--scope", "bercail-cm0");
  expect(ok("remember", rule)).toBe(`already a standing rule: ${all}`);
  expect(ok("list")).toBe(`1. ${merge}\n2. ${all}\n3. ${scoped}`);
  expect(ok("forget", "1")).toBe(`forgot: ${merge}`);
  expect(ok("list")).toBe(`1. ${all}\n2. ${scoped}`);
  expect(read(join(state, "preferences.md"))).toMatch(/^# Standing rules the person gave Shep\./);
  expect(fail("forget", "3")).toBe("bercail shep: there is no rule 3; bercail shep list shows 2");
  expect(usage("forget", "x")).toContain("usage: bercail shep forget N");
  expect(usage("remember", "  ")).toContain('usage: bercail shep remember "RULE"');
  expect(usage("remember", "one", "two")).toContain("(quote the rule)");
});

const old = "2026-12-24 [app] Keep a slot free. Wait for 10%.";
const target = `2. ${old}`;
const merged = "Keep a slot free (Simon, 2026-12-24). Wait for 20% (Simon, 2026-12-25).";
function standingRules(ctx: TestContext) {
  const shell = shepContext(ctx);
  const file = join(shell.state, "preferences.md");
  const text = `# Rules\n- 2026-12-23 [all] ${merged}\n\n# App\n- ${old}\n- 2026-12-24 [app] Ask first.`;
  appendFileSync(file, text);
  return { ...shell, file, text };
}

it("remember --replaces writes the merged rule last with the old scope and prints both rules", (ctx) => {
  const { ok, file, text } = standingRules(ctx);
  const line = ok("list").split("\n")[1];
  const current = `${new Date().toISOString().slice(0, 10)} [app] ${merged}`;
  expect(ok("remember", "--replaces", line, merged)).toBe(`replaced: ${old}\nremembered: ${current}`);
  expect(read(file)).toBe(`${text.replace(`- ${old}\n`, "")}\n- ${current}\n`);
  expect(ok("list").split("\n")[2]).toBe(`3. ${current}`);
});

it("remember --replaces refuses a shifted number, a missing rule or any change to the listed line", (ctx) => {
  const { ok, fail, file, text } = standingRules(ctx);
  for (const line of [`4. ${old}`, target.replace("24", "23"), target.replace("app", "all"), target.slice(0, -1)]) {
    expect(fail("remember", "--replaces", line, merged)).toContain("bercail shep list");
  }
  expect(read(file)).toBe(text);
  ok("forget", "1");
  const shifted = read(file);
  expect(fail("remember", "--replaces", target, merged)).toContain("bercail shep list");
  expect(read(file)).toBe(shifted);
});

it("remember needs one full numbered line, its scope and the whole new rule", (ctx) => {
  const { usage, fail, file, text } = standingRules(ctx);
  expect(usage("remember", "--replaces", "2", merged)).toContain("bercail shep list");
  expect(usage("remember", merged, "--replaces")).toContain("--replaces");
  expect(usage("remember", "--replaces", target)).toContain("--replaces");
  expect(usage("remember", "--replaces", target, `--replaces=${target}`, merged)).toContain("--replaces");
  expect(usage("remember", "--scope", "--replaces", merged)).toContain("--replaces");
  expect(usage("remember", "--scope=all", "--scope=app", "--replaces", target, merged)).toContain("--scope");
  expect(fail("remember", "--replaces", target, "--scope", "all", merged)).toContain("scope");
  expect(read(file)).toBe(text);
});

it("remember --replaces refuses to replace a rule with another one already in that scope", (ctx) => {
  const { fail, file, text } = standingRules(ctx);
  expect(fail("remember", `--replaces=${target}`, "--scope=app", "Ask first.")).toContain(
    "not replaced: already a standing rule: 2026-12-24 [app] Ask first.",
  );
  expect(read(file)).toBe(text);
});

it.for([
  ["remember", "Wait."],
  ["forget", "1"],
  ["remember", "--replaces", target, merged],
])("a busy rules file refuses %s %s and tells the writer to list again", (args, ctx) => {
  const { fail, state, file, text } = standingRules(ctx);
  const lock = join(state, "preferences.lock");
  appendFileSync(lock, "123 2026-12-25T12:00:00Z\n");
  expect(fail(...args)).toMatch(/busy.*bercail shep list/);
  expect(read(file)).toBe(text);
  expect(existsSync(lock)).toBe(true);
});

function mistakes(ctx: TestContext) {
  const shell = shepContext(ctx);
  const { ok, state } = shell;
  const ledger = join(state, "mistakes.jsonl");
  const groups = join(state, "mistake-groups.json");
  const mistake = (...args: string[]) => ok("mistake", ...args);
  const group = (id: string, name: string, against: string, ...keys: string[]) =>
    mistake("group", id, name, "--against", against, ...keys);
  return { ...shell, ledger, groups, mistake, group };
}

it("shep mistake records each time, with where it happened and its key's group", (ctx) => {
  const { repo, worktree, group, mistake, ledger } = mistakes(ctx);
  const app = repo("app");
  const login = worktree(app, "login");
  group("G7", "Test isolation", "tool");
  expect(
    mistake(
      "pipefail-grep-q",
      "printf | grep -q under pipefail\n  SIGPIPEd",
      "--group",
      "G7",
      "--repo",
      login,
      "--issue",
      "app-1",
    ),
  ).toBe("recorded pipefail-grep-q (G7): printf | grep -q under pipefail SIGPIPEd");
  expect(json(ledger)).toMatchObject({
    key: "pipefail-grep-q",
    repo: app,
    issue: "app-1",
    at: expect.stringMatching(/^\d{4}-/),
  });
  expect(mistake("pipefail-grep-q", "again, no --group")).toMatch(
    /^recorded pipefail-grep-q \(G7\): again, no --group/,
  );
});

it("shep mistake group makes or renames a group and moves keys into it", (ctx) => {
  const { group, fail, groups, ledger } = mistakes(ctx);
  expect(group("G2", "Bespoke checks", "process", "verify-log-word-match")).toBe(
    "group G2 Bespoke checks: counts against the process, 1 key",
  );
  expect(group("G7", "Test isolation", "tool", "verify-log-word-match", "tests-touch-real-state")).toBe(
    "group G7 Test isolation: counts against a tool, 2 keys",
  );
  expect(group("G2", "Bespoke verification", "process")).toBe(
    "group G2 Bespoke verification: counts against the process, 0 keys",
  );
  const data = json(groups);
  expect(data.groups.G2).toEqual({ name: "Bespoke verification", against: "process" });
  expect(data.keys).toEqual({ "verify-log-word-match": "G7", "tests-touch-real-state": "G7" });
  expect(fail("mistake", "verify-log-word-match", "matched a word in the log", "--group", "G2")).toContain(
    'verify-log-word-match is in group G7; move it, with all its entries, by: bercail shep mistake group G2 "NAME" --against KIND verify-log-word-match',
  );
  expect(existsSync(ledger)).toBe(false);
});

it("shep mistake asks for a fix from the second time a group shows up, by what the group counts against", (ctx) => {
  const { repo, group, mistake } = mistakes(ctx);
  const app = repo("app");
  group("G2", "Bespoke verification", "process", "verify-log-word-match", "native-response-shape-assumption");
  group("G5", "Landing by hand", "conduct", "merged-on-red-ci");
  group("G7", "Test isolation", "tool", "pipefail-grep-q");
  const today = new Date().toISOString().slice(0, 10);
  expect(mistake("verify-log-word-match", "first", "--repo", app, "--issue", "app-1")).toBe(
    "recorded verify-log-word-match (G2): first",
  );
  mistake("pipefail-grep-q", "another group");
  expect(mistake("native-response-shape-assumption", "another key, same cause", "--issue", "app-2"))
    .toBe(`recorded native-response-shape-assumption (G2): another key, same cause
G2 Bespoke verification has now happened 2 times under 2 keys; the first: ${today} (app-1, ~/Work/app).
It counts against the process, not the desks: file an issue that removes or simplifies the step that caused it, instead of adding a check on the desks.`);
  const tool = mistake("pipefail-grep-q", "the same in doctor");
  expect(tool.split("\n").slice(-2)).toEqual([
    `G7 Test isolation has now happened 2 times under 1 key; the first: ${today}.`,
    "A mistake seen twice is fixed in the system: file an issue for a guardrail (a lint rule, a test, the guard, or a doctor check) instead of fixing it by hand again.",
  ]);
  mistake("merged-on-red-ci", "first");
  expect(mistake("merged-on-red-ci", "again")).toMatch(
    /file an issue for a rule in SHEP\.md or a skill, or a check that catches it, instead of fixing it by hand again\.$/,
  );
});

it("shep mistake list prints each group with its counts, then its keys, the most frequent first", (ctx) => {
  const { group, mistake, ledger } = mistakes(ctx);
  expect(mistake("list")).toBe(
    'no mistakes recorded yet; record one with: bercail shep mistake KEY "WHAT" --group ID [--repo DIR] [--issue ID]',
  );
  group("G8", "Spend", "tool");
  group("G5", "Landing by hand", "conduct");
  group("G7", "Test isolation", "tool");
  const today = new Date().toISOString().slice(0, 10);
  mistake("desk-pushed-main", "pushed master itself", "--group", "G5");
  mistake("pipefail-grep-q", "first", "--issue", "app-1", "--group", "G7");
  mistake("pipefail-grep-q", "second");
  mistake("tests-touch-real-state", "wrote the real handoffs.jsonl", "--group", "G7");
  appendFileSync(ledger, '{"at":"2026-11-13T00:00:00Z","key":"old-key","what":"from before groups"}\n');
  expect(mistake("list")).toBe(`G7 Test isolation (counts against a tool): 3 times, 2 keys
  pipefail-grep-q: 2 times
    ${today}  app-1: first
    ${today}  second
  tests-touch-real-state: 1 time
    ${today}  wrote the real handoffs.jsonl
G5 Landing by hand (counts against conduct): 1 time, 1 key
  desk-pushed-main: 1 time
    ${today}  pushed master itself
G8 Spend (counts against a tool): 0 times, 0 keys
no group (bercail shep mistake group ID "NAME" --against KIND KEY... puts a key in one): 1 time, 1 key
  old-key: 1 time
    2026-11-13  from before groups`);
  const list = JSON.parse(mistake("list", "--json"));
  expect(list).toMatchObject([
    {
      id: "G7",
      name: "Test isolation",
      against: "tool",
      count: 3,
      keys: [
        { key: "pipefail-grep-q", count: 2, entries: [{ what: "first" }, { what: "second" }] },
        { key: "tests-touch-real-state", count: 1, entries: [{ what: "wrote the real handoffs.jsonl" }] },
      ],
    },
    {
      id: "G5",
      name: "Landing by hand",
      against: "conduct",
      count: 1,
      keys: [{ key: "desk-pushed-main", count: 1, entries: [{ what: "pushed master itself" }] }],
      issues: [],
    },
    { id: "G8", name: "Spend", against: "tool", count: 0, keys: [], issues: [] },
    {
      id: null,
      name: null,
      against: null,
      count: 1,
      keys: [{ key: "old-key", count: 1, entries: [{ what: "from before groups" }] }],
      issues: [],
    },
  ]);
  expect(list[0].issues).toEqual([{ id: "app-1" }]);
  expect(list[0].keys[0].entries[0]).toEqual({ at: expect.stringMatching(`^${today}`), what: "first", issue: "app-1" });
  rmSync(ledger);
  expect(mistake("list", "--json")).toBe("[]");
});

it("shep mistake refuses a bad key, no WHAT, a new key with no group, or a --repo that is no checkout, and writes nothing", (ctx) => {
  const { dir, fail, usage, group, ledger, groups } = mistakes(ctx);
  expect(fail("mistake", "Bad Key", "x")).toContain("KEY is a short name in a-z, 0-9 and -");
  expect(usage("mistake", "some-key")).toContain('usage: bercail shep mistake KEY "WHAT"');
  expect(fail("mistake", "some-key", "x")).toContain("some-key is in no group yet: give it a --group");
  expect(fail("mistake", "some-key", "x", "--group", "G9")).toContain(
    'there is no group G9; make it with: bercail shep mistake group G9 "NAME" --against process|tool|conduct',
  );
  group("G9", "Secrets", "conduct");
  expect(fail("mistake", "some-key", "x", "--group", "G9", "--repo", dir)).toContain("is not a git checkout");
  expect(existsSync(ledger)).toBe(false);
  expect(json(groups).keys).toEqual({});
  expect(usage("mistake", "group", "G9", "Secrets", "--against", "people")).toContain(
    "--against is process, tool or conduct",
  );
  expect(fail("mistake", "group", "G9", "Secrets", "--against", "tool", "Bad Key")).toContain("KEY is a short name");
  expect(json(groups).groups.G9.against).toBe("conduct");
});
