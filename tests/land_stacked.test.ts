// bercail land on a stacked desk, refused until its parent landed and then restacked; a
// staged or committed merge of the trunk, flattened to one commit where the policy
// integrates direct; and a rerun after the commit.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@effect/vitest";
import { busyOnce } from "./bd_busy.ts";
import {
  posixOnly,
  SLOW,
  STAND_INS,
  dir,
  repo,
  sh,
  land,
  head,
  short,
  logText,
  clearLog,
  clearInbox,
  event,
  hcLine,
  startedText,
  started,
  refusedWith,
  green,
  MOVED,
  refusedStacked,
} from "./land_fixture.ts";

// The parent's head as cut, which stacked() commits on parent.
const cut = () => sh("git rev-parse parent");

posixOnly(
  "a handoff line that is no object hides no record after it: the stacked desk is still refused",
  () => {
    sh(`stacked
{ printf '5\\n["a"]\\n"text"\\nnull\\n'; cat "$XDG_STATE_HOME/bercail/handoffs.jsonl"; } >"$TMPDIR/h"
mv "$TMPDIR/h" "$XDG_STATE_HOME/bercail/handoffs.jsonl"`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
  },
  SLOW,
);

posixOnly(
  "a stack check still identifies the parent when bd's workspace gate is busy once",
  () => {
    sh("stacked");
    busyOnce(join(dir, "bin/bd"), "show");
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
  },
  SLOW,
);

posixOnly(
  "a stack check whose bd a signal kills says so, with its status, and commits nothing",
  () => {
    sh("stacked");
    writeFileSync(join(dir, "bin/bd"), `#!/usr/bin/env bash\nprintf 'bd %s\\n' "$*" >>"$LOG"\nkill -TERM "$$"\n`, {
      mode: 0o755,
    });
    const before = head();
    const ran = land(repo);
    expect(ran.status).not.toBe(0);
    expect(ran.stderr).toContain(`bd show bercail-c1 in ${repo} failed: status 143`);
    expect(ran.stderr).not.toContain("command not found");
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "a bd answer is taken at its word while a helper bd started holds its stdout: the stack is still refused by name",
  () => {
    sh("stacked");
    writeFileSync(
      join(dir, "bin/bd"),
      (STAND_INS.bd ?? "").replace(
        'printf \'bd %s\\n\' "$*" >>"$LOG"\n',
        'printf \'bd %s\\n\' "$*" >>"$LOG"\nsleep 15 2>/dev/null &\n',
      ),
      { mode: 0o755 },
    );
    expect(readFileSync(join(dir, "bin/bd"), "utf8")).toContain("sleep 15");
    const t0 = Date.now();
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    expect(Date.now() - t0, "no wait for the helper").toBeLessThan(8000);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a desk stacked on a parent that has not landed is refused by name: as cut, past a moved trunk, restacked early, at the parent's own commit, or with the parent closed unlanded",
  () => {
    sh("stacked");
    const CUT = cut();
    const ran = refusedStacked(
      `is stacked on bercail-p1, which cannot be shown landed: its head as cut, ${short(CUT)}, does not merge into main without changing it, and bercail-p1 is not closed as landed there. Land bercail-p1 first; then the desk moves HEAD to main's tip with only its own change staged, and runs /validate again; no commit was made`,
    );
    expect(ran.stderr).toBe(
      `bercail land: refusing to commit: bercail-c1 is stacked on bercail-p1, which cannot be shown landed: its head as cut, ${short(CUT)}, does not merge into main without changing it, and bercail-p1 is not closed as landed there. Land bercail-p1 first; then the desk moves HEAD to main's tip with only its own change staged, and runs /validate again; no commit was made\n`,
    );
    expect(logText(), "bd was asked for the job, then its parent").toBe(
      "bd show bercail-c1 --json\nbd show bercail-p1 --json\n",
    );
    // The trunk moved on its own: the stack is still what is named.
    const base = sh("git rev-parse main");
    sh(`git update-ref refs/heads/main "$(git commit-tree -p main -m later "$(git rev-parse 'main^{tree}')")"`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    sh(`git update-ref refs/heads/main ${base}`);
    // Restacked early: the parent's work is in the staged change. A close that is not a land on the trunk proves nothing.
    sh("restack");
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    sh('parent closed "dropped"');
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    sh(`parent closed "Landed on main as ${CUT.slice(0, 7)}"`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    // A parent issue bd does not know.
    rmSync(join(dir, "bd/bercail-p1.json"));
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    // Nothing of its own: the parent's commit itself, described as HEAD's tree.
    sh(`parent in_progress; git reset -q --hard ${CUT}; retree`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
  },
  SLOW,
);

posixOnly("a closed unproved parent offers a separate rebuild even with only the child's file staged", () => {
  sh('stacked; parent closed dropped; own_change; mv parent.txt "$TMPDIR/leftover"');
  expect(sh("git diff --cached --name-only")).toBe("file.txt");
  const ran = refusedStacked("is stacked on bercail-p1");
  expect(ran.stderr).toContain("new job");
  expect(ran.stderr).not.toContain("Land bercail-p1 first");
});

posixOnly("reopening an existing branch cannot hide its original handoff cut", () => {
  sh(`stacked
    printf '[{"id":"bercail-c1"}]' >"$BD/bercail-c1.json"
    handoff --arg c "$(git rev-parse parent)" '. + {cut:$c, parent:"parent"}'
    f="$XDG_STATE_HOME/bercail/handoffs.jsonl"
    jq -c 'del(.base,.cut,.parent) + {branch:"feature"}' "$f" >"$TMPDIR/reopen"
    cat "$TMPDIR/reopen" >>"$f"`);
  refusedStacked("is stacked on parent");
});

posixOnly("a default trunk cut cannot replace the missing job record", () => {
  sh(`stacked; own_change; mv parent.txt "$TMPDIR/leftover"
    handoff --arg h "$(git rev-parse main)" '. + {base:$h,cut:$h,target:"task:bercail-c1"}'`);
  rmSync(join(dir, "bd/bercail-c1.json"));
  const before = head();
  const ran = land(repo);
  refusedWith(ran, before, ran.stderr);
  expect(ran.stderr).toContain("cannot verify bercail-c1's stack");
});

posixOnly("an unreadable stack or a reply for another job cannot authorize a direct land", () => {
  sh("stacked; restack");
  const child = join(dir, "bd/bercail-c1.json");
  const original = readFileSync(child, "utf8");
  for (const stack of [null, {}, { parents: [] }, { parents: [{ task: "task:bercail-p1" }] }]) {
    const job = JSON.parse(original);
    job[0].metadata.bercail_task.stack = stack;
    writeFileSync(child, JSON.stringify(job));
    refusedStacked("has an invalid stack");
  }
  writeFileSync(child, original);
  sh('parent closed "Landed on main as $(git rev-parse main)"');
  const parent = join(dir, "bd/bercail-p1.json");
  writeFileSync(parent, readFileSync(parent, "utf8").replace("bercail-p1", "bercail-other"));
  const before = head();
  const ran = land(repo);
  refusedWith(ran, before, ran.stderr);
  expect(ran.stderr).toContain("bd could not read bercail-p1");
});

posixOnly("when the parent advances during spawn, prove the actual cut and bind both commits", () => {
  sh(`stacked; parent closed dropped
    on_trunk parent.txt 'more work' parent
    handoff --arg h "$(git rev-parse main)" '. + {parent:"parent",cut:$h}'`);
  const actual = sh("git rev-parse main");
  const prove = (tip: string) => land("proof", repo, "bercail-c1", "main", tip);
  const digest = prove(actual).stdout.trim();
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  // The pin alone is on this trunk, not the additional work in the cut.
  expect(prove(cut()).stderr).toContain("is stacked on bercail-p1");
  sh(`pinned ${actual}`);
  const changed = prove(actual).stdout.trim();
  expect(changed).toMatch(/^[0-9a-f]{64}$/);
  expect(changed).not.toBe(digest);
});

posixOnly("an old retry after setup stopped before the first handoff cannot hide a later cut", () => {
  sh(`stacked; parent closed dropped
    pin="$(git rev-parse main)"
    pinned "$pin"
    handoff --arg h "$pin" '. + {ok:true,parent:"parent",cut:$h}'
    restack`);
  const prove = (tip: string) => land("proof", repo, "bercail-c1", "main", tip);
  const refused = prove(sh("git rev-parse main"));
  expect(refused.status, refused.stdout).toBe(1);
  expect(refused.stderr).toContain("is stacked on bercail-p1");
  expect(prove(cut()).stdout.trim()).toMatch(/^[0-9a-f]{64}$/);
  // Without that creation entry, the old retry looks like an ordinary cut at the pin.
  sh("git reflog expire --expire=all refs/heads/feature");
  expect(prove(sh("git rev-parse main")).stderr).toContain("is stacked on bercail-p1");
  sh('parent closed "Landed on main as $(git rev-parse main)"');
  expect(prove(sh("git rev-parse main")).stdout.trim()).toMatch(/^[0-9a-f]{64}$/);
});

posixOnly("the card's parent proof follows its exact base, not a newer tracking ref or a replacement commit", () => {
  sh("stacked; parent closed dropped; git update-ref refs/remotes/origin/main parent");
  const base = sh("git rev-parse main");
  const prove = (tip: string) => land("proof", repo, "bercail-c1", "main", tip);
  expect(prove(cut()).stdout.trim()).toMatch(/^[0-9a-f]{64}$/);
  sh("git replace parent main");
  expect(prove(base).stderr).toContain("is stacked on bercail-p1");
  sh(`parent closed "Landed on main as ${base}"`);
  const first = prove(base).stdout.trim();
  expect(first).toMatch(/^[0-9a-f]{64}$/);
  sh(`parent closed "Landed on main as $(git rev-parse main^)"`);
  const second = prove(base).stdout.trim();
  expect(second).toMatch(/^[0-9a-f]{64}$/);
  expect(second).not.toBe(first);
  sh(`handoff --arg c ${base} '. + {parent:"parent",cut:$c}'`);
  expect(prove(base).stderr).toContain("conflicts");
});

posixOnly(
  "where the policy integrates direct, a desk whose job bd cannot read is refused, with bd's error",
  () => {
    sh("stacked");
    writeFileSync(join(dir, "bd/bercail-c1.json"), "not json\n");
    const ran = land(repo);
    refusedWith(ran, head(), ran.stderr);
    expect(ran.stderr).toBe(
      `bd show bercail-c1 in ${repo} failed: bd answered with no JSON\nbercail land: refusing to commit: bd could not read bercail-c1 to check what it is stacked on (its error is above); rerun once bd answers; no commit was made\n`,
    );
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a desk handoff-spawn cut from another local branch, with no dispatch record of a stack, is refused until the cut it recorded is on the trunk",
  () => {
    sh("stacked");
    const CUT = cut();
    const plain = () =>
      writeFileSync(join(dir, "bd/bercail-c1.json"), '[{"id": "bercail-c1", "status": "in_progress"}]');
    // bd has bercail-c1 without dispatch's task record, then has no bercail-c1.
    plain();
    sh(`handoff --arg c ${CUT} '. + {cut: $c, parent: "parent"}'`);
    refusedStacked(`is stacked on parent, which cannot be shown landed: its head as cut, ${short(CUT)}`);
    rmSync(join(dir, "bd/bercail-c1.json"));
    refusedStacked("is stacked on parent");
    plain();
    // A line that names no local parent (a commit, tag or remote base) is no stack.
    green();
    for (const update of [
      "del(.parent)",
      '. + {base: "main", parent: "main"}',
      'del(.cut, .parent) | .base = "main"',
    ]) {
      sh(`handoff '${update}'`);
      expect(land(repo).status, update).toBe(0);
      sh(`git reset -q --soft HEAD^; handoff --arg c ${CUT} '. + {base: "parent", cut: $c, parent: "parent"}'`);
    }
    writeFileSync(
      join(dir, "bd/bercail-c1.json"),
      '[{"id": "bercail-c1", "status": "in_progress", "metadata": {"bercail_task": {"v": 2}}}]',
    );
    // A missing task pin cannot erase the actual cut. A Not stacked desk
    // whose branch missed the parent and started on trunk can still land.
    clearLog();
    refusedStacked("is stacked on parent");
    sh(`own_change; mv parent.txt "$TMPDIR/leftover"; handoff --arg c "$(git rev-parse main)" '.cut = $c'`);
    expect(land(repo).status, "Not stacked record").toBe(0);
    sh(`git reset -q --soft ${CUT}; git checkout HEAD -- parent.txt; retree; handoff --arg c ${CUT} '.cut = $c'`);
    plain();
    // The parent lands: the recorded cut is on the trunk.
    sh(`git branch -f main ${CUT}`);
    expect(land(repo).status, "after the parent landed").toBe(0);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a desk on a handoff line from before the cut was recorded is checked at its branch's creation entry from before that line, whatever its bare base names today",
  () => {
    sh("stacked");
    const CUT = cut();
    writeFileSync(join(dir, "bd/bercail-c1.json"), '[{"id": "bercail-c1", "status": "in_progress"}]');
    refusedStacked(
      `was cut from parent at ${short(CUT)}, which does not merge into main without changing it, and its handoff line is too old to say whether parent was a branch, so it is refused as a parent that cannot be shown landed: land parent first if it is a branch with work to land; if not, the change needs a desk on a branch cut from main; no commit was made`,
    );
    // The parent branch gone and a tag of its name on the trunk: still checked, by its cut.
    sh("git branch -qD parent && git tag parent main");
    refusedStacked(`was cut from parent at ${short(CUT)}`);
    sh(`handoff '.base = "refs/heads/parent"'`);
    refusedStacked(
      `was cut from parent at ${short(CUT)}, which does not merge into main without changing it (an old handoff line)`,
    );
    // A literal tag or remote ref, or a commit, is no parent.
    green();
    for (const base of ["refs/tags/parent", "refs/remotes/origin/parent", CUT]) {
      sh(`handoff --arg b ${base} '.base = $b'`);
      expect(land(repo).status, base).toBe(0);
      sh("git reset -q --soft HEAD^");
    }
    sh(`handoff '.base = "parent"'`);
    // The parent's work lands on the trunk: only the child's change is committed.
    sh(`git branch -f main ${CUT}`);
    expect(land(repo).status, "the cut on the trunk").toBe(0);
    expect(sh("git diff --name-only main HEAD")).toBe("file.txt");
    sh(`git reset -q --soft HEAD^; git branch -f main "$(git rev-parse ${CUT}^)"`);
    // Restacked early, then the branch made again on the trunk, the parent's work still staged, in the second of
    // its handoff line or later: its creation entry is not the cut. Nor is any, on a line with no time.
    sh(
      'git reset -q --soft main; git checkout -q --detach && git branch -qD feature && GIT_COMMITTER_DATE=2026-01-01T00:00:01Z git checkout -qb feature; "$ROOT/bin/bercail" describe stamp >/dev/null',
    );
    clearLog();
    for (const update of [".", '.at = "2000-01-01T00:00:00Z"', "del(.at)"]) {
      sh(`handoff '${update}'`);
      refusedStacked(
        "was cut from parent, as its handoff records, and neither a task record, the handoff line nor a creation entry of feature from before that line says at what commit, so parent cannot be shown landed; no commit was made",
      );
    }
    // Created long ago and restacked early: the creation entry expires, and the reset left is no cut.
    sh(`handoff '.at = "2026-01-01T00:00:01Z"'`);
    sh(
      `git checkout -q --detach && git branch -qD feature; GIT_COMMITTER_DATE="2000-01-01T00:00:00Z" git checkout -qb feature ${CUT}; git reset -q --soft main; git reflog expire --expire=2001-01-01 --expire-unreachable=2001-01-01 refs/heads/feature`,
    );
    expect(sh("git reflog show --format=%gs refs/heads/feature")).toBe("reset: moving to main");
    sh('"$ROOT/bin/bercail" describe stamp >/dev/null');
    clearLog();
    refusedStacked("was cut from parent, as its handoff records, and neither a task record");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a stacked desk lands, restacked, once its parent closed as landed on a commit the trunk has, changed after the cut",
  () => {
    sh("stacked");
    // The parent landed changed (a review fix), as a commit of its own.
    const landed = sh(
      `printf 'parent, reviewed\\n' >"$TMPDIR/blob"; git commit-tree -p main -m "parent: its own commit" "$(git ls-tree main | { cat; printf '100644 blob %s\\tparent.txt\\n' "$(git hash-object -w "$TMPDIR/blob")"; } | git mktree)"`,
    );
    sh(
      `git update-ref refs/heads/main ${landed}; parent closed "Landed on main as ${landed.slice(0, 7)} (Simon's LGTM)"; git reset -q --soft main; git reset -q -- parent.txt; retree`,
    );
    green();
    const ran = land(repo);
    expect(ran.status, ran.stderr).toBe(0);
    expect(sh("git rev-parse HEAD^")).toBe(landed);
    expect(sh("git diff --name-only HEAD^ HEAD")).toBe("file.txt");
    const again = land(repo);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/^HEAD is already the described tree; no new commit\n/);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a parent whose work the trunk does not hold exactly is not shown landed: a near patch, or a merge with its own resolution",
  () => {
    sh("stacked");
    const base = sh("git rev-parse main");
    // Patch ids ignore whitespace, even in a string.
    sh(
      `pinned "$(git commit-tree -p ${base} -m parent "$(git ls-tree ${base} | { cat; printf '100644 blob %s\\tp.py\\n' "$(printf 'print("hello world")\\n' | git hash-object -w --stdin)"; } | git mktree)")"`,
    );
    sh(`on_trunk p.py 'print("helloworld")\n'; own_change`);
    refusedStacked("is stacked on bercail-p1");
    // The trunk merged both sides of the parent's merge, not its resolution.
    sh(`git update-ref refs/heads/main ${base}`);
    const a = sh(`on_trunk a.txt 'a\n' ${base}; git rev-parse main`);
    const b = sh(`on_trunk b.txt 'b\n' ${base}; git rev-parse main`);
    sh(
      `git update-ref refs/heads/main "$(git commit-tree -p ${a} -p ${b} -m merge "$(git ls-tree ${a} | { cat; git ls-tree ${b} | grep '	b.txt$'; } | git mktree)")"`,
    );
    sh(
      `pinned "$(git commit-tree -p ${a} -p ${b} -m "parent: resolved" "$(git ls-tree main | { cat; printf '100644 blob %s\\tresolution.txt\\n' "$(printf 'r\\n' | git hash-object -w --stdin)"; } | git mktree)")"; own_change`,
    );
    refusedStacked("is stacked on bercail-p1");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a stacked desk lands once its parent's work merges into a moved trunk without changing it, as a cherry-pick puts it there",
  () => {
    sh("stacked");
    sh(String.raw`printf '1\n2\n3\n4\n5\n6\n' >lines.txt && git add lines.txt
base="$(git rev-parse main)"
git update-ref refs/heads/main "$(git commit-tree -p "$base" -m lines "$(git ls-tree "$base" | { cat; printf '100644 blob %s\tlines.txt\n' "$(git hash-object -w lines.txt)"; } | git mktree)")"
printf '1\n2\n3\n4\n5\nsix\n' >lines.txt && git add lines.txt
pinned "$(git commit-tree -p main -m "parent: line 6" "$(git ls-tree main | grep -v '	lines.txt$' | { cat; printf '100644 blob %s\tlines.txt\n' "$(git hash-object -w lines.txt)"; } | git mktree)")"
on_trunk lines.txt "$(printf '1\n2\n3\nfour\n5\n6\n')"$'\n'
on_trunk lines.txt "$(printf '1\n2\n3\nfour\n5\nsix\n')"$'\n'
git reset -q --soft main
git checkout -q main -- lines.txt
retree`);
    green();
    const ran = land(repo);
    expect(ran.status, ran.stderr).toBe(0);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a stacked desk lands while its parent's issue is open once the parent's head as cut is on the trunk, as it is or as the same patch",
  () => {
    sh("stacked");
    const CUT = cut();
    green();
    const base = sh("git rev-parse main");
    sh(`git branch -f main ${CUT}`);
    expect(land(repo).status, "land on the parent's head").toBe(0);
    expect(sh("git rev-parse HEAD^")).toBe(CUT);
    // The same patch in another commit, and the desk restacked on it.
    sh(
      `git reset -q --soft ${CUT}; git update-ref refs/heads/main "$(git commit-tree -p ${base} -m "parent: its own commit" "$(git rev-parse "${CUT}^{tree}")")"; restack`,
    );
    expect(land(repo).status, "land on the parent's patch").toBe(0);
    expect(sh("git rev-parse HEAD^")).toBe(sh("git rev-parse main"));
    expect(sh("git diff --name-only HEAD^ HEAD")).toBe("file.txt");
  },
  SLOW,
);

posixOnly(
  "a PR branch whose trunk moved is committed with a warning and waited on: the PR's merge checks it",
  () => {
    const base = head();
    // No policy (the default), then integrate = "pr".
    for (const policy of ["", 'integrate = "pr"']) {
      sh(`mkdir -p .bercail; printf '%s\\n' '${policy}' >.bercail/policy.toml; described`);
      green();
      sh(`git update-ref refs/heads/main "$(git commit-tree -p ${base} -m later "$(git rev-parse '${base}^{tree}')")"`);
      const ran = land(repo);
      const sha = head();
      expect(ran, policy).toEqual({
        stdout: startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`),
        stderr: `warn: ${MOVED("main")}\n`,
        status: 0,
      });
      expect(sh("git rev-parse HEAD^")).toBe(base);
      expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature"));
      sh(`git reset -q --hard ${base}; git update-ref refs/heads/main ${base}`);
      clearLog();
      clearInbox();
    }
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a staged merge of the trunk's tip lands as one commit on that tip, with the merge's exact tree, and a rerun makes no second commit",
  () => {
    sh("direct; merged; described");
    const tree = sh("git write-tree");
    green();
    const ran = land(repo);
    const sha = head();
    expect(ran).toEqual({
      stdout: `the desk's merge of main lands as one commit on its tip, not a merge commit\n${startedText(sha, "file: add a line", `git -C ${repo} push origin '${sha}^{commit}:refs/heads/bercail-land/feature/${sha}', so its CI runs on that exact commit`)}`,
      stderr: "",
      status: 0,
    });
    expect(sh("git log -1 --format=%P")).toBe(sh("git rev-parse main"));
    expect(sh("git rev-parse 'HEAD^{tree}'")).toBe(tree);
    expect(sh("git rev-list --merges main..HEAD")).toBe("");
    expect(existsSync(join(repo, ".git/MERGE_HEAD")), "the merge is still under way").toBe(false);
    expect(logText().split("\n")[0]).toBe(
      hcLine(sha, "--branch", "feature", "--ci-branch", `bercail-land/feature/${sha}`),
    );
    clearInbox();
    const again = land(repo);
    expect(again.stdout).toBe(
      `HEAD is already the described tree; no new commit\n${startedText(sha, "file: add a line", `git -C ${repo} push origin '${sha}^{commit}:refs/heads/bercail-land/feature/${sha}', so its CI runs on that exact commit`)}`,
    );
    expect(head(), "the rerun made a commit").toBe(sha);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a merge of the trunk's tip that land committed before is flattened onto that tip on a rerun",
  () => {
    sh("direct; merged; described");
    const tree = sh("git write-tree");
    sh("git commit -q -F - <<<'file: add a line'");
    expect(sh("git rev-list --merges main..HEAD")).not.toBe("");
    green();
    const ran = land(repo);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toMatch(
      /^the desk's merge of main lands as one commit on its tip, not a merge commit\ncommitted /,
    );
    expect(sh("git log -1 --format=%P")).toBe(sh("git rev-parse main"));
    expect(sh("git rev-parse 'HEAD^{tree}'")).toBe(tree);
    expect(event().land.head, "the wait is not on the flat commit").toBe(head());
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a committed merge with more staged on top and described from that merge is refused: the flat commit would carry what was not described",
  () => {
    sh("direct; merged; described; git commit -q -F - <<<'file: add a line'");
    const before = head();
    sh('described "file: one more line"');
    expect(sh("sed -n 's/^base: //p' .bercail/description.md")).toBe(before);
    const tip = sh("git rev-parse main");
    refusedWith(
      land(repo),
      before,
      `bercail land: the description in ${repo} was measured from ${short(before)}, not main's tip (${short(tip)}), where its merge lands as one commit: the desk puts its change on main's tip as one staged change (git reset --soft ${short(tip)}) and runs /validate again; nothing was committed\n`,
    );
    expect(sh("git diff --cached --name-only")).toBe("file.txt");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a committed merge of another branch is refused before any commit, never flattened",
  () => {
    sh(
      "direct; git branch -f main HEAD; git checkout -qb side; printf 'side\\n' >side.txt && git add side.txt && git commit -qm side; git checkout -q feature; git merge -q --no-ff -m 'merge side' side; described",
    );
    refusedWith(
      land(repo),
      head(),
      `bercail land: ${repo}'s branch holds a merge commit other than HEAD's merge of main's tip (${short(sh("git rev-parse main"))}), and main takes no merge commit: the desk brings its change onto main's tip as one staged change and runs /validate again; nothing was committed\n`,
    );
    expect(sh("git diff --cached --name-only")).toBe("file.txt");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a commit a hook changed is undone, with or without a merge, and starts no wait",
  () => {
    sh("direct");
    // pre-commit: a formatter that rewrites the staged file.
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\nprintf formatted >file.txt && git add file.txt\n", {
      mode: 0o755,
    });
    let before = head();
    sh("described");
    const tree = sh("git write-tree");
    let ran = land(repo);
    expect(ran.stderr).toMatch(
      new RegExp(
        `^bercail land: the commit [0-9a-f]{12} was not the described tree ${short(tree)} on ${short(before)} \\(a hook changed it\\), so land undid it: what the hook made is staged in ${repo} for the desk to review, and it runs /validate again; no CI wait was started\\n$`,
      ),
    );
    refusedWith(ran, before, ran.stderr);
    expect(sh("git show :file.txt")).toBe("formatted");
    sh("git reset -q --hard; merged");
    before = head();
    sh("described");
    ran = land(repo);
    expect(ran.stderr).toMatch(/a hook changed it.*no CI wait was started\n$/s);
    refusedWith(ran, before, ran.stderr);
    expect(readFileSync(join(repo, ".git/MERGE_HEAD"), "utf8")).toBe(`${sh("git rev-parse main")}\n`);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a merge of anything but the trunk's tip is refused before any commit, and the merge is left as it was",
  () => {
    sh(
      "direct; git branch -f main HEAD; git checkout -qb side; printf 'side\\n' >side.txt && git add side.txt && git commit -qm side; git checkout -q feature",
    );
    const before = head();
    sh("git merge -q --no-commit --no-ff side; described");
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo} is merging something other than main's tip (${short(sh("git rev-parse main"))}), and main takes no merge commit: the desk merges only main's tip, or ends the merge, and runs /validate again; nothing was committed\n`,
    );
    expect(readFileSync(join(repo, ".git/MERGE_HEAD"), "utf8")).toBe(`${sh("git rev-parse side")}\n`);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a merge that holds an autostash is refused, and left as it was",
  () => {
    sh("direct; merged; described");
    const before = head();
    writeFileSync(join(repo, ".git/MERGE_AUTOSTASH"), `${before}\n`);
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo}'s merge holds an autostash, which ending the merge would move to the stash list: the desk commits or drops what it stashed, and runs /validate again; nothing was committed\n`,
    );
    expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(true);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a commit that fails after the flattening puts the desk's merge back as it was",
  () => {
    sh("direct; merged; described");
    const before = head();
    const tree = sh("git write-tree");
    const desc = readFileSync(join(repo, ".bercail/description.md"), "utf8");
    // As rerere leaves a resolved conflict; ending the merge removes it.
    writeFileSync(join(repo, ".git/MERGE_RR"), "rr\n");
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 });
    refusedWith(
      land(repo),
      before,
      `refused\nbercail land: git commit failed in ${repo}; its error is above, and nothing was committed\n`,
    );
    expect(readFileSync(join(repo, ".git/MERGE_HEAD"), "utf8")).toBe(`${sh("git rev-parse main")}\n`);
    expect(sh("git write-tree")).toBe(tree);
    expect(readFileSync(join(repo, ".bercail/description.md"), "utf8")).toBe(desc);
    expect(readFileSync(join(repo, ".git/MERGE_RR"), "utf8")).toBe("rr\n");
    expect(readdirSync(join(dir, "tmp")), "the kept merge state is removed").toEqual([]);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a merge that cannot be put back after a failed commit stops land there, its saved state kept and named",
  () => {
    sh("direct; merged; described");
    const before = head();
    // The hook fails the commit and leaves the description unwritable, so it cannot be put back.
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\nchmod 444 .bercail/description.md\nexit 1\n", {
      mode: 0o755,
    });
    const ran = land(repo);
    expect(ran.stdout).toBe("");
    expect(ran.status).toBe(1);
    const kept = new RegExp(
      String.raw`^bercail land: could not put all of ${repo}'s merge back; its saved state is in (${join(dir, "tmp")}/\S+)\n$`,
    ).exec(ran.stderr.replace(/^cp: .*\n/m, ""));
    expect(kept, ran.stderr).not.toBeNull();
    expect(readFileSync(join(kept?.[1] ?? "", "HEAD"), "utf8"), "the saved state").toBe(`${before}\n`);
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a staged merge whose tree is the trunk's own tip is refused: nothing to land",
  () => {
    sh(String.raw`direct; git branch -f main HEAD
printf 'same\n' >>file.txt && git commit -qam same
git checkout -q main
printf 'same\n' >>file.txt && git commit -qam 'same on the trunk'
git checkout -q feature
git merge -q --no-commit --no-ff main
jq -n --arg t "$(git write-tree)" '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
printf -- '---\ntitle: merge the trunk\n---\nBrings the branch onto the trunk.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
"$ROOT/bin/bercail" describe stamp >/dev/null`);
    refusedWith(
      land(repo),
      head(),
      `bercail land: the merged tree in ${repo} is main's own tip: main already has this change, so there is nothing to land; nothing was committed\n`,
    );
    expect(existsSync(join(repo, ".git/MERGE_HEAD")), "the merge is gone").toBe(true);
  },
  SLOW,
);

posixOnly(
  "on a PR branch, a staged merge of the trunk whose tree is HEAD's is still committed as the merge, never taken as already landed",
  () => {
    sh(String.raw`git branch -f main HEAD
printf 'same\n' >>file.txt && git commit -qam same
git checkout -q main
printf 'same\n' >>file.txt && git commit -qam 'same on the trunk'
git checkout -q feature
git merge -q --no-commit --no-ff main
mkdir -p .bercail
jq -n --arg t "$(git write-tree)" '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
printf -- '---\ntitle: merge the trunk\n---\nBrings the branch onto the trunk.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
"$ROOT/bin/bercail" describe stamp >/dev/null`);
    const base = head();
    green();
    const ran = land(repo);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toMatch(/^committed /);
    expect(sh("git rev-parse HEAD^1 HEAD^2")).toBe(`${base}\n${sh("git rev-parse main")}`);
  },
  SLOW,
);

posixOnly(
  "a rerun after the commit waits on HEAD without a second commit",
  () => {
    sh("described");
    green();
    expect(land(repo).status, "first land").toBe(0);
    const sha = head();
    clearInbox();
    clearLog();
    const ran = land(repo);
    expect(ran).toEqual({
      stdout: `HEAD is already the described tree; no new commit\n${startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`)}`,
      stderr: "",
      status: 0,
    });
    expect(head()).toBe(sha);
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature"));
    expect(event().land.status).toBe("ready");
  },
  SLOW,
);

posixOnly(
  "nothing staged and HEAD not the described tree is refused, and starts no wait",
  () => {
    sh("described; git commit -qm 'by hand'; printf 'more\\n' >>file.txt; git commit -qam more");
    // The check fails first: the description's tree is not what is staged.
    const ran = land(repo);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("bercail describe: not printing a description that fails the check");
    expect(logText()).toBe("");
  },
  SLOW,
);
