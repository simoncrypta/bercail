// land --reviewed-by names a person in the commit. Exercise their answers through
// the question CLI, including what still counts after the desk replays its patch.
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate } from "./shell.ts";

const lgtm = "LGTM, merge to master";
const more = `echo more >>"$WT/file.txt"; git -C "$WT" add file.txt; described "$WT" 'file: add two lines'`;
const restage = `git -C "$WT" merge -q --ff-only master; described "$WT" 'file: add a line'`;
const pr = `printf 'push = "main"\\nintegrate = "pr"\\n' >"$WT/.bercail/policy.toml"
git -C "$WT" add -f .bercail/policy.toml`;
const hook = (body: string) =>
  `printf '#!/bin/sh\\n%s\\n' '${body}' >"$MAIN/.git/hooks/pre-commit"; chmod +x "$MAIN/.git/hooks/pre-commit"`;
const formatter = hook("printf formatted >file.txt && git add file.txt");

function setup(ctx: TestContext) {
  const { dir, env, run, need, needCompiled } = isolate();
  need(ctx, "git", "jq", "flock");
  needCompiled(ctx);
  Object.assign(env, { BATS_TEST_TMPDIR: dir, BATS_TEST_DIRNAME: `${env.ROOT}/tests`, GIT_ALLOW_PROTOCOL: "file:ssh" });
  const bash = (script: string, code = 0) => {
    const prelude = `source "$ROOT/tests/test_helper.bash"; source "$ROOT/tests/land_card.bash"`;
    const { status, output } = run(["bash", "-eo", "pipefail", "-c", `${prelude}; ${script}`]);
    expect(status, output).toBe(code);
    return output.replace(/\n$/, "");
  };
  bash(`TEST_REAL_HOME=$HOME TEST_REAL_PATH=$PATH
    land_setup
    declare -p BERCAIL_ROLE BERCAIL_LAND_POLL BERCAIL_LAND_TIMEOUT FAKE STATE LOG HERDR_APP_BIN HC_BIN BERCAIL_HERDR_LAYOUT MAIN WT ORIGIN BERCAIL >desk`);
  const sh = (script: string, code = 0) => bash(`source ./desk; ${script}`, code);
  const git = (args: string) => sh(`git -C "$WT" ${args}`);
  const tree = () => git("write-tree");
  const short = () => tree().slice(0, 12);
  const ask = (kind: "review" | "planning" | "land" = "review", push?: "merge" | "release", branch = "master") => {
    const token =
      kind === "land"
        ? sh("ask")
        : sh(String.raw`jq -nc --arg wt "$WT" --arg k ${kind} --arg push "${push ?? ""}" --arg branch "${branch}" '{
      requestId: "r-\($k)-\(now)", kind: $k, prompt: "Merge it?", options: ["LGTM, merge to \($branch)", "Not yet"],
      origin: {event: "chat", session: "shep", entry: null}, repo: $wt, issue: "app-1", topic: "app-1-\($k)-\(now)",
      desk: "t9", base: "origin/\($branch)", action: (if $k == "planning" then null else "merge" end)}
      | if $push == "" then . else .action = $push
        | .push = {approves: .options[0], remote: "origin", refs: ["refs/heads/\($branch)"]} end' |
      question create | jq -r '"\(.id)@\(.revision)"'`);
    expect(token).toMatch(/^Q\d+@\d+$/);
    return token;
  };
  const pick = (token = ask(), choice = lgtm) => {
    expect(JSON.parse(sh(`pick ${token} '${choice}'`))).toMatchObject({ accepted: true });
    return token;
  };
  const check = (token: string) => JSON.parse(sh(`question check ${token}`));
  const keepsPick = (highStakes = false) => {
    sh(`printf 'rebase_keeps_pick = true\\n${highStakes ? 'high_stakes = ["file.txt"]\\n' : ""}' >>"$MAIN/.bercail/policy.toml"
      git -C "$MAIN" commit -qam 'policy: keep picks'; git -C "$MAIN" push -q origin master
      "$BERCAIL" policy trust "$MAIN" >/dev/null
      ${restage}`);
  };
  const advance = (file: string) =>
    sh(`echo trunk >"$MAIN/${file}"; git -C "$MAIN" add ${file}
    git -C "$MAIN" commit -qm '${file}: add'; git -C "$MAIN" push -q origin master`);
  const replay = (file = "other.txt") => {
    advance(file);
    sh(restage);
  };
  const land = `"$BERCAIL" land "$WT" --reviewed-by Simon`;
  const starts = () => sh('cat "$STATE/starts"').split("\n");
  const refused = (reason: string) => {
    const head = git("rev-parse HEAD");
    const output = sh(land, 1);
    expect(output).toContain(reason);
    expect(git("rev-parse HEAD")).toBe(head);
    sh('[ ! -s "$STATE/starts" ]');
    return output;
  };
  const denied = (reason: string) => {
    const output = refused("bercail land: refusing --reviewed-by Simon:");
    expect(output).toContain(reason);
    expect(output).toMatch(/; ask them for their LGTM on a review card of this tree; nothing was committed$/);
  };
  const stale = (token: string, original: string) =>
    denied(`${token} was answered on the staged tree ${original}, not ${short()}`);
  const commit = () => {
    const staged = tree();
    sh(land);
    const sha = git("rev-parse HEAD");
    expect(git("rev-parse HEAD^{tree}")).toBe(staged);
    expect(git("log -1 --format=%B")).toMatch(/; reviewed by Simon$/m);
    expect(starts()).toEqual([expect.stringContaining(`land --wait ${sha} --branch login `)]);
  };
  return { sh, git, tree, short, ask, pick, check, keepsPick, advance, replay, starts, refused, denied, stale, commit };
}

it("refuses a missing, planning, withdrawn or different-tree LGTM", (ctx) => {
  const { sh, short, denied, stale, ask, pick } = setup(ctx);
  const original = short();
  denied(
    `refusing --reviewed-by Simon: no answered review, action or land card in this repo is the person's LGTM of the staged tree ${original}; ask them`,
  );
  const plan = pick(ask("planning"));
  denied(`the newest on this worktree, ${plan} is a planning card, not a review of a staged tree; ask them`);
  // Answer the older card last. Answer order wins, not question order.
  const older = ask();
  pick();
  pick(older, "Not yet");
  denied(`${older}, the newest answer on the staged tree ${original}, is "Not yet", not one of "LGTM"`);
  const token = pick();
  sh(more);
  stale(token, original);
});

it("credits the reviewer after an LGTM on the staged tree", (ctx) => {
  const { pick, commit } = setup(ctx);
  pick();
  commit();
});

function mainDesk(ctx: TestContext) {
  const desk = setup(ctx);
  desk.sh(`git -C "$MAIN" switch -qc main
    git -C "$MAIN" push -qu origin main
    git -C "$ORIGIN" symbolic-ref HEAD refs/heads/main
    git -C "$MAIN" remote set-head origin main`);
  const stack = () => JSON.parse(desk.sh(`question stack-approval "$WT" ${desk.tree()} main`));
  return { ...desk, stack };
}

it("credits the reviewer and approves a stack for LGTM, merge to main when main is trunk", (ctx) => {
  const { ask, pick, stack, commit } = mainDesk(ctx);
  const token = pick(ask("review", "merge", "main"), "LGTM, merge to main");
  const approval = stack();
  commit();
  expect(approval).toMatchObject({ approved: token, ships: true });
});

it("refuses a card naming master as both base and merge choice when main is trunk", (ctx) => {
  const { ask, pick, stack, denied } = mainDesk(ctx);
  pick(ask("review", "merge"));
  denied('is "LGTM, merge to master", not one of "LGTM", "LGTM, commit it", "LGTM, merge to main", "LGTM, ship it"');
  expect(stack().approved).toBeNull();
});

it("carries an LGTM only for the same patch under a still trusted policy", (ctx) => {
  const { sh, keepsPick, pick, replay, tree, short, check, stale, commit } = setup(ctx);
  keepsPick();
  const original = short();
  const token = pick();
  expect(JSON.parse(sh(`card ${token}`)).rebaseKeepsPick).toBe(true);
  replay();
  const staged = tree();
  expect(check(token)).toMatchObject({ status: "fresh", rebased: { tree: staged } });
  sh(more);
  stale(token, original);
  sh(`git -C "$WT" read-tree ${staged}; git -C "$WT" checkout -- file.txt
    described "$WT" 'file: add a line'; "$BERCAIL" policy untrust "$MAIN"`);
  stale(token, original);
  sh('"$BERCAIL" policy trust "$MAIN"');
  expect(tree()).toBe(staged);
  commit();
});

function squashDesk(ctx: TestContext) {
  const desk = setup(ctx);
  desk.keepsPick();
  desk.git("commit -qm 'file: original change'");
  desk.sh(more);
  const original = desk.short();
  const token = desk.pick();
  desk.git("reset --soft HEAD^");
  return { ...desk, original, token };
}

it("keeps the LGTM through a squash of a commit and staged CI fix onto newer trunk", (ctx) => {
  const { token, replay, check, tree, git, commit, sh } = squashDesk(ctx);
  replay();
  const replayed = { status: "fresh", rebased: { onto: git("rev-parse master"), tree: tree() } };
  expect(check(token)).toMatchObject(replayed);
  commit();
  expect(git("rev-parse HEAD^@")).toBe(replayed.rebased.onto);
  expect(git("log -1 --format=%s")).not.toBe("file: original change");
  expect(check(token)).toMatchObject(replayed);
  sh(more);
  expect(check(token).status).toBe("stale");
});

const touchAndRevert = `echo temporary >>"$MAIN/file.txt"
  git -C "$MAIN" commit -qam temporary; git -C "$MAIN" revert --no-edit HEAD`;

it.for(["whitespace", "extra file", "mode", "trunk edit and revert"])("refuses a squash: %s", (why, ctx) => {
  const { token, original, sh, git, replay, check, stale } = squashDesk(ctx);
  expect(check(token).status).toBe("fresh");
  if (why === "whitespace") sh(`git -C "$WT" show :file.txt | sed 's/more/m ore/' >"$WT/file.txt"`);
  if (why === "extra file") sh('echo extra >"$WT/extra.txt"');
  if (why === "mode") sh('chmod +x "$WT/file.txt"');
  if (why === "trunk edit and revert") sh(touchAndRevert);
  git("add -A");
  replay();
  expect(check(token).status).toBe("stale");
  stale(token, original);
});

it("refuses a squash after a trunk edit and revert even when the staged tree is identical", (ctx) => {
  const { token, sh, tree, check, refused } = squashDesk(ctx);
  const staged = tree();
  sh(`${touchAndRevert}; git -C "$MAIN" push -q origin master; ${restage}`);
  expect(tree()).toBe(staged);
  expect(check(token).status).toBe("stale");
  refused("bercail land: refusing --reviewed-by Simon:");
});

function policyDesk(ctx: TestContext) {
  const desk = setup(ctx);
  desk.keepsPick();
  desk.git("restore --staged --worktree file.txt");
  const hash = desk.sh('policy_change "Keep picks"');
  const answer = (action: "merge" | "release" = "merge") => desk.pick(desk.ask("review", action));
  return { ...desk, hash, answer };
}

it("carries a policy push through land and trusts only the replayed commit on origin, once", (ctx) => {
  const { sh, git, tree, answer, hash, advance, check, commit } = policyDesk(ctx);
  expect(JSON.parse(sh('"$BERCAIL" policy show --json "$WT"')).trusted).toBe(false);
  const token = answer();
  const original = git("rev-parse HEAD");
  const spec = (sha: string) => `${sha}^{commit}:refs/heads/master`;
  const approve = (sha: string) => JSON.parse(sh(`question push-approval "$WT" origin '${spec(sha)}'`)).approved;
  const trust = () => JSON.parse(sh(`question policy-trust ${token}`)).trusted;
  expect(approve(original)).toBeNull();
  advance("other.txt");
  expect(check(token)).toMatchObject({ status: "fresh", behind: { commits: 1 } });
  git("merge -q --ff-only master");
  sh('described "$WT" "policy: Keep picks"');
  expect(check(token)).toMatchObject({ status: "fresh", rebased: { tree: tree() } });
  expect(approve(git("rev-parse HEAD"))).toBeNull();
  commit();
  const sha = git("rev-parse HEAD");
  expect(approve(original)).toBeNull();
  expect(approve(sha)).toBe(token);
  expect(approve(sha)).toBeNull();
  expect(trust()).toBeNull();
  expect(sh("trusted_hash")).not.toBe(hash);
  git(`push -q origin '${spec(sha)}'`);
  expect(trust()).toBe(hash);
  expect(sh("trusted_hash")).toBe(hash);
  expect(trust()).toBeNull();
});

it("drops a policy push behind a trunk edit and revert, even after an exact replay", (ctx) => {
  const { sh, git, tree, answer, check } = policyDesk(ctx);
  const token = answer();
  sh(`echo '# temporary' >>"$MAIN/.bercail/policy.toml"
    git -C "$MAIN" commit -qam temporary; git -C "$MAIN" revert --no-edit HEAD
    git -C "$MAIN" push -q origin master`);
  expect(check(token).status).toBe("stale");
  // Identical trees alone must not credit this LGTM after a policy edit and revert.
  expect(JSON.parse(sh(`question review-approval "$WT" ${tree()} master`)).approved).toBeNull();
  git("commit -qm 'policy: Keep picks'");
  expect(check(token).status).toBe("stale");
  git("rebase master");
  expect(check(token).status).toBe("stale");
});

it.for(["release", "mixed patch", "untrusted at ask", "untrusted at check", "changed hunk"])(
  "drops a policy push: %s",
  (why, ctx) => {
    const { sh, git, answer, replay, check } = policyDesk(ctx);
    const untrust = '"$BERCAIL" policy untrust "$MAIN"';
    if (why === "mixed patch") sh(more);
    if (why === "untrusted at ask") sh(untrust);
    const token = answer(why === "release" ? "release" : "merge");
    if (why === "untrusted at ask") sh('"$BERCAIL" policy trust "$MAIN"');
    if (why === "untrusted at check") sh(untrust);
    replay();
    if (why === "changed hunk") {
      git("restore --staged --worktree .bercail/policy.toml");
      sh('policy_change "Keep  picks"'); // Same stable patch-id, different bytes.
    }
    expect(check(token).status).toBe("stale");
  },
);

it("accepts a rebased LGTM behind trunk but waits for the desk to catch up", (ctx) => {
  const { keepsPick, pick, replay, advance, check, tree, refused, commit } = setup(ctx);
  keepsPick();
  const token = pick();
  replay();
  const staged = tree();
  advance("more.txt");
  expect(check(token)).toMatchObject({ status: "fresh", rebased: { tree: staged }, behind: { commits: 1 } });
  const output = refused("bercail land: refusing to commit: the base moved:");
  expect(output).toContain("no commit was made");
  expect(output).not.toContain("refusing --reviewed-by");
  replay("again.txt");
  commit();
});

it("drops the carried LGTM when trunk later touches the patch's path", (ctx) => {
  const { sh, keepsPick, short, pick, replay, check, stale } = setup(ctx);
  keepsPick();
  const original = short();
  const token = pick();
  replay();
  sh(`echo 'the trunk has it too' >"$MAIN/file.txt"
    git -C "$MAIN" commit -qam 'file.txt: another change'; git -C "$MAIN" push -q origin master`);
  const result = check(token);
  expect(result.status).toBe("stale");
  expect(result).not.toHaveProperty("rebased");
  expect(result).not.toHaveProperty("behind");
  stale(token, original);
});

it("never carries a land card's LGTM across a replay", (ctx) => {
  const { sh, keepsPick, short, pick, ask, starts, replay, stale } = setup(ctx);
  keepsPick(true);
  const original = short();
  const token = pick(ask("land"), "LGTM, ship it");
  // Separate the worker the pick starts from any CI wait the refusal might start.
  expect(starts()).toEqual([expect.stringContaining(`land run ${token} `)]);
  sh('mv "$STATE/starts" "$STATE/worker"');
  replay();
  stale(token, original);
});

it.for(["before a replay", "between two replays"])("keeps a Not yet %s", (when, ctx) => {
  const { keepsPick, pick, replay, ask, short, denied } = setup(ctx);
  keepsPick(true);
  pick();
  if (when === "between two replays") replay();
  const original = short();
  const token = pick(ask("land"), "Not yet");
  replay(when === "before a replay" ? "other.txt" : "more.txt");
  denied(`${token}, the newest answer on the staged tree ${original}, before the replay onto ${short()}, is "Not yet"`);
});

it("undoes a PR commit a hook changed after review and leaves the edit staged", (ctx) => {
  const { sh, git, pick, refused } = setup(ctx);
  sh(`${pr}; described "$WT" 'file: add a line'`);
  pick();
  sh(formatter);
  expect(refused("a hook changed it")).toContain("no CI wait was started");
  expect(git("show :file.txt")).toBe("formatted");
});

it("keeps a PR merge after a refusing or rewriting hook and commits both parents once reviewed", (ctx) => {
  const { sh, git, pick, refused, commit } = setup(ctx);
  sh(`git -C "$WT" commit -qm 'login: the change'
    echo trunk >"$MAIN/other.txt"; git -C "$MAIN" add other.txt; git -C "$MAIN" commit -qm 'other: add'`);
  const head = git("rev-parse HEAD");
  const tip = git("rev-parse master");
  sh(`git -C "$WT" merge -q --no-commit --no-ff master
    ${pr}; described "$WT" 'login: merge master'`);
  pick();
  sh(hook("exit 1"));
  const output = refused("git commit failed");
  expect(output).toContain("nothing was committed");
  expect(output).not.toContain("could not put");
  expect(git("rev-parse MERGE_HEAD")).toBe(tip);
  sh(formatter);
  refused("a hook changed it");
  expect(git("rev-parse MERGE_HEAD")).toBe(tip);
  expect(git("show :file.txt")).toBe("formatted");
  sh(`rm -f "$MAIN/.git/hooks/pre-commit"; described "$WT" 'login: merge master'`);
  pick();
  commit();
  expect(git("rev-parse HEAD^@")).toBe(`${head}\n${tip}`);
});
