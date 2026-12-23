// land --wait, moved from tests/land.bats: the wait's gh answers, from a gh that a
// signal ends, prints half an answer or reads stale runs, and a Ctrl-C in gh.
// tests/land_wait.test.ts has the rest of the wait.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import {
  ROOT,
  posixOnly,
  SLOW,
  SELF,
  dir,
  repo,
  inbox,
  sh,
  type Ran,
  head,
  short,
  clearLog,
  events,
  clearInbox,
  event,
  state,
  setsid,
  inSession,
  waitOn,
  said,
  asked,
  waitRefused,
  AT,
  wrapGh,
  ghFrom,
} from "./land_fixture.ts";

posixOnly(
  "a gh run list that a signal ends reads as a failed list: the wait goes on, and times out with gh's words",
  () => {
    const sha = head();
    for (const signal of ["TERM", "INT"]) {
      clearInbox();
      wrapGh(
        `[[ "$1 $2" != "run list" ]] || { printf 'gh: cut short\\n' >&2; kill -${signal} "$$"; }\nexec "$REAL" "$@"\n`,
      );
      sh("runs CI:completed:success");
      expect(waitOn(sha), signal).toEqual(said(sha, "timeout"));
      expect(event().text, signal).toBe(
        `No CI result for feature at ${short(sha)} in repo after 0 minutes (gh run list failed: gh: cut short). Do not land it yet.`,
      );
    }
  },
  SLOW,
);

posixOnly(
  "a gh api that a signal ends after its answer gives no latest runs: GitHub's filtered search decides",
  () => {
    vi.stubEnv("UNINDEXED", "1");
    sh("git commit -q --allow-empty -m change");
    const sha = head();
    sh(`runs CI:completed:success::feature:feature:${sha}`);
    expect(waitOn(sha)).toEqual(said(sha, "ready"));
    clearInbox();
    wrapGh('[[ "$1" != api ]] || { "$REAL" "$@"; kill -TERM "$$"; }\nexec "$REAL" "$@"\n');
    // The filtered search has nothing yet: the run the latest list shows does not count.
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
  },
  SLOW,
);

posixOnly(
  "a gh whose answer misses its last line break is read whole; one that misses its last line is no list",
  () => {
    const sha = head();
    sh("runs CI:completed:success");
    wrapGh(`[[ "$1 $2" != "run list" ]] || { printf '%s' "$("$REAL" "$@")"; exit; }\nexec "$REAL" "$@"\n`);
    expect(waitOn(sha)).toEqual(said(sha, "ready"));
    clearInbox();
    wrapGh(`[[ "$1 $2" != "run list" ]] || { "$REAL" "$@" | jq . | head -n -1; exit; }\nexec "$REAL" "$@"\n`);
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh run list printed no list of runs)");
  },
  SLOW,
);

// A direct repo's commit, whose one push run of workflow 5 GitHub's latest runs
// show as RUN (red: run 7, suite 1) and its filtered search as an older green run 6.
const staleGreen = (sha: string) => {
  const run = {
    id: 7,
    run_attempt: 1,
    workflow_id: 5,
    name: "CI",
    html_url: "u7",
    head_sha: sha,
    head_branch: "feature",
  };
  writeFileSync(
    join(dir, "api"),
    `${JSON.stringify({ workflow_runs: [{ ...run, event: "push", status: "completed", conclusion: "failure", check_suite_id: 1 }] })}\n`,
  );
  writeFileSync(
    join(dir, "suites"),
    '{"total_count":1,"check_suites":[{"id":1,"app":{"slug":"github-actions"},"head_branch":"feature","status":"completed","conclusion":"failure"}]}\n',
  );
  writeFileSync(
    join(dir, "list"),
    '[{"databaseId":6,"attempt":1,"workflowDatabaseId":5,"name":"CI","status":"completed","conclusion":"success","url":"u6"}]\n',
  );
};

posixOnly(
  "a gh api answer that a helper writes after gh exits is read to its end: its newer red run fails the commit, never the filtered search's older green one",
  () => {
    sh("direct");
    const sha = head();
    staleGreen(sha);
    ghFrom(`  *actions/runs*) (sleep .25; cat api) & exit 0 ;;
  *check-suites*) exec cat suites ;;
  "run list"*) exec cat list ;;`);
    expect(waitOn(sha)).toEqual(said(sha, "failed"));
    expect(event().land.runs).toEqual([{ name: "CI", conclusion: "failure", url: "u7" }]);
    expect(asked().map((line) => line.split(" ")[1])).toEqual(["api", "api"]);
  },
  SLOW,
);

posixOnly(
  "a filtered gh run list whose helper adds a second answer after gh exits is no list: the wait times out, never ready",
  () => {
    sh("direct; runs CI:completed:success");
    const sha = head();
    wrapGh(
      `[[ "$1 $2" != "run list" ]] || { "$REAL" "$@"; (sleep .25; printf '[]\\n') & exit 0; }\nexec "$REAL" "$@"\n`,
    );
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
    expect(event().text).toBe(
      `No CI result for feature at ${short(sha)} in repo after 0 minutes (gh run list printed no list of runs). Do not land it yet.`,
    );
  },
  SLOW,
);

posixOnly(
  "a gh run list that writes to stderr in the middle of its list on success is no list: never ready",
  () => {
    sh("direct");
    const sha = head();
    ghFrom(`  api*) exit 1 ;;
  "run list"*) printf '[{"name":"CI","status":"completed","conclusion":"'; printf ' ' >&2; printf 'success"}]\\n'; exit 0 ;;`);
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh run list printed no list of runs)");
  },
  SLOW,
);

posixOnly(
  "a run id that a double cannot hold, or a whole number written 1.0, is never ready: it cannot be compared exactly",
  () => {
    sh("direct");
    const sha = head();
    const listed = (runs: string) => {
      clearInbox();
      writeFileSync(join(dir, "list"), runs);
      ghFrom(`  api*) exit 1 ;;\n  "run list"*) exec cat list ;;`);
    };
    const red = '"name":"CI","status":"completed","conclusion":"failure"';
    const green = '"name":"CI","status":"completed","conclusion":"success"';
    // One workflow's newer red run, then an older green one that a double reads as the same id.
    listed(
      `[{"databaseId":9007199254740993,"attempt":1,"workflowDatabaseId":5,${red}},{"databaseId":9007199254740992,"attempt":1,"workflowDatabaseId":5,${green}}]\n`,
    );
    expect(waitOn(sha), "run ids").toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh run list gave an id that is a list, an object or an inexact number)");
    // Two workflows a double reads as one.
    listed(
      `[{"databaseId":1,"attempt":1,"workflowDatabaseId":9007199254740993,${red}},{"databaseId":2,"attempt":1,"workflowDatabaseId":9007199254740992,${green}}]\n`,
    );
    expect(waitOn(sha), "workflow ids").toEqual(said(sha, "timeout"));
    // The latest runs' green run 7 in suite 1, the suite listed as 1.0.
    clearInbox();
    staleGreen(sha);
    sh(
      `sed -i 's/"failure"/"success"/' "${dir}/api"; sed -i 's/"id":1,/"id":1.0,/; s/"failure"/"success"/' "${dir}/suites"`,
    );
    sh(`sed -i 's/"success"/"failure"/' "${dir}/list"`);
    ghFrom(`  *actions/runs*) exec cat api ;;
  *check-suites*) exec cat suites ;;
  "run list"*) exec cat list ;;`);
    expect(waitOn(sha), "suite id").toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh api gave an id that is a list, an object or an inexact number)");
  },
  SLOW,
);

// gh answering api, the suites and run list from staleGreen's files.
const fromFiles = () =>
  ghFrom(`  *actions/runs*) exec cat api ;;
  *check-suites*) exec cat suites ;;
  "run list"*) exec cat list ;;`);
// FILE in the test's folder, rewritten by EDIT.
const edit = (file: string, change: (text: string) => string) =>
  writeFileSync(join(dir, file), change(readFileSync(join(dir, file), "utf8")));

posixOnly(
  "a gh api answer that is not one JSON document gives no verdict: the filtered search's older green run never decides",
  () => {
    sh("direct");
    const sha = head();
    fromFiles();
    for (const [label, change] of [
      ["a second document after the suites", () => edit("suites", (text) => `${text}\n{}\n`)],
      ["a second document after the runs", () => edit("api", (text) => `${text}\n{}\n`)],
      ["nothing", () => writeFileSync(join(dir, "suites"), "")],
      [
        "run id 7.0, then a second document after the suites",
        () => {
          edit("api", (text) => text.replace('"id":7,', '"id":7.0,'));
          edit("suites", (text) => `${text}\n{}\n`);
        },
      ],
    ] as const) {
      clearInbox();
      clearLog();
      staleGreen(sha);
      change();
      expect(waitOn(sha), label).toEqual(said(sha, "timeout"));
      expect(
        asked().filter((line) => !line.startsWith("gh api ")),
        `${label}: the filtered search was asked`,
      ).toEqual([]);
      if (!label.startsWith("run id")) {
        expect(event().text, label).toContain("(gh api's answer could not be read whole)");
      }
    }
  },
  SLOW,
);

posixOnly(
  "a gh api answer nested too deep to read gives no verdict, never the filtered search's green",
  () => {
    sh("direct");
    const sha = head();
    fromFiles();
    const deep = `"unused":${"[".repeat(3200)}0${"]".repeat(3200)},`;
    // After the first { of the run, then of the suites document.
    for (const [label, file, at] of [
      ["on the run", "api", "[{"],
      ["on the suites", "suites", "{"],
    ] as const) {
      clearInbox();
      clearLog();
      staleGreen(sha);
      edit(file, (text) => text.replace(at, `${at}${deep}`));
      expect(waitOn(sha), label).toEqual(said(sha, "timeout"));
      expect(
        asked().filter((line) => !line.startsWith("gh api ")),
        `${label}: the filtered search was asked`,
      ).toEqual([]);
    }
  },
  SLOW,
);

posixOnly(
  "a gh api pair read whole that does not hold every run of the commit leaves the filtered search to decide",
  () => {
    sh("direct");
    const sha = head();
    fromFiles();
    for (const want of ["ready", "failed"]) {
      clearInbox();
      staleGreen(sha);
      edit("suites", (text) => text.replace('"total_count":1', '"total_count":2'));
      if (want === "failed") {
        edit("list", (text) => text.replace('"success"', '"failure"'));
      }
      expect(waitOn(sha), want).toEqual(said(sha, want));
      expect(event().land.runs, want).toEqual([
        { name: "CI", conclusion: want === "ready" ? "success" : "failure", url: "u6" },
      ]);
    }
  },
  SLOW,
);

posixOnly(
  "an id that is a list or an object is never ready: it gives no verdict",
  () => {
    sh("direct");
    const sha = head();
    const red = '"name":"CI","status":"completed","conclusion":"failure"';
    const green = '"name":"CI","status":"completed","conclusion":"success"';
    // One workflow's newer red run, then an older green one, their ids lists a double reads as the same.
    clearInbox();
    writeFileSync(
      join(dir, "list"),
      `[{"databaseId":[9007199254740993],"attempt":1,"workflowDatabaseId":5,${red}},{"databaseId":[9007199254740992],"attempt":1,"workflowDatabaseId":5,${green}}]\n`,
    );
    ghFrom(`  api*) exit 1 ;;\n  "run list"*) exec cat list ;;`);
    expect(waitOn(sha), "run ids").toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh run list gave an id that is a list, an object or an inexact number)");
    // The latest runs' green run 7, its suite id and the suite's own the same list or object once parsed.
    fromFiles();
    for (const [label, run, suite] of [
      ["lists", "[1]", "[1.0]"],
      ["objects", '{"2":2,"1":1}', '{"1":1,"2":2}'],
    ] as const) {
      clearInbox();
      staleGreen(sha);
      edit("api", (text) =>
        text.replace('"failure"', '"success"').replace('"check_suite_id":1', `"check_suite_id":${run}`),
      );
      edit("suites", (text) => text.replace('"failure"', '"success"').replace('"id":1,', `"id":${suite},`));
      edit("list", (text) => text.replace('"success"', '"failure"'));
      expect(waitOn(sha), label).toEqual(said(sha, "timeout"));
      expect(event().text, label).toContain("(gh api gave an id that is a list, an object or an inexact number)");
    }
  },
  SLOW,
);

posixOnly(
  "gh output that is not UTF-8 is never ready: it is read as no answer",
  () => {
    sh("direct");
    const sha = head();
    // A red run of a workflow whose id holds the bytes ed a0 80, then a green one whose id is three U+FFFD.
    clearInbox();
    writeFileSync(
      join(dir, "list"),
      Buffer.concat([
        Buffer.from('[{"databaseId":6,"attempt":1,"workflowDatabaseId":"'),
        Buffer.from([0xed, 0xa0, 0x80]),
        Buffer.from(
          '","name":"CI","status":"completed","conclusion":"failure"},{"databaseId":6,"attempt":1,"workflowDatabaseId":"���","name":"CI","status":"completed","conclusion":"success"}]\n',
        ),
      ]),
    );
    ghFrom(`  api*) exit 1 ;;\n  "run list"*) exec cat list ;;`);
    expect(waitOn(sha), "run list").toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh run list printed no list of runs)");
    // The latest runs' red run named with those bytes: no answer is read, never the green list.
    clearInbox();
    staleGreen(sha);
    const api = readFileSync(join(dir, "api"), "utf8").split('"CI"');
    writeFileSync(
      join(dir, "api"),
      Buffer.concat([Buffer.from(`${api[0]}"C`), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from(`"${api[1]}`)]),
    );
    fromFiles();
    expect(waitOn(sha), "api").toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh api's answer could not be read whole)");
  },
  SLOW,
);

posixOnly(
  "runs or suites that gh api gives as an object, not a list, give no verdict: a JS object loses their input order",
  () => {
    sh("direct");
    const sha = head();
    fromFiles();
    staleGreen(sha);
    // staleGreen's red run 7 in its red suite 1; a copy of it that passed in suite 2; suite 1 green, or suite 2.
    const run = JSON.parse(readFileSync(join(dir, "api"), "utf8")).workflow_runs[0];
    const suite = JSON.parse(readFileSync(join(dir, "suites"), "utf8")).check_suites[0];
    const red = JSON.stringify(run);
    const passed = JSON.stringify({ ...run, conclusion: "success", check_suite_id: 2 });
    const green = (id: number) => JSON.stringify({ ...suite, id, conclusion: "success" });
    // Written as text, so the keys keep this order: jq reads 2 before 1, a JS object 1 before 2.
    for (const [label, api, suites, what] of [
      [
        "runs keyed 2, 1",
        `{"workflow_runs":{"2":${passed},"1":${red}}}\n`,
        `{"total_count":2,"check_suites":[${JSON.stringify(suite)},${green(2)}]}\n`,
        "workflow_runs",
      ],
      [
        "suites keyed 2, 1",
        `{"workflow_runs":[${red}]}\n`,
        `{"total_count":2,"check_suites":{"2":${green(1)},"1":${JSON.stringify(suite)}}}\n`,
        "check_suites",
      ],
    ] as const) {
      clearInbox();
      clearLog();
      writeFileSync(join(dir, "api"), api);
      writeFileSync(join(dir, "suites"), suites);
      expect(waitOn(sha), label).toEqual(said(sha, "timeout"));
      expect(event().text, label).toContain(`(gh api gave ${what} as an object, not a list)`);
      expect(
        asked().filter((line) => !line.startsWith("gh api ")),
        `${label}: the filtered search was asked`,
      ).toEqual([]);
    }
  },
  SLOW,
);

posixOnly(
  "a run's name or the handoff's title nested 2,300 deep reaches Shep's event whole, and the verdict is said with it",
  () => {
    sh("direct");
    const sha = head();
    const deep = (n: number) => `${'{"a":'.repeat(n)}0${"}".repeat(n)}`;
    const name = deep(2300);
    const inboxText = () => readFileSync(join(inbox, events()[0] ?? ""), "utf8");
    ghFrom(`  api*) exit 1 ;;\n  "run list"*) exec cat list ;;`);
    for (const [want, conclusion] of [
      ["ready", "success"],
      ["failed", "failure"],
    ] as const) {
      clearInbox();
      writeFileSync(
        join(dir, "list"),
        `[{"databaseId":6,"attempt":1,"workflowDatabaseId":5,"name":${name},"status":"completed","conclusion":"${conclusion}","url":"u6"}]\n`,
      );
      expect(waitOn(sha), want).toEqual(said(sha, want));
      expect(inboxText(), want).toContain(`"runs":[{"name":${name},"conclusion":"${conclusion}","url":"u6"}]`);
      if (want === "failed") {
        expect(event().text).toContain(`(${name} failure). Do not land it`);
      }
    }
    // A green run, and the desk's handoff titled with an object 2,100 deep.
    clearInbox();
    edit("list", (text) => text.replace(name, '"CI"').replace('"failure"', '"success"'));
    writeFileSync(join(dir, "tmp/title"), deep(2100));
    sh(`mkdir -p "$XDG_STATE_HOME/bercail"
printf '{"path":%s,"issue":"job-1","issue_title":%s}\\n' "$(jq -n --arg p "$PWD" '$p')" "$(cat "$TMPDIR/title")" >"$XDG_STATE_HOME/bercail/handoffs.jsonl"`);
    expect(waitOn(sha), "title").toEqual(said(sha, "ready"));
    expect(inboxText(), "title").toContain(`"desk":{"issue":"job-1","issue_title":${deep(2100)}}`);
  },
  SLOW,
);

posixOnly(
  "a filtered gh run list, ci.yml's run list or gh workflow list followed by a second document is no list: never ready",
  () => {
    // gh's answer to WORDS, then DOC.
    const then = (words: string, doc: string) =>
      wrapGh(`if [[ "$*" == ${words} ]]; then "$REAL" "$@"; printf '%s\\n' '${doc}'; exit 0; fi\nexec "$REAL" "$@"\n`);
    sh("direct; runs CI:completed:success");
    let sha = head();
    for (const doc of ["{}", '{"workflow_runs":[{"conclusion":"failure"}]}']) {
      clearInbox();
      then('"run list"*', doc);
      expect(waitOn(sha), doc).toEqual(said(sha, "timeout"));
      expect(event().text, doc).toContain("(gh run list printed no list of runs)");
    }
    // bercail's full wait: ci.yml's id from gh workflow list, for the latest runs; ci.yml's own runs, for the filtered search's.
    sh("gated; git commit -q --allow-empty -m change");
    sha = head();
    const ref = `bercail-land/feature/${sha}`;
    for (const [runs, words] of [
      [`CI:completed:success:ci.yml:${ref}:${ref}:${sha}`, '"workflow list"*'],
      [`CI:completed:success:ci.yml:${ref}`, '*"--workflow ci.yml"*'],
    ] as const) {
      clearInbox();
      sh(`runs ${runs}`);
      then(words, "{}");
      expect(waitOn(sha, "--full", "feature"), words).toEqual(said(sha, "timeout"));
      expect(event().text, words).toContain("(gh run list --workflow ci.yml printed no list of runs)");
    }
  },
  SLOW,
);

posixOnly(
  "a raw NUL in gh's answer is no answer, never dropped into a pass; an escaped \\u0000 is read, and fails",
  () => {
    sh("direct");
    const sha = head();
    // The latest runs' run and suite say suc NUL cess; the filtered search says failure.
    for (const [label, conclusion, want] of [
      ["raw", "suc\0cess", "timeout"],
      ["escaped", String.raw`suc\u0000cess`, "failed"],
    ] as const) {
      clearInbox();
      clearLog();
      staleGreen(sha);
      edit("api", (text) => text.replace('"failure"', `"${conclusion}"`));
      edit("suites", (text) => text.replace('"failure"', `"${conclusion}"`));
      edit("list", (text) => text.replace('"success"', '"failure"'));
      fromFiles();
      expect(waitOn(sha), `api, ${label}`).toEqual(said(sha, want));
      expect(
        asked().filter((line) => !line.startsWith("gh api ")),
        `api, ${label}: the filtered search was asked`,
      ).toEqual([]);
      if (want === "timeout") {
        expect(event().text, label).toContain("(gh api's answer could not be read whole)");
      }
    }
    // No latest runs: the filtered search's own conclusion, or a NUL alone on its stderr.
    for (const [label, conclusion, stderr, want] of [
      ["raw", "suc\0cess", ":", "timeout"],
      ["escaped", String.raw`suc\u0000cess`, ":", "failed"],
      ["a NUL on stderr", "success", String.raw`printf '\0' >&2`, "timeout"],
    ] as const) {
      clearInbox();
      staleGreen(sha);
      edit("list", (text) => text.replace('"success"', `"${conclusion}"`));
      ghFrom(`  api*) exit 1 ;;\n  "run list"*) cat list; ${stderr}; exit 0 ;;`);
      expect(waitOn(sha), `run list, ${label}`).toEqual(said(sha, want));
      if (want === "timeout") {
        expect(event().text, label).toContain("(gh run list printed no list of runs)");
      }
    }
  },
  SLOW,
);

posixOnly(
  "BERCAIL_LAND_POLL takes what sleep takes: 1e0, or signed, spaced and with a suffix, polls again; a negative one stops with no event",
  () => {
    const sha = head();
    // Time enough for any poll: the first poll finds CI running and turns it green, the second finds it green.
    vi.stubEnv("BERCAIL_LAND_TIMEOUT", "30");
    wrapGh(`if [[ "$1 $2" == "run list" && ! -e "$RUNS.polled" ]]; then
  "$REAL" "$@"; : >"$RUNS.polled"
  jq '.[0].status = "completed" | .[0].conclusion = "success"' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"
  exit 0
fi
exec "$REAL" "$@"
`);
    const polls = () =>
      asked().filter((line) => line.startsWith("gh run list") && line.includes("--event push")).length;
    for (const [poll, want] of [
      ["1e0", 2],
      [" +1e0s", 2],
      ["-1", 1],
    ] as const) {
      clearInbox();
      clearLog();
      rmSync(`${process.env.RUNS}.polled`, { force: true });
      sh("runs CI:in_progress:");
      vi.stubEnv("BERCAIL_LAND_POLL", poll);
      const ran = waitOn(sha);
      expect(polls(), `${poll}: polls`).toBe(want);
      if (want === 2) {
        expect(ran, poll).toEqual(said(sha, "ready"));
        expect(event().land.status, poll).toBe("ready");
      } else {
        expect(ran.status, ran.stderr).toBe(1);
        expect(ran.stdout, poll).toBe("");
        expect(events(), `${poll}: an event`).toEqual([]);
      }
    }
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, green CI whose ci.yml check then fails, finds no push run or shows one running or red is never ready",
  () => {
    sh("gated; git commit -q --allow-empty -m change");
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    const failing = (words: string) =>
      wrapGh(`[[ "$*" != ${words}* ]] || { printf 'HTTP 502\\nretry later\\n' >&2; exit 1; }\nexec "$REAL" "$@"\n`);
    // The latest runs hold the commit's green run: gh workflow list finds ci.yml's id.
    sh(`runs CI:completed:success:ci.yml:${ref}:${ref}:${sha}`);
    failing('"workflow list"');
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh workflow list failed: HTTP 502 retry later)");
    // The filtered search's green run: gh run list --workflow ci.yml reads ci.yml's run.
    clearInbox();
    sh(`runs CI:completed:success:ci.yml:${ref}`);
    failing('"run list --repo github.com/simoncrypta/bercail --workflow"');
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh run list --workflow ci.yml failed: HTTP 502 retry later)");
    // ci.yml's own run, read after the green list, is absent, running again or red.
    for (const [filter, want, why] of [
      ["[]", "timeout", "(no ci.yml run for it yet: is it pushed to origin?)"],
      ['.[0].status = "in_progress"', "timeout", "(ci.yml still running)"],
      ['.[0].conclusion = "failure"', "failed", "CI did not pass on feature"],
    ] as const) {
      clearInbox();
      wrapGh(`[[ "$*" != *"--workflow ci.yml"* ]] || { "$REAL" "$@" | jq '${filter}'; exit; }\nexec "$REAL" "$@"\n`);
      expect(waitOn(sha, "--full", "feature"), filter).toEqual(said(sha, want));
      expect(event().text, filter).toContain(why);
    }
    // Among the latest runs, a green ci.yml run started by hand is no push run.
    clearInbox();
    wrapGh('exec "$REAL" "$@"\n');
    sh(
      `runs Lint:completed:success::${ref}:${ref}:${sha} CI:completed:success:ci.yml:${ref}:${ref}:${sha}:workflow_dispatch`,
    );
    expect(waitOn(sha, "--full", "feature"), "dispatched").toEqual(said(sha, "timeout"));
    expect(event().text, "dispatched").toContain("(no ci.yml run for it yet: is it pushed to origin?)");
  },
  SLOW,
);

posixOnly(
  "with no Shep inbox the wait says so, with the whole event, and fails",
  () => {
    const sha = head();
    sh("runs CI:completed:success");
    rmSync(inbox, { recursive: true });
    const ran = waitOn(sha);
    const at = ran.stderr.match(AT)?.[0] ?? "";
    const event = {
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
      },
      space: { repo: "repo", checkout_path: repo },
      desk: { issue: null, issue_title: null },
      text: `feature at ${short(sha)} in repo is ready to land: CI passed. Land that commit the way the repo policy says (straight to main: git push origin ${sha}:main).`,
    };
    expect(ran).toEqual({
      stdout: `CI on ${short(sha)}: ready\n`,
      stderr: `bercail land: no Shep inbox in ${state()}/bercail/shep: start Shep once; the event was: ${JSON.stringify(event)}\n`,
      status: 1,
    });
  },
  SLOW,
);

posixOnly(
  "the event names the desk's job from its last handoff record, as the follower does",
  () => {
    const sha = head();
    sh(`runs CI:completed:failure
mkdir -p "$XDG_STATE_HOME/bercail"
{ jq -nc --arg p "$PWD" '{path: $p, issue: "old-1", issue_title: "Old"}'
  jq -nc '{path: "/elsewhere", issue: "other-1"}'
  jq -nc --arg p "$PWD" '{path: $p, issue: "job-1", issue_title: "Fix the thing", stage: "bstack"}'
} >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
mkdir -p .bercail; printf '{"status":"done"} {"status":"again"}\\n' >.bercail/handoff-result.json`);
    expect(waitOn(sha)).toEqual(said(sha, "failed"));
    expect(event().desk).toEqual({ issue: "job-1", issue_title: "Fix the thing" });
  },
  SLOW,
);

posixOnly(
  "bin/bercail runs land --wait compiled, which takes BERCAIL_LAND_TIMEOUT as whole seconds only",
  () => {
    sh("runs CI:completed:success");
    const sha = head();
    vi.stubEnv("BERCAIL_LAND_TIMEOUT", "7200s");
    const ran = spawnSync(join(ROOT, "bin/bercail"), ["land", "--wait", sha, repo], {
      cwd: repo,
      env: process.env,
      encoding: "utf8",
    });
    waitRefused(
      { stdout: ran.stdout, stderr: ran.stderr, status: ran.status ?? -1 },
      "bercail land: BERCAIL_LAND_TIMEOUT=7200s is not a whole number of seconds; no wait started\n",
    );
  },
  SLOW,
);

// land --wait SHA REPO as landInGroup runs land: its own session's leader, SIGINT at its default.
const waitInGroup = (sha: string): Ran => {
  const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: SELF };
  const words = [process.execPath, join(ROOT, "src/main.ts"), "land", "--wait", sha, repo];
  const ran = spawnSync("env", ["--default-signal=INT", setsid ?? "setsid", "--wait", ...words], {
    cwd: repo,
    env,
    encoding: "utf8",
  });
  const signal = ran.signal === null ? undefined : constants.signals[ran.signal];
  return { stdout: ran.stdout, stderr: ran.stderr, status: signal === undefined ? (ran.status ?? -1) : 128 + signal };
};
// In gh, as a Ctrl-C does: SIGINT to the wait's own group, the session its parent leads, after DELAY
// seconds, from a process in a session of its own, which gh waits for: no end of gh's group reaches it.
// bash's kill, not sh's: dash, Ubuntu's sh, takes the -- after -INT for a pid and sends nothing.
const ctrlC = (delay: number) =>
  `sid=$(cut -d' ' -f6 /proc/$PPID/stat); rm -f "$RUNS.killer"
setsid bash -c 'echo "$$ $2" >"$1.killer"; sleep ${delay}; kill -INT -- "-$2"' bash "$RUNS" "$sid" </dev/null >/dev/null 2>&1 &
while ! test -s "$RUNS.killer"; do sleep 0.01; done`;
const greenRuns = `jq '.[0].status = "completed" | .[0].conclusion = "success"' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"`;

inSession(
  "a Ctrl-C to the wait between polls ends it with 130 and writes no event, though CI passed since",
  () => {
    vi.stubEnv("BERCAIL_LAND_POLL", "30");
    vi.stubEnv("BERCAIL_LAND_TIMEOUT", "600");
    const sha = head();
    sh("runs CI:in_progress:");
    // gh answers its first list as running, turns the run green, and a second later the Ctrl-C comes, in the poll's sleep.
    wrapGh(`if [[ "$1 $2" == "run list" && ! -e "$RUNS.polled" ]]; then
  "$REAL" "$@"; : >"$RUNS.polled"; ${greenRuns}; ${ctrlC(1)}
  exit 0
fi
exec "$REAL" "$@"
`);
    const t0 = Date.now();
    expect(waitInGroup(sha)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(Date.now() - t0, "the sleep was cut short").toBeLessThan(20_000);
    expect(events(), "an event").toEqual([]);
  },
  SLOW,
);

inSession(
  "a Ctrl-C to the wait while gh lists its runs ends it with 130 and writes no event",
  () => {
    const sha = head();
    sh("runs CI:completed:success");
    // gh answers ready, but a second after the Ctrl-C reached the wait.
    wrapGh(`[[ "$1 $2" != "run list" ]] || { ${ctrlC(0)}; sleep 1; }\nexec "$REAL" "$@"\n`);
    const ran = waitInGroup(sha);
    expect(ran, "stopped by the interrupt").toEqual({ stdout: "", stderr: "", status: 130 });
    expect(events(), "an event").toEqual([]);
  },
  SLOW,
);
