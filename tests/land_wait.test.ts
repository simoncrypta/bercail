// land --wait, moved from tests/land.bats: the background wait for a landed
// commit's CI, whose result reaches Shep's inbox as one land event (bercail-auev).
// The wait's gh answers and a Ctrl-C in gh are in tests/land_wait_gh.test.ts.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import {
  ROOT,
  posixOnly,
  SLOW,
  dir,
  repo,
  inbox,
  sh,
  land,
  head,
  short,
  logText,
  events,
  clearInbox,
  event,
  waitOn,
  said,
  asked,
  waitRefused,
  AT,
  ghFrom,
  wrapGh,
} from "./land_fixture.ts";

// The repo's folder as pwd -P names it: the event's main checkout.
const physicalRepo = () => sh("pwd -P");

posixOnly(
  "on red CI no event says ready: skipped or neutral alone is not a pass",
  () => {
    const sha = head();
    for (const [spec, bad] of [
      ["Lint:completed:success CI:completed:failure", "CI failure"],
      ["Lint:completed:success CI:completed:cancelled", "CI cancelled"],
      ["CI:completed:skipped", "CI skipped"],
      ["CI:completed:neutral", "CI neutral"],
    ]) {
      clearInbox();
      sh(`runs ${spec}`);
      expect(waitOn(sha), spec).toEqual(said(sha, "failed"));
      const ev = event();
      expect(ev.land.status, spec).toBe("failed");
      expect(ev.text, spec).toBe(
        `CI did not pass on feature at ${short(sha)} in repo (${bad}). Do not land it: the desk fixes it.`,
      );
    }
  },
  SLOW,
);

const compare = (sha: string, mergeBase: string) =>
  wrapGh(`if [[ "$*" == "api --hostname github.com repos/acme/widgets/compare/${sha}...main"* ]]; then
  echo '{"merge_base_commit":{"sha":"${mergeBase}"}}'
  exit
fi
exec "$REAL" "$@"`);

posixOnly(
  "a push straight to trunk reports its commit's green or red CI once, never ready to land",
  () => {
    // A card's pinned push leaves origin/main here at the old tip.
    const old = head();
    sh(`git remote add origin git@github.com:acme/widgets.git
      git update-ref refs/remotes/origin/main HEAD
      git commit -q --allow-empty -m change`);
    const sha = head();
    compare(sha, sha);
    for (const [conclusion, status, verdict] of [
      ["success", "landed-green", "CI passed"],
      ["failure", "landed-red", "CI failed (CI failure)"],
    ] as const) {
      clearInbox();
      sh(
        `runs CI:completed:${conclusion}::main:main:${sha} CI:completed:failure::main:main:${old} PR:completed:failure::main:main:${sha}:pull_request`,
      );
      expect(waitOn(sha, "--branch", "feature")).toEqual(said(sha, status));
      const ev = event();
      expect(ev.land).toEqual({
        status,
        head: sha,
        branch: "feature",
        runs: [{ name: "CI", conclusion, url: "https://github.com/o/r/actions/runs/1" }],
      });
      expect(ev.text).toBe(`feature at ${short(sha)} in repo landed on main. ${verdict}.`);
    }
  },
  SLOW,
);

posixOnly(
  "only a trunk containing the commit supersedes desk CI, never an explicit CI branch",
  () => {
    const base = head();
    sh(`git remote add origin https://github.com/acme/widgets.git
      git commit -q --allow-empty -m change
      runs CI:completed:success::feature CI:completed:success::restacked CI:in_progress:::main`);
    const sha = head();
    compare(sha, base);
    expect(waitOn(sha, "--branch", "feature")).toEqual(said(sha, "ready"));
    clearInbox();
    compare(sha, sha);
    expect(waitOn(sha, "--branch", "feature", "--ci-branch", "restacked")).toEqual(said(sha, "ready"));
    clearInbox();
    expect(waitOn(sha, "--branch", "feature")).toEqual(said(sha, "landed-timeout"));
    expect(event().text).toBe(`feature at ${short(sha)} in repo landed on main. No CI result after 0 minutes.`);
    expect(logText()).toContain(
      `gh run list --repo github.com/acme/widgets --commit ${sha} --branch main --event push`,
    );
  },
  SLOW,
);

posixOnly(
  "a failed trunk lookup cannot let green desk CI hide red trunk CI",
  () => {
    sh("git remote add origin git@github.com:acme/widgets.git; git commit -q --allow-empty -m change");
    const sha = head();
    sh(`runs CI:completed:success::feature:feature:${sha} CI:completed:failure::main:main:${sha}`);
    vi.stubEnv("BERCAIL_LAND_TIMEOUT", "30");
    wrapGh(`if [[ "$*" == *"/compare/"* ]]; then
  if [[ ! -e "$TMPDIR/asked" ]]; then
    touch "$TMPDIR/asked"
    echo 'gh: HTTP 503' >&2
    exit 1
  fi
  echo '{"merge_base_commit":{"sha":"${sha}"}}'
  exit
fi
exec "$REAL" "$@"`);
    expect(waitOn(sha, "--branch", "feature")).toEqual(said(sha, "landed-red"));
    expect(event().land.status).toBe("landed-red");
  },
  SLOW,
);

posixOnly(
  "an Actions-only token uses Git to distinguish desk CI from CI on a trunk that advanced",
  () => {
    sh(`git remote add origin git@github.com:acme/widgets.git
      git commit -q --allow-empty -m change
      runs CI:completed:success::feature`);
    wrapGh(`if [[ "$*" == *"/compare/"* ]]; then echo 'gh: HTTP 403' >&2; exit 1; fi
exec "$REAL" "$@"`);
    // Serve the trunk through real Git over the local transport.
    writeFileSync(
      join(dir, "bin/git"),
      `#!/usr/bin/env bash
if [[ $3 == ls-remote && $4 == origin ]]; then exec /usr/bin/git -C "$2" ls-remote "\${REMOTE:-.}" "$5"; fi
exec /usr/bin/git "$@"`,
      { mode: 0o755 },
    );
    const sha = head();
    expect(waitOn(sha, "--branch", "feature")).toEqual(said(sha, "ready"));
    expect(event().land.status).toBe("ready");
    // An origin without the trunk's branch cannot have the commit on it.
    clearInbox();
    sh("git init -q --bare ../empty.git");
    vi.stubEnv("REMOTE", join(dir, "empty.git"));
    expect(waitOn(sha, "--branch", "feature")).toEqual(said(sha, "ready"));
    expect(event().land.status).toBe("ready");
    vi.stubEnv("REMOTE", "");
    clearInbox();
    sh(`on_trunk later.txt later HEAD; runs CI:completed:failure::main:main:${sha} CI:completed:success::feature`);
    expect(waitOn(sha, "--branch", "feature")).toEqual(said(sha, "landed-red"));
    expect(event().land.status).toBe("landed-red");
    // Same tip, but the shallow boundary hides its parent from merge-base.
    clearInbox();
    sh("git rev-parse main >.git/shallow");
    expect(waitOn(sha, "--branch", "feature")).toEqual(said(sha, "timeout"));
    expect(event().land.status).toBe("timeout");
  },
  SLOW,
);

posixOnly(
  "a green commit the branch has moved past is not ready",
  () => {
    sh("runs CI:completed:success");
    const tested = head();
    sh("git commit -q --allow-empty -m later");
    expect(waitOn(tested)).toEqual(said(tested, "moved"));
    const ev = event();
    expect(ev.land.status).toBe("moved");
    expect(ev.text).toBe(
      `CI passed on feature at ${short(tested)} in repo, but the branch has moved on to ${short(head())}. Do not land it: the new commits need review and their own bercail land.`,
    );
  },
  SLOW,
);

posixOnly(
  "a run that a newer run of its workflow on the commit superseded does not decide; a cancelled run with nothing newer fails",
  () => {
    const sha = head();
    for (const spec of [
      "ready CI:completed:cancelled CI:completed:success",
      "timeout CI:completed:cancelled CI:in_progress:",
      "failed CI:completed:cancelled Lint:completed:success",
      "failed CI:completed:success CI:completed:failure",
    ]) {
      clearInbox();
      const [want = "", ...runs] = spec.split(" ");
      sh(`runs ${runs.join(" ")}`);
      expect(waitOn(sha), spec).toEqual(said(sha, want));
      expect(event().land.status, spec).toBe(want);
    }
    // The event names the run that decided, not the one it superseded.
    clearInbox();
    sh("runs CI:completed:cancelled CI:completed:success");
    waitOn(sha);
    expect(event().land.runs).toEqual([
      { name: "CI", conclusion: "success", url: "https://github.com/o/r/actions/runs/2" },
    ]);
  },
  SLOW,
);

posixOnly(
  "a run still going, none at all, or no list from gh when time is up times out, never ready",
  () => {
    const sha = head();
    for (const [spec, note] of [
      ["running", "CI still running"],
      ["none", "no CI run for it yet: is the branch pushed to origin, with its PR open?"],
      ["empty", "gh run list printed no list of runs"],
    ]) {
      clearInbox();
      sh(spec === "running" ? "runs CI:in_progress:" : "printf '[]\\n' >\"$RUNS\"");
      if (spec === "empty") {
        // gh api has no answer, and run list prints nothing.
        ghFrom(`  api*) exit 1 ;;\n  "run list"*) exit 0 ;;`);
      }
      expect(waitOn(sha), spec).toEqual(said(sha, "timeout"));
      const ev = event();
      expect(ev.land.status, spec).toBe("timeout");
      expect(ev.text, spec).toBe(
        `No CI result for feature at ${short(sha)} in repo after 0 minutes (${note}). Do not land it yet.`,
      );
    }
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, the wait reads the land ref's runs and ci.yml there, and its ready event carries the ref's delete whole",
  async () => {
    sh("gated; git commit -q --allow-empty -m change; runs CI:completed:success:ci.yml");
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "ready"));
    const pin = "--repo github.com/simoncrypta/bercail";
    expect(asked()).toEqual([
      "gh api --hostname github.com repos/simoncrypta/bercail/actions/runs?per_page=100",
      `gh api --hostname github.com repos/simoncrypta/bercail/commits/${sha}/check-suites?per_page=100`,
      `gh run list ${pin} --commit ${sha} --branch ${ref} --event push --json databaseId,attempt,workflowDatabaseId,name,status,conclusion,url --limit 50`,
      `gh run list ${pin} --workflow ci.yml --commit ${sha} --branch ${ref} --event push --json databaseId,attempt,headSha,headBranch,status,conclusion --limit 50`,
    ]);
    // The event, byte for byte but its time, in a file named after its id.
    const [name = ""] = events();
    const text = readFileSync(join(inbox, name), "utf8");
    const at = text.match(AT)?.[0] ?? "";
    expect(name).toBe(`land_${sha}_${at.replaceAll(":", "_")}_.json`);
    const main = physicalRepo();
    expect(text).toBe(
      `${JSON.stringify({
        source: "bercail",
        schema: "bercail.land/v1",
        kind: "land",
        sink: "shep",
        at,
        event_id: `land:${sha}:${at}`,
        land: {
          status: "ready",
          head: sha,
          branch: "feature",
          runs: [{ name: "CI", conclusion: "success", url: "https://github.com/o/r/actions/runs/1" }],
          delete: { dir: main, ref: `refs/heads/${ref}`, old: sha },
        },
        space: { repo: "repo", checkout_path: repo },
        desk: { issue: null, issue_title: null },
        text: `feature at ${short(sha)} in repo is ready to land: CI passed. Land that commit the way the repo policy says (straight to main: git push origin ${sha}:main), then delete its CI ref.`,
      })}\n`,
    );
    // The line Shep receives writes the delete whole, and the guard reads it as its leased delete of that ref.
    const line = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "const { eventLine } = await import(process.argv[1]); console.log(eventLine(JSON.parse(process.argv[2])));",
        join(ROOT, "shep/pi/inbox.ts"),
        text,
      ],
      { encoding: "utf8" },
    ).stdout;
    const cmd = line
      .replace(/^.*alone in its message, which the guard runs or puts on a guard card: /s, "")
      .replace(/ \[event .*$/s, "");
    expect(cmd).toBe(`git -C ${main} push --force-with-lease=refs/heads/${ref}:${sha} origin :refs/heads/${ref}`);
    const op = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const g = await import(process.argv[1]); console.log(JSON.stringify(g.guardOperation(process.argv[2], "/", process.env.HOME)));',
        join(ROOT, "bstack/pi/extensions/guard.ts"),
        cmd,
      ],
      { encoding: "utf8" },
    ).stdout;
    expect(JSON.parse(op)).toEqual({
      kind: "push",
      dir: main,
      remote: "origin",
      refspecs: [],
      deletes: [{ ref: `refs/heads/${ref}`, old: sha }],
    });
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, only ci.yml passing on the land ref is ready: not the work branch's subset, another workflow, a run of another commit or branch, or ci.yml absent, queued or red",
  () => {
    sh("gated; git commit -q --allow-empty -m change");
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    for (const spec of [
      "timeout CI:completed:success:ci.yml:feature",
      `timeout Deps:completed:success:deps.yml:${ref}`,
      `timeout CI:completed:success:other.yml:${ref}`,
      `timeout Deps:completed:success:deps.yml:${ref} CI:queued::ci.yml:${ref}`,
      `timeout CI:completed:success:ci.yml:${ref}:${ref}:${sh("git rev-parse HEAD^")}`,
      `timeout CI:completed:success:ci.yml:${ref}:feature:${sha}`,
      `failed Deps:completed:success:deps.yml:${ref} CI:completed:failure:ci.yml:${ref}`,
    ]) {
      clearInbox();
      const [want = "", ...runs] = spec.split(" ");
      sh(`runs ${runs.join(" ")}`);
      expect(waitOn(sha, "--full", "feature"), spec).toEqual(said(sha, want));
      expect(event().land.status, spec).toBe(want);
    }
    // A branch that moved past the green commit is moved, as on the branch wait.
    clearInbox();
    sh(`runs CI:completed:success:ci.yml:${ref}; git commit -q --allow-empty -m later`);
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "moved"));
  },
  SLOW,
);

posixOnly(
  "a full filtered run list can hide a failed workflow, but two shorter lists can add up to 50",
  () => {
    const sha = head();
    wrapGh(`[[ $1 != api ]] || exit 1\nexec "$REAL" "$@"`);
    for (const on of ["push", "pull_request"]) {
      clearInbox();
      sh(`runs Lint:completed:failure:::::${on} Test{1..50}:completed:success:::::${on}`);
      expect(waitOn(sha), on).toEqual(said(sha, "timeout"));
      expect(event().text).toContain("may be cut short at 50 runs");
    }
    clearInbox();
    sh("runs Test{1..49}:completed:success PR:completed:success:::::pull_request");
    expect(waitOn(sha)).toEqual(said(sha, "ready"));
  },
  SLOW,
);

posixOnly(
  "a full filtered ci.yml list is inconclusive even when the push list was short",
  () => {
    sh("gated; runs CI:completed:success:ci.yml");
    const sha = head();
    wrapGh(`if [[ "$*" == *"--workflow ci.yml"* ]]; then
  "$REAL" "$@" | jq '[range(50) as $id | .[0] + {databaseId: $id}]'
  exit
fi
exec "$REAL" "$@"`);
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "timeout"));
    expect(event().text).toContain("may be cut short at 50 runs");
  },
  SLOW,
);

posixOnly(
  "a run GitHub's filtered search misses is read from the latest runs, on the exact commit, ref and workflow only",
  () => {
    vi.stubEnv("UNINDEXED", "1");
    const old = head();
    sh("git commit -q --allow-empty -m change");
    let sha = head();
    const check = (specs: ReadonlyArray<string>, ...words: Array<string>) => {
      for (const spec of specs) {
        clearInbox();
        const [want = "", ...runs] = spec.split(" ");
        sh(`runs ${runs.join(" ")}`);
        expect(waitOn(sha, ...words), spec).toEqual(said(sha, want));
        expect(event().land.status, spec).toBe(want);
      }
    };
    check([
      `ready CI:completed:success::feature:feature:${sha}`,
      `failed CI:completed:success::feature:feature:${sha} CI:completed:failure::feature:feature:${sha}`,
      `timeout CI:completed:success::other:other:${sha}`,
      `timeout CI:completed:success::feature:feature:${old}`,
    ]);
    // bercail's own full wait: ci.yml on the land ref.
    sh("gated");
    sha = head();
    const ref = `bercail-land/feature/${sha}`;
    check(
      [
        `ready CI:completed:success:ci.yml:${ref}:${ref}:${sha}`,
        `failed CI:completed:success:ci.yml:${ref}:${ref}:${sha} CI:completed:failure:ci.yml:${ref}:${ref}:${sha}`,
        `timeout CI:completed:success:other.yml:${ref}:${ref}:${sha}`,
        `timeout CI:completed:success:ci.yml:${ref}:${ref}:${old}`,
        `timeout CI:completed:success:ci.yml:feature:feature:${sha}`,
      ],
      "--full",
      "feature",
    );
  },
  SLOW,
);

posixOnly(
  "the latest runs decide only when they hold every run of the commit, each as its check suite shows it",
  () => {
    vi.stubEnv("UNINDEXED", "1");
    sh("git commit -q --allow-empty -m change");
    let sha = head();
    const waitFor = (want: string, ...words: Array<string>) => {
      clearInbox();
      expect(waitOn(sha, ...words), want).toEqual(said(sha, want));
      expect(event().land.status).toBe(want);
    };
    const runs = (...specs: Array<string>) => sh(`runs ${specs.join(" ")}`);
    const edit = (filter: string) => sh(`jq '${filter}' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"`);
    // A red run, a green one of another workflow, then 99 of another branch: the latest 100 hold the green one only.
    runs(`A:completed:failure::feature:feature:${sha}`, `B:completed:success::feature:feature:${sha}`);
    sh("others 99 after");
    waitFor("timeout");
    // Behind 98 older runs, the latest 100 hold both.
    runs(`A:completed:failure::feature:feature:${sha}`, `B:completed:success::feature:feature:${sha}`);
    sh("others 98 before");
    waitFor("failed");
    runs(`A:completed:success::feature:feature:${sha}`, `B:completed:success::feature:feature:${sha}`);
    sh("others 98 before");
    waitFor("ready");
    // The filtered search still shows attempt 1 green; the latest runs show its attempt 2 red.
    vi.stubEnv("UNINDEXED", undefined);
    runs(`A:completed:failure::feature:feature:${sha}`);
    edit('.[0] += {attempt: 2, filtered: {attempt: 1, conclusion: "success"}}');
    waitFor("failed");
    // The latest runs still show attempt 1 green, and its suite, read after them, is red or running again:
    // the filtered search decides alone, and with nothing there, it is never ready.
    runs(`A:completed:success::feature:feature:${sha}`);
    edit('.[0] += {suite: {conclusion: "failure"}, filtered: {attempt: 2, conclusion: "failure"}}');
    waitFor("failed");
    vi.stubEnv("UNINDEXED", "1");
    waitFor("timeout");
    edit('.[0] += {suite: {status: "in_progress", conclusion: null}}');
    waitFor("timeout");
    // A red run whose suite says green is not made green.
    runs(`A:completed:failure::feature:feature:${sha}`);
    edit('.[0] += {suite: {conclusion: "success"}}');
    waitFor("timeout");
    // A red run on the branch, 99 on other branches, then a green one: the commit has more suites than one page shows.
    runs(
      `A:completed:failure::feature:feature:${sha}`,
      ...Array.from({ length: 99 }, (_, i) => `O${i + 1}:completed:success::b${i + 1}:b${i + 1}:${sha}`),
      `B:completed:success::feature:feature:${sha}`,
    );
    waitFor("timeout");
    // bercail's full wait: the filtered search shows only a green A, and the latest 100 a newer red A and a
    // green ci.yml, without the first A. Neither has them all, and ci.yml read alone does not make it ready.
    sh("gated");
    sha = head();
    const ref = `bercail-land/feature/${sha}`;
    runs(
      `A:completed:success:a.yml:${ref}:${ref}:${sha}`,
      `A:completed:failure:a.yml:${ref}:${ref}:${sha}`,
      `CI:completed:success:ci.yml:${ref}:${ref}:${sha}`,
    );
    sh("unlisted '.[1:]'; others 98 after");
    waitFor("timeout", "--full", "feature");
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, a wait without --full is refused, never an ordinary green; --full anywhere else is refused",
  () => {
    sh("gated; git commit -q --allow-empty -m change; runs CI:completed:success");
    const sha = head();
    waitRefused(
      waitOn(sha),
      `bercail land: ${repo} lands on its CI run on a land ref: wait with --full <branch>, as bercail land ${repo} starts it\n`,
    );
    for (const words of [["--full", "../x"], ["--full", "-x"], ["--full"]]) {
      if (words[1] !== "../x") {
        waitRefused(waitOn(sha, ...words), expect.stringMatching(/^bercail land: [^\n]+\n$/), 2);
      } else {
        waitRefused(waitOn(sha, ...words), "bercail land: --full takes the branch land committed on\n");
      }
    }
    waitRefused(land("--full", "feature", repo), "bercail land: --full, --branch and --stack go with --wait SHA\n", 2);
    sh("git remote set-url origin https://github.com/acme/widgets.git");
    waitRefused(
      waitOn(sha, "--full", "feature"),
      `bercail land: --full is for bercail's own repo landing straight to its trunk on gh, and ${repo} is not that\n`,
    );
  },
  SLOW,
);

posixOnly(
  "a PR repo's CI that runs on pull_request only is seen, while push and pull_request runs both decide and other events do not",
  () => {
    const sha = head();
    const pr = ":::::pull_request";
    for (const spec of [
      `ready CI:completed:success${pr}`,
      `failed CI:completed:failure${pr} CI:completed:success`,
      `ready CI:completed:failure${pr} CI:completed:success${pr}`,
      "timeout CI:completed:success:::::workflow_dispatch",
    ]) {
      clearInbox();
      const [want = "", ...runs] = spec.split(" ");
      sh(`runs ${runs.join(" ")}`);
      expect(waitOn(sha), spec).toEqual(said(sha, want));
      expect(event().land.status, spec).toBe(want);
    }
    expect(event().text).toContain("is the branch pushed to origin, with its PR open?");
    // Newer runs of other events do not push a failed PR run out of the list.
    clearInbox();
    sh(
      `runs CI:completed:failure${pr} CI:completed:success ${"Dispatch:completed:success:::::workflow_dispatch ".repeat(49)}`,
    );
    expect(waitOn(sha)).toEqual(said(sha, "failed"));
  },
  SLOW,
);

posixOnly(
  "a direct repo's wait counts push runs only, never a pull_request run",
  () => {
    sh("direct; runs CI:completed:success:::::pull_request");
    const sha = head();
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
    expect(asked().at(-1)).toBe(
      `gh run list --commit ${sha} --branch feature --event push --json databaseId,attempt,workflowDatabaseId,name,status,conclusion,url --limit 50`,
    );
    expect(event().text).toContain("(no CI run for it yet: is the branch pushed to origin?)");
  },
  SLOW,
);

posixOnly(
  "a wait with --branch and --ci-branch reads CI on the named branch, and the moved check on the desk's branch",
  () => {
    sh("git commit -q --allow-empty -m change; runs CI:completed:success::feature-restacked");
    const sha = head();
    expect(waitOn(sha, "--branch", "feature", "--ci-branch", "feature-restacked")).toEqual(said(sha, "ready"));
    expect(logText()).toContain(`gh run list --commit ${sha} --branch feature-restacked --event push`);
    const ev = event();
    expect(ev.land).toEqual({
      status: "ready",
      head: sha,
      branch: "feature",
      runs: [{ name: "CI", conclusion: "success", url: "https://github.com/o/r/actions/runs/1" }],
    });
    // The moved check reads the desk's branch land named, not the named CI branch or HEAD.
    clearInbox();
    sh(`git checkout -qb elsewhere; git branch -f feature "$(git commit-tree -p ${sha} -m later ${sha}^{tree})"`);
    expect(waitOn(sha, "--branch", "feature", "--ci-branch", "feature-restacked")).toEqual(said(sha, "moved"));
    expect(event().land).toMatchObject({ status: "moved", branch: "feature" });
  },
  SLOW,
);

posixOnly(
  "a wait with --ci-branch on the trunk, in an Entire repo, or outside bercail-land/ on bercail's full wait is refused before gh is asked",
  () => {
    sh("git commit -q --allow-empty -m change; runs CI:completed:success");
    let sha = head();
    waitRefused(
      waitOn(sha, "--ci-branch", "main"),
      "bercail land: --ci-branch main is the trunk: pushing the commit there lands it before its CI; no wait started\n",
    );
    sh("git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets");
    waitRefused(
      waitOn(sha, "--ci-branch", "elsewhere"),
      "bercail land: --ci-branch is for a CI wait, and an Entire repo's trail gates decide; no wait started\n",
    );
    sh("git remote remove origin; gated");
    sha = head();
    waitRefused(
      waitOn(sha, "--full", "feature", "--ci-branch", "feature-restacked"),
      "bercail land: --ci-branch feature-restacked is not under bercail-land/, where land's CI runs; no wait started\n",
    );
    expect(logText(), "hc or gh ran").toBe("");
  },
  SLOW,
);

posixOnly(
  "a desk running land --wait is refused, and nothing is waited on",
  () => {
    const sha = head();
    for (const role of ["", "autopilot", "judge", "shep-bg"]) {
      vi.stubEnv("BERCAIL_ROLE", role);
      waitRefused(
        waitOn(sha),
        "bercail land: landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it\n",
      );
    }
    expect(logText(), "hc or gh ran").toBe("");
  },
  SLOW,
);

posixOnly(
  "where git cannot read origin's push URL, the wait is refused, never a branch wait",
  () => {
    sh("gated");
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"remote get-url --push"* ]] || { echo "fatal: bad config line 9" >&2; exit 128; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    waitRefused(
      waitOn(head(), "--full", "feature"),
      `bercail land: git could not read origin's push URL in ${repo} (fatal: bad config line 9); no wait started\n`,
    );
    expect(logText(), "hc or gh ran").toBe("");
  },
  SLOW,
);
