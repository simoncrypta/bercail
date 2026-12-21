import { appendFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { shepContext, writeJson } from "./shep_context.ts";
import { ROOT } from "./shell.ts";

it("shep repos finds the main checkouts from config, trusted policies, handoffs, live desks and the extras file", (ctx) => {
  const { home, repo, worktree, work, config, state, records, record, desk, repos, ok } = shepContext(ctx);
  const [a, b, c, d, e, f, g, h] = ["a", "b", "c", "d", "e", "f", "g", "h"].map(repo);
  const feat = worktree(c, "feat");
  const sub = join(worktree(e, "desk"), "sub");
  mkdirSync(sub);
  writeFileSync(
    config,
    `[git]
"~/Work/a" = "gh"

[policy."${b}"]
commit = "ask"
`,
  );
  writeJson(join(state, "../policy-trust.json"), { [g]: { file: "x", sha256: "y" } });
  record({ path: feat, branch: "feat", issue: "c-1" });
  // A gone checkout counts for the repo its record names. Never guess h from h.old.
  record({ path: join(work, "d-trees/feat-x"), branch: "feat/x", issue: "d-1", repo: d });
  record({ path: `${h}.old`, branch: "old", issue: "h-1" });
  record({ path: join(work, "nothere"), issue: "x-1" });
  appendFileSync(records, "not json\n");
  desk("t9", sub, "working");
  desk("t8", home, "idle");
  writeFileSync(repos, "# my other repos\n  ~/Work/f  \n/no/such/repo\n\n");
  expect(JSON.parse(ok("repos", "--json"))).toMatchObject([
    { path: a, from: ["config"] },
    { path: b, from: ["config"] },
    { path: c, from: ["handoffs"] },
    { path: d, from: ["handoffs"] },
    { path: e, from: ["desks"] },
    { path: f, from: ["extras"] },
    { path: g, from: ["trust"] },
  ]);
});

it("shep repos shows each repo's git backend, policy trust and open issue count", (ctx) => {
  const { repo, checked, config, issues, repos, ok } = shepContext(ctx);
  const a = repo("a");
  const b = repo("b");
  const c = repo("c");
  rmSync(join(c, ".beads"), { recursive: true });
  for (const path of [a, b]) {
    mkdirSync(join(path, ".bercail"));
    writeFileSync(join(path, ".bercail/policy.toml"), 'commit = "allow"\n');
  }
  checked([join(ROOT, "bin/bercail"), "policy", "trust", a]);
  writeFileSync(config, '[git]\n"~/Work/a" = "gt"\n');
  issues(a, ["a-1", "One", "open"], ["a-2", "Two", "in_progress"], ["a-3", "Three", "closed"]);
  writeFileSync(repos, `${a}\n${b}\n${c}\n`);
  expect(JSON.parse(ok("repos", "--json"))).toMatchObject([
    { backend: "gt", policy: "trusted", open: 2 },
    { backend: "gh", policy: "untrusted", open: null },
    { backend: "gh", policy: "none", open: null },
  ]);
  expect(ok("repos")).toBe(`~/Work/a  gt  policy trusted    2 open  (config, extras, trust)
~/Work/b  gh  policy untrusted  UNKNOWN (beads unavailable)  (extras)
~/Work/c  gh  no policy         no beads  (extras)`);
});

it("shep repos counts a list larger than one argument and never counts a failed read as zero", (ctx) => {
  const { repo, repos, ok } = shepContext(ctx);
  const app = repo("app");
  writeFileSync(repos, `${app}\n`);
  const file = join(app, ".beads/fake/list.json");
  writeJson(
    file,
    Array.from({ length: 2500 }, (_, i) => ({ id: `app-${i}`, title: "A backlog entry", status: "open" })),
  );
  expect(JSON.parse(ok("repos", "--json"))).toMatchObject([{ open: 2500 }]);
  writeJson(file, { error: "not a list" });
  expect(JSON.parse(ok("repos", "--json"))).toMatchObject([{ open: null }]);
});

it("shep repos counts open issues when bd reports a busy gate once on stderr", (ctx) => {
  const { repo, repos, stub, ok } = shepContext(ctx);
  writeFileSync(repos, `${repo("a")}\n`);
  stub(
    "bd",
    `if [ ! -e "$0.busy" ]; then
    : >"$0.busy"
    echo 'workspace gate busy' >&2
    exit 1
  fi
  echo '[{"id":"a-1","status":"open"}]'`,
  );
  expect(JSON.parse(ok("repos", "--json"))).toMatchObject([{ open: 1 }]);
});

it("shep repos counts the open issues of a bd that takes 3 seconds, as one under load does", (ctx) => {
  const { dir, repo, issues, repos, stub, ok } = shepContext(ctx);
  const a = repo("a");
  issues(a, ["a-1", "One", "open"]);
  writeFileSync(repos, `${a}\n`);
  renameSync(join(dir, "bin/bd"), join(dir, "bin/bd-now"));
  stub("bd", 'sleep 3\nexec bd-now "$@"');
  expect(JSON.parse(ok("repos", "--json"))).toMatchObject([{ open: 1 }]);
});
