import { appendFileSync, mkdirSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { cli, fizzyCard, json, read, todo } from "./todo.ts";

it("todo add --issue puts the id only in the notes' last line, and an issue bd does not know writes nothing", (ctx) => {
  const { fizzy, bercailBoard, repoWithIssue, ledger, log, ok, checked, nothingAdded } = todo(ctx);
  const { cards } = fizzy();
  bercailBoard();
  const repo = repoWithIssue();
  ok("add", "Create the tailnet login", "--issue", "app-7", "--repo", repo);
  expect(json(cards)[0].title).toBe("Create the tailnet login");
  expect(JSON.parse(ok("list", "--json"))[0].notes).toBe("bercail: app-7 in app");
  unlinkSync(ledger);
  writeFileSync(log, "");
  expect(checked([...cli, "add", "Create the login", "--issue", "app-9"], 1, repo)).toBe(
    `bercail todo: bd does not know app-9 in ${repo}; pass its checkout with --repo`,
  );
  nothingAdded();
});

function runbook(ctx: TestContext) {
  const shell = todo(ctx);
  const { init, git, bercailBoard } = shell;
  bercailBoard();
  const repo = init("ops");
  const desk = `${repo}.desk`;
  const file = join(repo, "docs/run.md");
  mkdirSync(join(repo, "docs"));
  writeFileSync(
    file,
    `# Runbook

## Steps

### 1. Prepare the box

**Who.** You, from the main checkout.

**1.1 Build,** in the main checkout:

\`\`\`sh
make image
\`\`\`

**1.2 Probe,** with the image from 1.1:

\`\`\`sh
# needs the image
sudo bash probe.sh
\`\`\`

Pass: it prints pass.

**1.3 Start:**

\`\`\`sh
sudo systemctl start app
\`\`\`

## Appendix

### 1. The old setup
`,
  );
  git(repo, "add", "docs/run.md");
  git(repo, "commit", "-qm", "runbook");
  git(repo, "worktree", "add", "-q", desk, "-b", "desk");
  const at = `${git(repo, "rev-parse", "--short", "HEAD")} (main)`;
  return { ...shell, repo, desk, file, at };
}

it("todo add --from-doc carries the step whole, its section's lead and the steps before it by name, as the main checkout's commit has them", (ctx) => {
  const { fizzy, repo, desk, file, at, git, checked, ok, dir } = runbook(ctx);
  fizzy();
  writeFileSync(file, read(file).replace("probe.sh", "edited.sh"));
  const expected = `From docs/run.md#1.2 at ${at}:

Its section:

### 1. Prepare the box

**Who.** You, from the main checkout.

The steps before it, named here, not quoted (each is its own todo):

**1.1 Build,** in the main checkout:

The step:

**1.2 Probe,** with the image from 1.1:

\`\`\`sh
# needs the image
sudo bash probe.sh
\`\`\`

Pass: it prints pass.`;
  expect(
    ok(
      "add",
      "Run the probe on the box",
      "--notes",
      "After the deploy.",
      "--from-doc",
      "docs/run.md#1.2",
      "--repo",
      desk,
    ),
  ).toBe(`bercail todo: warning: docs/run.md in ${repo} differs from its commit; the todo quotes ${at}
added to bercail: Run the probe on the box · ${fizzyCard}/40`);
  expect(JSON.parse(ok("list", "--json"))[0].notes).toBe(`After the deploy.\n\n${expected}`);
  // Only stdout is for quoting in chat, not the warning about the dirty file.
  const step = (cwd: string, ...args: string[]) =>
    checked(["bash", "-c", 'exec "$@" 2>/dev/null', "step", ...cli, "step", ...args], 0, cwd);
  expect(step(desk, "docs/run.md#1.2")).toBe(expected);
  expect(
    step(dir, "docs/run.md#1-prepare-the-box", "--repo", repo).endsWith(
      "\n**1.3 Start:**\n\n```sh\nsudo systemctl start app\n```",
    ),
  ).toBe(true);

  writeFileSync(join(repo, "docs/flat.md"), "**1 Build:**\n\n```sh\nmake image\n```\n\n**2 Run:** ./run\n");
  git(repo, "add", "docs/flat.md");
  git(repo, "commit", "-qm", "flat");
  expect(step(dir, "docs/flat.md#2", "--repo", repo))
    .toBe(`From docs/flat.md#2 at ${git(repo, "rev-parse", "--short", "HEAD")} (main):

The steps before it, named here, not quoted (each is its own todo):

**1 Build:**

The step:

**2 Run:** ./run`);
});

it("todo add --from-doc refuses a step it cannot name exactly, or that only a branch has, and adds nothing", (ctx) => {
  const { repo, desk, at, git, fail, usage, nothingAdded } = runbook(ctx);
  appendFileSync(join(desk, "docs/run.md"), "\n**1.4 Stop:** sudo systemctl stop app\n");
  git(desk, "commit", "-qam", "step 1.4");
  expect(fail("add", "Stop the app", "--from-doc", "docs/run.md#1.4", "--repo", desk)).toBe(
    `bercail todo: no step 1.4 in docs/run.md at ${at} in ${repo}: name a heading's anchor or a step's label as the doc has it, and land a desk's branch before handing out its step`,
  );
  expect(fail("add", "Prepare", "--from-doc", "docs/run.md#1", "--repo", desk))
    .toBe(`bercail todo: 1 names several steps in docs/run.md at ${at}, so none is quoted:
5: ### 1. Prepare the box
32: ### 1. The old setup`);
  for (const ref of ["", "docs/run.md", "/etc/run.md#1.2", "../ops/docs/run.md#1.2"])
    expect(usage("add", "Probe", "--from-doc", ref, "--repo", desk)).toMatch(
      /^bercail todo: --from-doc takes FILE#STEP/,
    );
  expect(usage("add", "Probe", "--repo", desk, "--from-doc")).toMatch(/^bercail todo: --from-doc takes FILE#STEP/);
  nothingAdded();
});

it("todo step reads a heading's accents in a C locale, from the commit of a checkout on no branch", (ctx) => {
  const { repo, env, git, ok } = runbook(ctx);
  writeFileSync(join(repo, "docs/a#b.md"), "# Vérifier l'accès\n");
  git(repo, "add", "docs");
  git(repo, "commit", "-qm", "accents");
  git(repo, "checkout", "-q", "--detach");
  env.LC_ALL = "C";
  expect(ok("step", "docs/a#b.md#vérifier-laccès", `--repo=${repo}`)).toBe(
    `From docs/a#b.md#vérifier-laccès at ${git(repo, "rev-parse", "--short", "HEAD")}:\n\nThe step:\n\n# Vérifier l'accès`,
  );
});

it("todo step says which of its words, folder, commit or doc is wrong", (ctx) => {
  const { repo, desk, at, dir, init, fail, usage } = runbook(ctx);
  for (const words of [
    [],
    ["--json"],
    ["--repo", repo],
    ["docs/run.md#1.1", "docs/run.md#1.2"],
    ["docs/run.md#1.1", "--json"],
  ])
    expect(usage("step", ...words)).toBe("bercail todo: usage: bercail todo step FILE#STEP [--repo DIR]");
  expect(usage("step", "docs/../run.md#1", "--repo", repo)).toMatch(/^bercail todo: --from-doc takes FILE#STEP/);
  expect(fail("step", "docs/run.md#1.1", "--repo", join(dir, "none"))).toBe(
    `bercail todo: no folder ${join(dir, "none")}; pass the repo's checkout with --repo`,
  );
  const empty = init("empty");
  for (const folder of [empty, realpathSync(dir)])
    expect(fail("step", "docs/run.md#1.1", "--repo", folder)).toBe(
      `bercail todo: ${folder} has no commit to read docs/run.md from; pass the repo's checkout with --repo`,
    );
  expect(fail("step", "run.md#1.1", "--repo", desk)).toBe(
    `bercail todo: no run.md at ${at} in ${repo}: name it from the repo's root, and land a desk's branch before handing out its doc`,
  );
});

it("todo add --issue comments the issue in the repo's own beads, not a store bercail inherited, under the caller's actor", (ctx) => {
  const { fizzy, bercailBoard, repoWithIssue, home, dir, env, ok } = todo(ctx);
  fizzy();
  bercailBoard();
  const repo = repoWithIssue();
  env.BEADS_DIR = join(dir, "other/.beads");
  env.BEADS_ACTOR = "shep";
  ok("add", "Create the tailnet login", "--issue", "app-7", "--repo", repo);
  expect(read(join(home, "bd-env"))).toBe("show unset shep\ncomment unset shep\n");
});

it("todo add --issue prints bd's error when bd gives no answer in time, and writes nothing", (ctx) => {
  const { bercailBoard, repoWithIssue, stub, fail, nothingAdded } = todo(ctx);
  bercailBoard();
  const repo = repoWithIssue();
  // Stay silent past the real 10-second bd deadline.
  stub("bd", "exec sleep 30");
  expect(fail("add", "Create the tailnet login", "--issue", "app-7", "--repo", repo)).toBe(
    `bd show app-7 in ${repo} failed: no answer within 10 seconds`,
  );
  nothingAdded();
});

it("todo add --issue prints bd's error when another bd's maintenance holds the workspace, and writes nothing", (ctx) => {
  const { bercailBoard, repoWithIssue, stub, fail, nothingAdded } = todo(ctx);
  bercailBoard();
  const repo = repoWithIssue();
  const busy =
    "a maintenance operation is running on this workspace; retry when it completes: workspacegate: held by another bd process: workspace gate busy";
  stub("bd", `echo '{"error":"${busy}"}'; exit 1`);
  expect(fail("add", "Create the tailnet login", "--issue", "app-7", "--repo", repo)).toBe(
    `bd show app-7 in ${repo} failed: ${busy}`,
  );
  nothingAdded();
});

it("todo add --issue trail:N links the todo in the trail's comments on this machine, and a trail Entire does not have writes nothing", (ctx) => {
  const { fizzy, bercailBoard, needCompiled, init, git, stub, state, ledger, log, ok, fail, nothingAdded } = todo(ctx);
  needCompiled(ctx);
  fizzy();
  bercailBoard();
  const repo = init("app");
  git(repo, "remote", "add", "origin", "entire://entire.example/et/proj/app");
  stub(
    "entire",
    `printf 'entire %s\\n' "$*" >>"$LOG"
    trail='{"number":3,"title":"Put the HA box on the tailnet","status":"open","phase":"planning","repoIds":["R1"],"changes":[]}'
    case "$1 $2" in
      "repo view") echo '{"id":"R1"}' ;;
      "trail list") printf '{"items":[%s],"nextPageToken":null}\\n' "$trail" ;;
      "trail show") [ "$3" = 3 ] || { echo "project trail #$3 not found" >&2; exit 1; }; echo "$trail" ;;
      *) exit 2 ;;
    esac`,
  );
  ok("add", "Create the tailnet login", "--issue", "trail:3", "--repo", repo);
  expect(JSON.parse(ok("list", "--json"))[0].notes).toBe("bercail: trail:3 in app");
  const jobs = join(state, "jobs");
  const comments = readdirSync(jobs, { recursive: true, encoding: "utf8" }).filter((file) =>
    file.endsWith("/3.comments.jsonl"),
  );
  expect(comments).toHaveLength(1);
  expect(json(join(jobs, comments[0]!)).text).toMatch(
    /^bercail todo: "Create the tailnet login" waits on the person in fizzy/,
  );
  expect(read(log)).not.toMatch(/^bd /m);
  unlinkSync(ledger);
  writeFileSync(log, "");
  expect(fail("add", "Create the login", "--issue", "trail:9", "--repo", repo)).toBe(
    `bercail todo: Entire has no trail:9 for ${repo} (bercail job show trail:9 --repo ${repo}); pass its checkout with --repo`,
  );
  nothingAdded();
});
