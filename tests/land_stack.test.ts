// land --wait --stack TOP: the wait on the bottom or top commit of several desks' changes
// copied into one chain. Its event lists the jobs that commit would land, from the stack's
// record, so that Shep closes each job with the commit that really landed it.
// land stack DESK...: the command that builds that chain on the trunk's tip.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import { eventLine } from "../shep/pi/inbox.ts";
import {
  clearInbox,
  dir,
  event,
  head,
  hcLine,
  inbox,
  land,
  posixOnly,
  repo,
  said,
  sh,
  short,
  SLOW,
  started,
  waitOn,
  waitRefused,
} from "./land_fixture.ts";

const jobOf = (commit: string, i: number) => ({
  issue: `app-${i + 1}`,
  worktree: `/w/${i + 1}`,
  branch: `d${i + 1}`,
  commit,
});
// Three changes in a chain on origin's main, and the record of them; green CI.
const stacked = () => {
  const chain = sh(`direct; git branch -f main HEAD
git init -q --bare ../origin.git; git remote add origin ../origin.git
git push -q origin main; git remote set-head origin main
for n in 1 2 3; do git commit -q --allow-empty -m "change $n"; git rev-parse HEAD; done
runs CI:completed:success`).split("\n");
  const jobs = chain.map(jobOf);
  const records = join(inbox, "../land-stacks");
  mkdirSync(records);
  writeFileSync(join(records, `${head()}.json`), JSON.stringify({ jobs }));
  return { chain, jobs };
};
// The event of the wait on SHA, a commit of the stack TOP, with the STATUS it must end in.
const waited = (sha: string, top: string, status = "ready") => {
  clearInbox();
  expect(waitOn(sha, "--branch", "stack", "--ci-branch", `bercail-land/stack/${sha}`, "--stack", top)).toEqual(
    said(sha, status),
  );
  return event();
};
const listed = (jobs: ReadonlyArray<ReturnType<typeof jobOf>>) =>
  ` Its jobs not on the trunk yet, bottom first, each closed with its own commit once that is there: ${jobs
    .map((job) => `${job.issue} as ${job.commit} (${job.worktree})`)
    .join("; ")}. [event `;

posixOnly(
  "a stack's ready event lists the jobs at or under its commit, less those that landed since",
  () => {
    const { chain, jobs } = stacked();
    const [bottom = "", , top = ""] = chain;
    const low = waited(bottom, top);
    expect(low.land.jobs).toEqual(jobs.slice(0, 1));
    expect(low.desk, "no one desk's job").toEqual({ issue: null, issue_title: null });
    expect(low.text).toContain(`git push origin ${bottom}:main), then delete its CI ref.`);
    expect(waited(top, top).land.jobs).toEqual(jobs);

    // Another checkout pushes the bottom: this one has not fetched it.
    sh(`git push -q ../origin.git ${bottom}:main`);
    const high = waited(top, top);
    expect(high.land.jobs).toEqual(jobs.slice(1));
    expect(eventLine(high)).toContain(listed(jobs.slice(1)));
    const landed = waited(bottom, top);
    expect(landed.land.jobs).toEqual([]);
    expect(landed.text).toBe(`stack at ${short(bottom)} in repo is already on main: only delete its CI ref.`);
    expect(eventLine(landed)).not.toContain("Its jobs");

    // With no answer from origin, the trunk as last fetched decides.
    sh("git fetch -q; mv ../origin.git ../gone.git");
    clearInbox();
    waitOn(top, "--branch", "stack", "--ci-branch", `bercail-land/stack/${top}`, "--stack", top);
    expect(event().land).toMatchObject({ status: "ready", jobs: jobs.slice(1) });
  },
  SLOW,
);

posixOnly(
  "a stack that cannot land as built names its jobs left, and no commit to close them with",
  () => {
    const { chain, jobs } = stacked();
    const [bottom = "", , top = ""] = chain;
    // The bottom lands, then a commit from elsewhere that this checkout does not have.
    sh(`git push -q ../origin.git ${bottom}:main; git clone -q ../origin.git ../other
      git -C ../other commit -q --allow-empty -m elsewhere; git -C ../other push -q origin main`);
    const tip = sh("git -C ../other rev-parse HEAD");
    const left = " Its jobs not on the trunk yet, bottom first: app-2 (/w/2); app-3 (/w/3). [event ";
    const moved = waited(top, top, "moved");
    expect(moved.land.jobs).toEqual(jobs.slice(1));
    expect(moved.text).toBe(
      `CI passed on stack at ${short(top)} in repo, but main has moved on to ${short(tip)}. Do not land it: the jobs left go into a new stack on that, with new commits.`,
    );
    expect(moved.land.delete, "nothing landed, so no delete").toBeUndefined();
    expect(eventLine(moved)).toContain(left);
    sh("runs CI:completed:failure");
    const red = waited(top, top, "failed");
    expect(red.text).toMatch(/Do not land it: the change that broke it goes back to its desk\.$/);
    expect(eventLine(red)).toContain(left);

    // With no answer from origin, the trunk as last fetched has moved too.
    sh("runs CI:completed:success; git fetch -q; mv ../origin.git ../gone.git");
    clearInbox();
    waitOn(top, "--branch", "stack", "--ci-branch", `bercail-land/stack/${top}`, "--stack", top);
    expect(event().land).toMatchObject({ status: "moved", jobs: jobs.slice(1) });
  },
  SLOW,
);

posixOnly(
  "a wait on a commit its stack's record does not hold is refused, with no event",
  () => {
    const { chain } = stacked();
    const top = chain[2] ?? "";
    const base = sh("git rev-parse main");
    waitRefused(
      waitOn(base, "--branch", "stack", "--ci-branch", "bercail-land/stack/x", "--stack", top),
      `bercail land: ${join(dir, "home/.local/state/bercail/shep/land-stacks", `${top}.json`)} does not record ${base}; no wait started\n`,
    );
  },
  SLOW,
);

// A commit from elsewhere on origin's main, fetched.
const moveTrunk = (file: string) =>
  sh(`printf 'on\\n' >${file}; git add ${file}; git commit -qm "trunk moves"; git push -q ../origin.git main
git fetch -q origin; git remote set-head origin main`);
// Desks d1, d2, ... cut from main, each with the job app-N and a described change to its file
// in FILES, behind a trunk that has moved since; green CI. PUSH is origin's push URL.
const desks = (files: ReadonlyArray<string>, push = "../origin.git") => {
  sh(`direct; git checkout -qB main; mkdir -p .github/workflows
printf 'on: push\\n' >.github/workflows/ci.yml; git add -A; git commit -qm ci; runs CI:completed:success:ci.yml
git init -q --bare ../origin.git; git remote add origin ../origin.git; git remote set-url --push origin ${push}
n=0; for file in ${files.join(" ")}; do
  n=$((n + 1)); git worktree add -q -b "d$n" "../d$n" main; cd "../d$n"
  jq -nc --arg n "$n" --arg p "$PWD" '{path: $p, issue: "app-\\($n)"}' >>"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  printf '[{"id":"app-%s"}]' "$n" >"$BD/app-$n.json"
  printf '%s\\n' "$n" >>"$file"; described "d$n: add it" "$file"; cd ../repo
done
printf 'high_stakes = "high.txt"\\n' >>.bercail/policy.toml; git add -u`);
  moveTrunk("trunk.txt");
  return files.map((_, i) => join(dir, `d${i + 1}`));
};
// The stack in what land printed: the commits above the trunk, bottom first.
const built = (all: string[]) => {
  const ran = land("stack", ...all);
  expect(ran.status, ran.stderr).toBe(0);
  const top = /stack\/([0-9a-f]{40})'\n$/.exec(ran.stdout)?.[1];
  const chain = sh(`git rev-list --reverse origin/main..${top}`).split("\n");
  expect(chain).toHaveLength(all.length);
  const ends = new Set([chain[0], chain.at(-1)]);
  const refs = [...ends].map((sha) => `'${sha}^{commit}:refs/heads/bercail-land/stack/${sha}'`);
  expect(ran.stdout.split("\n").at(-2)).toBe(`next: git -C ${repo} push origin ${refs.join(" ")}`);
  return chain;
};
const ended = (...shas: ReadonlyArray<string>) => shas.map((sha) => `hc kill land-${short(sha)}`);
const hcCalls = () => started().filter((line) => line.startsWith("hc "));

posixOnly("land stack copies each patch and replaces outstanding waits on a rebuild", () => {
  const all = desks(["a.txt", "b.txt", "c.txt"]);
  const cut = sh("git rev-parse main~1");
  const chain = built(all);
  const [bottom = "", , top = ""] = chain;
  const told = "git log --no-walk=unsorted -p --format='%an %ad %cd %B'";
  expect(sh(`${told} ${chain.join(" ")}`), "the desks' own changes and words").toBe(sh(`${told} d1 d2 d3`));
  expect(sh("git rev-parse d1^ d2^ d3^"), "the desks stay on their base").toBe(`${cut}\n${cut}\n${cut}`);
  const waits = [bottom, top].map((sha) =>
    hcLine(sha, "--branch", "stack", "--ci-branch", `bercail-land/stack/${sha}`, "--stack", top),
  );
  expect(hcCalls()).toEqual(waits);
  const own = sh("git rev-parse d1 d2 d3").split("\n");
  const jobs = chain.map((sha, i) => ({ ...jobOf(sha, i), worktree: all[i], own: own[i] }));
  expect(waited(bottom, top).land.jobs).toEqual(jobs.slice(0, 1));
  expect(waited(top, top).land.jobs).toEqual(jobs);

  expect(built(all), "a rerun").toEqual(chain);
  expect(hcCalls().slice(-4), "its old waits make way").toEqual([...ended(top, bottom), ...waits]);

  sh(`git merge -q --ff-only ${bottom}`);
  moveTrunk("later.txt");
  const before = hcCalls().length;
  built(all.slice(1));
  expect(hcCalls().slice(before, -2), "not the landed bottom's").toEqual(ended(top));
});

posixOnly("a conflict, changed patch, high stakes or unlanded parent stops the stack before any commit", () => {
  const [one = "", two = "", high = ""] = desks(["a.txt", "a.txt", "high.txt"]);
  const heads = "git rev-parse d1 d2 d3; git -C ../d1 write-tree";
  const before = sh(heads);
  const refused = (why: string, ...words: ReadonlyArray<string>) => {
    const ran = land("stack", ...words);
    expect([ran.status, ran.stdout, ran.stderr.split("\n").at(-2)]).toEqual([1, "", expect.stringContaining(why)]);
  };
  refused(`${two} does not go onto the changes below it: it conflicts in a.txt. Leave it out`, one, two);
  refused(`${high} needs the person's review (high.txt): no answered review`, one, high);
  sh("cp ../d1/a.txt .; git add a.txt");
  moveTrunk("same.txt");
  refused("its patch would change", one);
  sh('mv "$BD/app-1.json" "$BD/saved"');
  refused(`${one} cannot join: cannot verify app-1`, one);
  // app-1 was cut from app-0's branch, which the trunk does not have.
  sh(`jq -n --arg h "$(git commit-tree -p main -m parent "$(git -C ../d1 write-tree)")" \
      '[{id: "app-1", metadata: {bercail_task: {stack: {parents: [{task: "task:app-0", head: $h}]}}}}]' >"$BD/app-1.json"`);
  refused(`${one} cannot join: app-1 is stacked on app-0, which cannot be shown landed`, one);
  expect(sh(heads)).toBe(before);
  expect(hcCalls()).toEqual([]);
});

posixOnly("land stack lists every refusal and only the files whose patch changed on a clean merge", () => {
  sh(`printf 'middle\\nend\\n' >>file.txt; git commit -qam context`);
  const all = desks(["bad.txt", "file.txt", "file.txt", "other.txt", "other.txt", "high.txt"]);
  sh(`mv ../d1/.bercail/description.md ../d1/unstamped
    (cd ../d2; echo extra >other.txt; git add other.txt; retree)
    printf 'BASE\\nmiddle\\nend\\n' >file.txt; git add file.txt`);
  moveTrunk("later.txt");
  const heads = "git rev-parse d1 d2 d3 d4 d5 d6";
  const before = sh(heads);
  const ran = land("stack", ...all);
  expect([ran.status, ran.stdout]).toEqual([1, ""]);
  expect(ran.stderr).toContain(`${all[0]} cannot join: not printing a description`);
  for (const desk of all.slice(1, 3)) {
    expect(ran.stderr).toContain(`${desk} does not go onto the changes below it: its patch would change in file.txt.`);
  }
  expect(ran.stderr, "the rejected second desk did not add other.txt").not.toContain(all[3]);
  expect(ran.stderr).toContain(`${all[4]} does not go onto the changes below it: it conflicts in other.txt.`);
  expect(ran.stderr).toContain(`${all[5]} needs the person's review (high.txt)`);
  expect(sh(heads)).toBe(before);
  expect(hcCalls()).toEqual([]);
});

const weights = "tests/weights.tsv";
const table = (...rows: string[]) => ["# Seconds per file", ...rows, ""].join("\n");
const a = "tests/a.bats\t0";
const c = "tests/c.bats\t1";
const d = "tests/d.test.ts\t2";
const e = "tests/e.bats\t3";
const f = "tests/f.bats\t4";
const original = table(a, c, d, e, f);
const weightedDesks = (base: string, ...tables: string[]) => {
  mkdirSync(join(repo, "tests"));
  writeFileSync(join(repo, weights), base);
  const all = desks(tables.map(() => weights));
  all.forEach((desk, i) => {
    writeFileSync(join(desk, weights), tables[i] ?? "");
    sh(`git add ${weights}; retree`, desk);
  });
  return all;
};

posixOnly("land stack keeps neighbouring weights rows through a conflict and a clean merge with new context", () => {
  const b = "tests/b+case.bats\t0.420";
  const changedC = "tests/c.bats\t1.230";
  const changedD = "tests/d.test.ts\t2.001";
  const changedF = "tests/f.bats\t5";
  const first = table(a, b, changedC, d, e, f);
  // d touches c's hunk. Git merges f cleanly but its patch includes c and d as context.
  const all = weightedDesks(original, first, table(c, changedD, e, f), table(a, c, d, e, changedF));
  const chain = built(all);
  expect(chain.map((sha) => sh(`git show ${sha}:${weights}; echo`))).toEqual([
    first,
    table(b, changedC, changedD, e, f),
    table(b, changedC, changedD, e, changedF),
  ]);
});

posixOnly("land stack keeps a new weight after another desk removes the last row", () => {
  const chain = built(weightedDesks(`${a}\n`, "", `${a}\n${c}\n`));
  expect(chain.map((sha) => sh(`git show ${sha}:${weights}; echo`))).toEqual(["", `${c}\n`]);
});

posixOnly("land stack refuses a second edit when the first restores an older desk's base weight", () => {
  const all = weightedDesks(original, original, table(a, "tests/c.bats\t7", d, e, f));
  writeFileSync(join(repo, weights), table(a, "tests/c.bats\t5", d, e, f));
  sh(`git add ${weights}`);
  moveTrunk("later.txt");
  sh(`cd ../d1; git merge -q --ff-only main; git checkout main~2 -- ${weights}; retree`);
  const ran = land("stack", ...all);
  expect(ran.status, ran.stderr).toBe(1);
  expect(ran.stderr).toContain(`${all[1]} does not go onto the changes below it: it conflicts in ${weights}.`);
  expect(hcCalls()).toEqual([]);
});

posixOnly("land stack uses the exact patch for weights with duplicate names", () => {
  const first = "tests/a.bats\t1";
  const last = "tests/a.bats\t2";
  const all = weightedDesks(table(a, c, d, e, f, a), table(first, c, d, e, f, a), table(a, c, d, e, f, last));
  const [, top] = built(all);
  expect(sh(`git show ${top}:${weights}; echo`)).toBe(table(first, c, d, e, f, last));
});

posixOnly("land stack checks current review globs before merging weights even with literal Git pathspecs", () => {
  const all = weightedDesks(original, table(a, "tests/b.bats\t1", c, d, e, f), table(a, "tests/c.bats\t2", d, e, f));
  sh("cd ../d2; echo risky >high.txt; git add high.txt; retree");
  vi.stubEnv("GIT_LITERAL_PATHSPECS", "1");
  const ran = land("stack", ...all);
  expect(ran.status, ran.stderr).toBe(1);
  expect(ran.stderr).toContain("needs the person's review (high.txt): no answered review");
  expect(hcCalls()).toEqual([]);
});

posixOnly("land stack checks non-weight context even with literal Git pathspecs", () => {
  sh(`printf 'middle\\nend\\n' >>file.txt; git commit -qam context`);
  const all = weightedDesks(original, table(a, "tests/c.bats\t2", d, e, f), table(a, c, d, e, "tests/f.bats\t6"));
  sh(`(cd ../d1; printf 'BASE\\nmiddle\\nend\\n' >file.txt; git add file.txt; retree)
    (cd ../d2; echo more >>file.txt; git add file.txt; retree)`);
  vi.stubEnv("GIT_LITERAL_PATHSPECS", "1");
  const ran = land("stack", ...all);
  expect(ran.status, ran.stderr).toBe(1);
  expect(ran.stderr).toContain("its patch would change in file.txt.");
});

posixOnly("land stack refuses overlapping or invalid weights and still checks other files before committing", () => {
  sh(`printf 'middle\\nend\\n' >>file.txt; git commit -qam context`);
  const first = table(a, "tests/c.bats\t5", d, e, f);
  const nearby = table(a, c, d, e, "tests/f.bats\t6");
  const all = weightedDesks(
    original,
    first,
    table(a, "tests/c.bats\t7", d, e, f),
    first,
    nearby.replace("Seconds", "Times"),
    nearby + "tests/f.bats\t7\n",
    nearby + "tests/g.bats\tbad\n",
    nearby,
    nearby,
  );
  sh(`(cd ../d1; printf 'BASE\\nmiddle\\nend\\n' >file.txt; git add file.txt; retree)
    (cd ../d7; chmod +x ${weights}; git add ${weights}; retree)
    (cd ../d8; echo more >>file.txt; git add file.txt; retree)`);
  const heads = "git show-ref --heads";
  const before = sh(heads);
  const ran = land("stack", ...all);
  expect([ran.status, ran.stdout]).toEqual([1, ""]);
  const reasons = ran.stderr.split("\n");
  for (const desk of all.slice(1, -1)) {
    expect(reasons.find((line) => line.includes(desk))).toContain(` in ${weights}.`);
  }
  expect(ran.stderr).toContain(
    `${all.at(-1)} does not go onto the changes below it: its patch would change in file.txt.`,
  );
  expect(sh(heads)).toBe(before);
  expect(hcCalls()).toEqual([]);
});

posixOnly("a branch switch during the first commit leaves the second desk untouched", () => {
  const all = desks(["a.txt", "b.txt"]);
  sh(`printf '#!/bin/sh\\nunset GIT_INDEX_FILE GIT_DIR GIT_WORK_TREE; git -C ../d2 checkout -qb other\\n' >.git/hooks/post-commit
chmod +x .git/hooks/post-commit`);
  expect(land("stack", ...all).status).toBe(1);
  expect(sh("git rev-parse other d2")).toBe(sh("git rev-parse d1^ d1^"));
  sh("chmod -x .git/hooks/post-commit; git -C ../d2 checkout -q d2");
  built(all);
});

posixOnly("a bottom without push CI cannot join even if the top restores it", () => {
  const all = desks(["a.txt", "b.txt"]);
  sh(`cd ../d1; f=.github/workflows/ci.yml; git rm -q "$f"; mkdir -p "$f"; touch "$f/README"; git add "$f"; retree
cd ../d2; printf 'on: push\\n' >.github/workflows/test.yml; described enable .github/workflows/test.yml`);
  expect(land("stack", ...all).stderr).toContain("no workflow");
  expect(hcCalls()).toEqual([]);
  expect(sh("git rev-parse d1 d2")).toBe(sh("git rev-parse main^ main^"));
});

posixOnly("in bercail's own direct repo, land stack waits for ci.yml on the stack's land refs", () => {
  const all = desks(["a.txt", "b.txt"], "https://github.com/simoncrypta/bercail.git");
  const chain = built(all);
  const top = chain[1] ?? "";
  expect(hcCalls().slice(-2)).toEqual(chain.map((sha) => hcLine(sha, "--full", "stack", "--stack", top)));
  clearInbox();
  waitOn(top, "--full", "stack", "--stack", top);
  expect(event().land).toMatchObject({ status: "ready", jobs: [{ issue: "app-1" }, { issue: "app-2" }] });
  expect(started().at(-1)).toContain(`ci.yml --commit ${top} --branch bercail-land/stack/${top} --event push`);
});

// A decision in this test's ledger, on the change in dN.
const pick = (n: number, choice = "LGTM, ship it", action = "land") =>
  sh(`cd ../d${n}; q() { "$ROOT/bin/bercail" shep question "$@"; }
printf '[{"id":"app-${n}"}]' >"$BD/app-${n}.json"
token=$(jq -nc --arg dir "$PWD" '{requestId: "ask-${n}-${choice}", kind: "review", prompt: "Land it?",
  options: ["LGTM, ship it", "LGTM, commit it", "LGTM, merge to main", "LGTM, merge to master", "Not yet"],
  origin: {event:"chat", session:"s", entry:null},
  repo:$dir, issue:"app-${n}", topic:"d${n}-${choice}", desk:null, base:"origin/main", action:"${action}"}' |
  q create | jq -er '"\\(.id)@\\(.revision)"')
jq -nc --arg t "$token" '{requestId:("pick-"+$t),token:$t,choice:"${choice}",source:"panel picker"}' |
  q answer | jq -e .accepted >/dev/null`);

posixOnly("stack review names the reviewer on both low and high stakes, including on a retry", () => {
  const all = desks(["a.txt", "high.txt"]);
  sh("cd ../d2; git merge -q --ff-only main; retree");
  pick(1);
  pick(2);
  const chain = built(all);
  for (const ref of ["d1", "d2", ...chain]) {
    expect(sh(`git log -1 --format=%B ${ref}`)).toContain("; reviewed by test");
  }
  expect(built(all)).toEqual(chain);
});

posixOnly("stack review uses the primary checkout's trunk when the desk defaults to another branch", () => {
  const all = desks(["high.txt"]);
  sh(`git remote set-head origin -d
    git branch master
    git config extensions.worktreeConfig true
    git config --worktree init.defaultBranch main
    git -C ../d1 config --worktree init.defaultBranch master`);
  pick(1, "LGTM, merge to main", "merge");
  const [top] = built(all);
  expect(sh(`git log -1 --format=%B ${top}`)).toContain("; reviewed by test");
});

posixOnly("stack review refuses a merge to master when only a tag mimics refs/heads/master", () => {
  const all = desks(["high.txt"]);
  sh(`git remote set-head origin -d
    git config init.defaultBranch master
    git tag refs/heads/master`);
  pick(1, "LGTM, merge to master", "merge");
  const before = sh("git rev-parse d1");
  const ran = land("stack", ...all);
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(
    'is "LGTM, merge to master", not one of "LGTM", "LGTM, commit it", "LGTM, merge to main", "LGTM, ship it"',
  );
  expect(sh("git rev-parse d1")).toBe(before);
  expect(hcCalls()).toEqual([]);
});

posixOnly("stack review credits a low-stakes LGTM that came after the desk committed, keeping hook trailers", () => {
  const all = desks(["a.txt"]);
  sh(`cd ../d1; printf '\\nKeep this line.  \\nNext line.\\n' >>.bercail/description.md
    { "$ROOT/bin/bercail" describe commit; printf '\\nEntire-Checkpoint: abc\\n'; } | git commit -qF -`);
  pick(1);
  const [top] = built(all);
  const own = sh("git log -1 --format=%B d1");
  expect(own).toContain("Keep this line.\nNext line.");
  expect(own).toContain("; not yet reviewed\n\nEntire-Checkpoint: abc");
  expect(sh(`git log -1 --format=%B ${top}`)).toBe(own.replace("not yet reviewed", "reviewed by test"));
});

posixOnly("stack review carries the LGTM across a clean rebase with the same patch", () => {
  const all = desks(["high.txt"]);
  sh(`echo 'rebase_keeps_pick = true' >>.bercail/policy.toml; git add -u`);
  moveTrunk("policy.txt");
  sh(`"$ROOT/bin/bercail" policy trust .; cd ../d1; git merge -q --ff-only main; retree`);
  pick(1);
  moveTrunk("elsewhere.txt");
  sh("cd ../d1; git merge -q --ff-only main; retree");
  const [top] = built(all);
  expect(sh(`git log -1 --format=%B ${top}`)).toContain("; reviewed by test");
});

posixOnly("stack review refuses a missing LGTM, a local commit pick and a later Not yet", () => {
  const all = desks(["a.txt", "high.txt"]);
  const before = sh("git rev-parse d1 d2");
  expect(land("stack", ...all).stderr).toContain("no answered review");
  pick(2, "LGTM, commit it", "commit");
  expect(land("stack", ...all).stderr).toContain("does not ship");
  pick(2);
  pick(2, "Not yet");
  expect(land("stack", ...all).stderr).toContain('"Not yet"');
  expect(sh("git rev-parse d1 d2")).toBe(before);
  expect(hcCalls()).toEqual([]);
});

posixOnly("stack review refuses a stale LGTM even though the approved tree is still staged", () => {
  const all = desks(["high.txt"]);
  pick(1);
  moveTrunk("elsewhere.txt");
  const ran = land("stack", ...all);
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain("base changed");
  expect(hcCalls()).toEqual([]);
});

posixOnly("stack review still leaves out an approved policy edit and a clean merge with changed context", () => {
  sh(`printf 'middle\\nend\\n' >>file.txt; git commit -qam context`);
  const all = desks(["a.txt", "file.txt"]);
  sh(`(cd ../d1; echo 'review = "none"' >>.bercail/policy.toml; git add -u; retree)
    printf 'BASE\\nmiddle\\nend\\n' >file.txt; git add file.txt`);
  moveTrunk("later.txt");
  pick(1);
  pick(2);
  const ran = land("stack", ...all);
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain(`${all[0]} changes .bercail/policy.toml: land it alone`);
  expect(ran.stderr).toContain("its patch would change in file.txt");
  expect(hcCalls()).toEqual([]);
});

for (const n of [1, 2]) {
  posixOnly(`stack review stops if the hook on desk ${n} of two makes the second card stale`, () => {
    const all = desks(["a.txt", "high.txt"]);
    pick(2);
    sh(`printf '#!/bin/sh\\nif [ "$(git branch --show-current)" = d${n} ]; then git update-ref refs/remotes/origin/main HEAD; fi\\n' >.git/hooks/post-commit
      chmod +x .git/hooks/post-commit`);
    const before = sh("git rev-parse d2");
    const ran = land("stack", ...all);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("review changed");
    expect(ran.stdout).not.toContain("push origin");
    expect(sh("git rev-parse d2") === before).toBe(n === 1);
    expect(hcCalls()).toEqual([]);
  });
}

posixOnly("stack review refuses a default nobody confirmed", () => {
  const all = desks(["high.txt"]);
  pick(1);
  sh(`f="$XDG_STATE_HOME/bercail/shep/questions.json"
  jq '.questions[0] |= (.kind="action" | .reversible=true | .recommendation={choice:.answer.choice,why:"ready"} |
    .createdAt="2020-01-01T00:00:00Z" | .deadline="2020-01-01T00:30:00Z" | .answer.source="default after timeout")' \
    "$f" >"$f.new"; mv "$f.new" "$f"`);
  const ran = land("stack", ...all);
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain("defaulted after timeout");
  expect(hcCalls()).toEqual([]);
});
