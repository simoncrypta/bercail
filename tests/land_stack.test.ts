// land --wait --stack TOP: the wait on the bottom or top commit of several desks' changes
// copied into one chain. Its event lists the jobs that commit would land, from the stack's
// record, so that Shep closes each job with the commit that really landed it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@effect/vitest";
import { eventLine } from "../shep/pi/inbox.ts";
import {
  clearInbox,
  dir,
  event,
  head,
  inbox,
  posixOnly,
  said,
  sh,
  short,
  SLOW,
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
