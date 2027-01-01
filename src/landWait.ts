// bercail land --wait: poll a landed commit's CI until it is ready or failed, or
// the time is up, then write one land event into Shep's inbox.
import { Buffer } from "node:buffer";
import { posix } from "node:path";
import type { Schema } from "effect";
import { Clock, Effect, FileSystem } from "effect";
import { ExitWith } from "./commands/failed.ts";
import { policyAt, styleOf, trunkRefs } from "./describe.ts";
import { childEnv, git, gitOk, gitOut } from "./git.ts";
import { byBytes, compact, isJsonObject, jqCompare, jqEqual, jsonOf, jsonRead, messageOf } from "./json.ts";
import type { Json } from "./land.ts";
import {
  captured,
  chars,
  ciBad,
  descRoot,
  field,
  handoffFor,
  jqRaw,
  landFull,
  or,
  say,
  stop,
  UPSTREAM,
} from "./land.ts";
import { fileSafe, isoNow, writeWhole } from "./notify/inbox.ts";
import { Paths, Proc } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { policyJson } from "./policy.ts";
import { gitBackend, mainCheckout, trunk as trunkOf } from "./repo.ts";

type JsonObject = Schema.JsonObject;

// What the wait knows of CI.
interface Ci {
  readonly status: string;
  readonly runs: ReadonlyArray<Schema.Json>;
  readonly note?: string;
  readonly landed?: string;
}
// CI with another STATUS, and NOTE, as jq's .status = and .note = keep the keys' order.
const ciWith = (ci: Ci, status: string, note = ci.note): Ci =>
  note === undefined ? { status, runs: ci.runs } : { status, runs: ci.runs, note };

// jq's .[] : an array's items, an object's values; undefined (jq's error) for anything else.
const each = (value: Json): ReadonlyArray<Schema.Json> | undefined =>
  Array.isArray(value) ? (value as ReadonlyArray<Schema.Json>) : isJsonObject(value) ? Object.values(value) : undefined;
// jq's length: undefined (jq's error) for a boolean.
const length = (value: Schema.Json) =>
  value === null
    ? 0
    : typeof value === "boolean"
      ? undefined
      : typeof value === "number"
        ? Math.abs(value)
        : typeof value === "string"
          ? Array.from(value).length
          : Array.isArray(value)
            ? value.length
            : Object.keys(value).length;
// jq's tostring, and a value's text in a string's \(...).
const tostring = (value: Schema.Json) => (typeof value === "string" ? value : compact(value));
// A stable sort by jq's order of each item's KEY, as sort_by and group_by sort.
const sortBy = <A>(list: ReadonlyArray<A>, key: (item: A) => Schema.Json) =>
  list
    .map((item) => ({ item, key: key(item) }))
    .sort((a, b) => jqCompare(a.key, b.key))
    .map(({ item }) => item);
// A field of a run the wait read, null when it has none.
const of = (run: JsonObject, name: string): Schema.Json => run[name] ?? null;

// From gh api's two answers, the runs of SHA on BRANCH among the
// latest RUNS, all of them, or none (undefined) when they may not be all: the
// list must hold exactly the commit's GitHub Actions suites on BRANCH (all
// SUITES listed), each run's status and conclusion its suite's.
const latestOf = (runs: Json, suites: Json, sha: string, branch: string) => {
  // select(.[1].total_count == (.[1].check_suites | length))
  const total = field(suites, "total_count");
  const listed = field(suites, "check_suites");
  const count = listed === undefined ? undefined : length(listed);
  if (total === undefined || count === undefined || !jqEqual(total, count)) {
    return undefined;
  }
  const checkSuites = listed === undefined ? undefined : each(listed);
  if (checkSuites === undefined) {
    return undefined;
  }
  const suite = new Map<string, JsonObject>();
  for (const one of checkSuites) {
    const slug = field(field(one, "app"), "slug");
    if (slug === undefined) {
      return undefined;
    }
    // null's .app.slug is null: only an object gets this far.
    if (slug === "github-actions" && isJsonObject(one) && of(one, "head_branch") === branch) {
      suite.set(tostring(of(one, "id")), one);
    }
  }
  const listedRuns = each(field(runs, "workflow_runs"));
  if (listedRuns === undefined) {
    return undefined;
  }
  const mine: Array<JsonObject> = [];
  for (const one of listedRuns) {
    const head = field(one, "head_sha");
    if (head === undefined) {
      return undefined;
    }
    if (head === sha && isJsonObject(one) && of(one, "head_branch") === branch) {
      mine.push(one);
    }
  }
  const ids = mine.map((run) => tostring(of(run, "check_suite_id"))).sort(byBytes);
  if (
    mine.length === 0 ||
    !jqEqual(ids, [...suite.keys()].sort(byBytes)) ||
    !mine.every((run) => {
      const its = suite.get(tostring(of(run, "check_suite_id"))) ?? {};
      return jqEqual([of(run, "status"), of(run, "conclusion")], [of(its, "status"), of(its, "conclusion")]);
    })
  ) {
    return undefined;
  }
  return mine.map((run): JsonObject => ({
    databaseId: of(run, "id"),
    attempt: of(run, "run_attempt"),
    workflowDatabaseId: of(run, "workflow_id"),
    name: of(run, "name"),
    url: of(run, "html_url"),
    headSha: of(run, "head_sha"),
    headBranch: of(run, "head_branch"),
    event: of(run, "event"),
    status: of(run, "status"),
    conclusion: of(run, "conclusion"),
  }));
};

const passed = (conclusion: Schema.Json) =>
  conclusion === "success" || conclusion === "skipped" || conclusion === "neutral";

// The verdict on ALL, the runs as {databaseId, attempt, workflowDatabaseId,
// event, status, conclusion, …}: the latest run of each workflow and event decides.
const verdictOf = (all: ReadonlyArray<JsonObject>, pr: boolean): Ci => {
  // group_by([.workflowDatabaseId, .event]) | map(max_by([.databaseId, .attempt])): of equals, the last.
  const latest: Array<JsonObject> = [];
  let last: Schema.Json | undefined;
  for (const run of sortBy(all, (r) => [of(r, "workflowDatabaseId"), of(r, "event")])) {
    const key = [of(run, "workflowDatabaseId"), of(run, "event")];
    const top = latest.at(-1);
    if (last !== undefined && top !== undefined && jqEqual(key, last)) {
      const order = (r: JsonObject) => [of(r, "databaseId"), of(r, "attempt")];
      if (jqCompare(order(run), order(top)) >= 0) {
        latest[latest.length - 1] = run;
      }
    } else {
      latest.push(run);
    }
    last = key;
  }
  const runs = latest.map((run) => ({ name: of(run, "name"), conclusion: of(run, "conclusion"), url: of(run, "url") }));
  const done = (run: JsonObject) => of(run, "status") === "completed";
  if (latest.length === 0) {
    return {
      status: "pending",
      runs: [],
      note: `no CI run for it yet: is the branch pushed to origin${pr ? ", with its PR open" : ""}?`,
    };
  }
  if (latest.some((run) => done(run) && !passed(of(run, "conclusion")))) {
    return { status: "failed", runs };
  }
  if (latest.every(done) && latest.some((run) => of(run, "conclusion") === "success")) {
    return { status: "ready", runs };
  }
  if (latest.every(done)) {
    return { status: "failed", runs };
  }
  return { status: "pending", runs, note: "CI still running" };
};

// The ci.yml runs among the latest RUNS, by its workflow id in gh workflow list's answer WORKFLOWS:
// none unless it is a list, as a list given as an object is not read.
const ciYmlOf = (workflows: Json, runs: ReadonlyArray<JsonObject>) => {
  if (!Array.isArray(workflows)) {
    return undefined;
  }
  const ids: Array<Schema.Json> = [];
  for (const one of workflows as ReadonlyArray<Schema.Json>) {
    const path = field(one, "path");
    if (path === undefined) {
      return undefined;
    }
    if (path === ".github/workflows/ci.yml" && isJsonObject(one)) {
      ids.push(of(one, "id"));
    }
  }
  return runs.filter(
    (run) => of(run, "event") === "push" && ids.some((id) => jqEqual(of(run, "workflowDatabaseId"), id)),
  );
};

// A ready CI is ready only once the latest ci.yml run of exactly SHA on BRANCH in RUNS passed.
const withCiYml = (ci: Ci, runs: Json, sha: string, branch: string): Ci => {
  const none = ciWith(ci, "pending", "gh run list --workflow ci.yml printed no list of runs");
  if (!Array.isArray(runs)) {
    return none;
  }
  const mine: Array<JsonObject> = [];
  for (const one of runs as ReadonlyArray<Schema.Json>) {
    const head = field(one, "headSha");
    if (head === undefined) {
      return none;
    }
    if (head === sha && isJsonObject(one) && of(one, "headBranch") === branch) {
      mine.push(one);
    }
  }
  const run = sortBy(mine, (r) => [of(r, "databaseId"), of(r, "attempt")]).at(-1);
  if (run === undefined) {
    return ciWith(ci, "pending", "no ci.yml run for it yet: is it pushed to origin?");
  }
  if (of(run, "status") !== "completed") {
    return ciWith(ci, "pending", "ci.yml still running");
  }
  return of(run, "conclusion") === "success" ? ci : ciWith(ci, "failed");
};

// gh's UTF-8 text, a leading BOM kept: jq skips one, a note keeps it.
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
const strict = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true });
// gh's bytes for a note, as $(...) keeps them: NULs dropped.
const decoded = (latin1: string) => utf8.decode(Buffer.from(latin1, "latin1")).replaceAll("\0", "");
// gh's bytes to parse, or none where they are not UTF-8, as jq replaces bad
// bytes otherwise than a decoder does, or hold a NUL, which no JSON holds raw
// and $(...) would drop: a guess at either could change the verdict.
const whole = (latin1: string) => {
  if (latin1.includes("\0")) {
    return undefined;
  }
  try {
    return strict.decode(Buffer.from(latin1, "latin1"));
  } catch {
    return undefined;
  }
};

// $(cd ROOT && timeout 60 gh ARGS </dev/null): what gh printed on stdout and on
// stderr, each read to its end as $(...) reads it, so a helper gh leaves
// writing is read whole, and its status. The minute bounds them all: past it,
// gh's group is killed, and the status is 124 with what was read by then.
// 128 + a signal that ended gh. text is stdout to parse: none where it is not
// UTF-8 or holds a NUL. quiet: gh wrote nothing at all on stderr, not even a NUL.
const gh = (root: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const ran = yield* (yield* Proc)
      .run("gh", args, {
        cwd: root,
        env: yield* childEnv,
        timeout: 60_000,
        killGroup: true,
        keepOutputOnSignal: true,
        keepOutputOnTimeout: true,
        stdoutEncoding: "latin1",
        stderrEncoding: "latin1",
      })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "gh: command not found" })));
    return {
      code: ran.exitCode,
      out: decoded(ran.stdout),
      err: decoded(ran.stderr),
      text: whole(ran.stdout),
      quiet: ran.stderr === "",
    };
  });
// What bash's 2>&1 read of a failed gh said, for a note: both streams, stdout first.
const said = (ran: { out: string; err: string }) => captured(ran.out + ran.err).replaceAll("\n", " ");
// The list gh printed, or none. bash read gh's stderr into the same pipe: any
// on a zero exit may have changed what bash read, so the answer is none.
// One JSON document, or none: undecodable bytes, a NUL, a stream of several,
// or a document nested past what the reader's stack holds.
const readOf = (ran: { text: string | undefined }) =>
  ran.text === undefined ? Effect.undefined : jsonRead(captured(ran.text));
const listOf = (ran: { quiet: boolean; text: string | undefined }) => (ran.quiet ? readOf(ran) : Effect.undefined);

// Whether each item of LIST (jq's .[]) holds KEYS as jq would compare them: a
// number there must be written as a whole number a double holds, and no value
// there may be a list or an object, which jq compares by its literals and its
// keys' order. The verdict groups and orders runs by them.
type Read = NonNullable<Effect.Success<ReturnType<typeof jsonRead>>>;
const exact = (read: Read, list: Json, keys: ReadonlyArray<string>) =>
  (each(list) ?? []).every((item) =>
    keys.every((key) => {
      const value = field(item, key);
      return !read.inexact(item, key) && !Array.isArray(value) && !isJsonObject(value);
    }),
  );
// A poll with no verdict: gh's answer has an id that cannot be compared exactly.
const inexact = (what: string) => `gh ${what} gave an id that is a list, an object or an inexact number`;

// The runs of SHA on BRANCH among the latest 100 of the GitHub
// repo REPO ([host/]owner/name, or ROOT's), all of them, or none: see latestOf.
// A note instead where an answer gh gave cannot be read whole (gh past its
// minute, or anything but one JSON document), read in jq's order (its runs or
// suites an object, not a list) or compared as jq compares it: that poll has
// no verdict, as the filtered search could pass a run it shows red.
export const landLatest = (root: string, sha: string, branch: string, repo: string) =>
  Effect.gen(function* () {
    let slug = repo === "" ? "{owner}/{repo}" : repo;
    const host: Array<string> = [];
    if (/\/.*\//s.test(repo)) {
      host.push("--hostname", repo.slice(0, repo.indexOf("/")));
      slug = repo.slice(repo.indexOf("/") + 1);
    }
    const answers: Array<Read> = [];
    for (const [path, list, keys] of [
      ["actions/runs?per_page=100", "workflow_runs", ["id", "run_attempt", "workflow_id", "check_suite_id"]],
      [`commits/${sha}/check-suites?per_page=100`, "check_suites", ["id"]],
    ] as const) {
      const ran = yield* gh(root, ["api", ...host, `repos/${slug}/${path}`]);
      if (ran.code === 124) {
        return { note: "gh api did not answer within a minute" };
      }
      if (ran.code !== 0) {
        return undefined;
      }
      const read = yield* readOf(ran);
      if (read === undefined) {
        return { note: "gh api's answer could not be read whole" };
      }
      // jq's .[] takes an object's values in the order written, JS integer-like
      // keys first, and latestOf and the verdict keep the last of equals.
      if (isJsonObject(field(read.value, list))) {
        return { note: `gh api gave ${list} as an object, not a list` };
      }
      if (!exact(read, field(read.value, list), keys)) {
        return { note: inexact("api") };
      }
      answers.push(read);
    }
    const [r, s] = answers;
    return r === undefined || s === undefined ? undefined : latestOf(r.value, s.value, sha, branch);
  });

const NO_LIST: Ci = { status: "pending", runs: [], note: "gh run list printed no list of runs" };
const RUN_LIMIT = 50;
const CUT_SHORT = `the run list may be cut short at ${RUN_LIMIT} runs`;

type CiMode = "push" | "pr" | "full";

// The push runs of BRANCH at SHA, and with PR its pull_request runs
// too, read from REPO (host/owner/name) or ROOT's: ready, failed or pending. With
// FULL, ready only once ci.yml passed on exactly SHA and BRANCH too. The runs are
// latest's when it has them all, else GitHub's filtered run search's, one list
// per event, as gh run list takes one --event.
export const landCi = (root: string, sha: string, branch: string, repo: string, mode: CiMode) =>
  Effect.gen(function* () {
    const pin = repo === "" ? [] : ["--repo", repo];
    const events = mode === "pr" ? ["push", "pull_request"] : ["push"];
    const found = yield* landLatest(root, sha, branch, repo);
    if (found !== undefined && "note" in found) {
      return { status: "pending", runs: [], note: found.note } satisfies Ci;
    }
    let all: Array<JsonObject> = [];
    if (found !== undefined) {
      all = found.filter((run) => events.some((on) => of(run, "event") === on));
    } else {
      for (const on of events) {
        const ran = yield* gh(root, [
          "run",
          "list",
          ...pin,
          "--commit",
          sha,
          "--branch",
          branch,
          "--event",
          on,
          "--json",
          "databaseId,attempt,workflowDatabaseId,name,status,conclusion,url",
          "--limit",
          String(RUN_LIMIT),
        ]);
        if (ran.code !== 0) {
          return { status: "pending", runs: [], note: `gh run list failed: ${said(ran)}` } satisfies Ci;
        }
        const read = yield* listOf(ran);
        const list = read?.value;
        if (read === undefined || !Array.isArray(list)) {
          return NO_LIST;
        }
        // A full page can hide another workflow. Check each event before combining runs.
        if (list.length >= RUN_LIMIT) {
          return { status: "pending", runs: [], note: CUT_SHORT } satisfies Ci;
        }
        if (!exact(read, list, ["databaseId", "attempt", "workflowDatabaseId"])) {
          return { status: "pending", runs: [], note: inexact("run list") } satisfies Ci;
        }
        // map(.event = $on): null becomes {event}, anything else but an object is jq's error.
        for (const one of list as ReadonlyArray<Schema.Json>) {
          if (one !== null && !isJsonObject(one)) {
            return NO_LIST;
          }
          all.push(Object.fromEntries([...Object.entries(one ?? {}), ["event", on]]));
        }
      }
    }
    const ci = verdictOf(all, mode === "pr");
    if (mode !== "full" || ci.status !== "ready") {
      return ci;
    }
    // By the workflow's file, not its name: another workflow called CI is not it.
    if (found !== undefined) {
      const ran = yield* gh(root, ["workflow", "list", ...pin, "--json", "id,path", "--limit", "1000"]);
      if (ran.code !== 0) {
        return ciWith(ci, "pending", `gh workflow list failed: ${said(ran)}`);
      }
      const workflows = yield* listOf(ran);
      if (workflows !== undefined && !exact(workflows, workflows.value, ["id"])) {
        return ciWith(ci, "pending", inexact("workflow list"));
      }
      return withCiYml(ci, workflows === undefined ? undefined : ciYmlOf(workflows.value, found), sha, branch);
    }
    const ran = yield* gh(root, [
      "run",
      "list",
      ...pin,
      "--workflow",
      "ci.yml",
      "--commit",
      sha,
      "--branch",
      branch,
      "--event",
      "push",
      "--json",
      "databaseId,attempt,headSha,headBranch,status,conclusion",
      "--limit",
      String(RUN_LIMIT),
    ]);
    if (ran.code !== 0) {
      return ciWith(ci, "pending", `gh run list --workflow ci.yml failed: ${said(ran)}`);
    }
    const runs = yield* listOf(ran);
    if (Array.isArray(runs?.value) && runs.value.length >= RUN_LIMIT) {
      return ciWith(ci, "pending", CUT_SHORT);
    }
    if (runs !== undefined && !exact(runs, runs.value, ["databaseId", "attempt"])) {
      return ciWith(ci, "pending", inexact("run list --workflow ci.yml"));
    }
    return withCiYml(ci, runs?.value, sha, branch);
  });

// What the card's worker knows of CI.
export interface Gate {
  readonly passed: number;
  readonly total: number;
  readonly state: "green" | "failed" | "pending";
  readonly why?: string;
}
const pendingGate = (why: string): Gate => ({ passed: 0, total: 0, state: "pending", why });
const NO_GATE = pendingGate("gh run list printed no list of runs");

// The required workflows IDS ({path, id} each) and their push runs
// of SHA on BRANCH in the GitHub repo GITHUB: green when each one's latest run
// passed; failed once any is completed otherwise; else pending. A list as long
// as its limit (BERCAIL_LAND_RUN_LIMIT, 100) may be cut short, so it is never
// green. The runs are landLatest's when it has them all, else GitHub's
// filtered run search's; pending, with landLatest's note, when either answer
// could not be read whole. gh runs from /, the worker's folder.
export const landGate = (
  github: string,
  sha: string,
  branch: string,
  workflows: ReadonlyArray<{ readonly path: string; readonly id: number }>,
) =>
  Effect.gen(function* () {
    const limitText = (yield* variable("BERCAIL_LAND_RUN_LIMIT")) ?? "100";
    const found = yield* landLatest("/", sha, branch, github);
    if (found !== undefined && "note" in found) {
      return pendingGate(found.note);
    }
    let all: ReadonlyArray<Schema.Json>;
    let limit: Schema.Json | undefined;
    if (found !== undefined) {
      // All of them, so never cut short.
      all = found.filter((run) => of(run, "event") === "push");
      limit = 101;
    } else {
      const ran = yield* gh("/", [
        "run",
        "list",
        "--repo",
        github,
        "--commit",
        sha,
        "--branch",
        branch,
        "--event",
        "push",
        "--json",
        "databaseId,workflowDatabaseId,headBranch,headSha,attempt,status,conclusion",
        "--limit",
        limitText,
      ]);
      if (ran.code !== 0) {
        return pendingGate(`gh run list failed: ${said(ran)}`);
      }
      const read = yield* listOf(ran);
      if (read === undefined || !Array.isArray(read.value)) {
        return NO_GATE;
      }
      if (!exact(read, read.value, ["databaseId", "attempt", "workflowDatabaseId"])) {
        return pendingGate(inexact("run list"));
      }
      all = read.value as ReadonlyArray<Schema.Json>;
      // jq's --argjson limit: a limit that is no JSON number fails it.
      limit = yield* jsonOf(limitText);
    }
    if (typeof limit !== "number") {
      return NO_GATE;
    }
    const total = workflows.length;
    let passed = 0;
    const failed: Array<string> = [];
    const missing: Array<string> = [];
    const waiting: Array<string> = [];
    for (const { path, id } of workflows) {
      const mine: Array<JsonObject> = [];
      for (const run of all) {
        if (run !== null && !isJsonObject(run)) {
          return NO_GATE;
        }
        if (
          run !== null &&
          jqEqual(of(run, "workflowDatabaseId"), id) &&
          of(run, "headSha") === sha &&
          of(run, "headBranch") === branch
        ) {
          mine.push(run);
        }
      }
      const latest = sortBy(mine, (r) => [of(r, "databaseId"), of(r, "attempt")]).at(-1);
      if (!latest) {
        missing.push(`${path} has no run`);
      } else if (latest.status !== "completed") {
        waiting.push(`${path} is ${tostring(of(latest, "status"))}`);
      } else if (latest.conclusion !== "success") {
        failed.push(`${path} ${tostring(of(latest, "conclusion"))}`);
      } else {
        passed++;
      }
    }
    if (failed.length > 0) {
      return { passed, total, state: "failed", why: failed.join(", ") } satisfies Gate;
    }
    if (all.length >= limit) {
      return {
        passed,
        total,
        state: "pending",
        why: `the run list may be cut short at ${tostring(limit)} runs`,
      } satisfies Gate;
    }
    if (passed === total) {
      return { passed, total, state: "green" } satisfies Gate;
    }
    const why = [...missing, ...waiting].join(", ");
    return { passed, total, state: "pending", why } satisfies Gate;
  });

// The facts an event is written from: no desk-authored text but the
// handoff's issue and title.
interface EventFacts {
  readonly at: string;
  readonly sha: string;
  readonly branch: string;
  readonly ci: Ci;
  readonly minutes: string;
  readonly ref: string;
  readonly root: string;
  readonly main: string;
  readonly trunk: string;
  readonly moved: string;
  readonly desk: { readonly issue: Schema.Json; readonly issue_title: Schema.Json };
  // A stack's jobs at or under the commit that the trunk lacks.
  readonly jobs?: ReadonlyArray<Schema.Json> | undefined;
}

// Shep can derive the default CI branch from the desk and head. For a custom
// land ref, name the branch CI ran on so the inbox can check land.delete.
const eventOf = (f: EventFacts): JsonObject => {
  const repo = posix.basename(f.main);
  const short = chars(f.sha, 12);
  const runs = f.ci.runs;
  const bad = runs
    .filter((run) => !jqEqual(field(run, "conclusion") ?? null, "success"))
    .map(
      (run) =>
        `${tostring(field(run, "name") ?? null)} ${tostring(or(field(run, "conclusion"), "unfinished") ?? null)}`,
    )
    .join(", ");
  const landed = f.ci.landed;
  const result =
    f.ci.status === "ready"
      ? { status: "landed-green", text: "CI passed" }
      : f.ci.status === "failed"
        ? { status: "landed-red", text: `CI failed (${bad})` }
        : { status: "landed-timeout", text: `No CI result after ${f.minutes} minutes` };
  const status = landed ? result.status : f.ci.status === "ready" && f.moved !== f.sha ? "moved" : f.ci.status;
  const landRef = f.ref !== f.branch && f.ref !== f.trunk && f.ref.startsWith("bercail-land/");
  // A ready CI has a note only where there was none to wait for.
  const verdict = f.ci.note ?? "CI passed";
  const text =
    status === "ready" && f.jobs?.length === 0
      ? `${f.branch} at ${short} in ${repo} is already on ${f.trunk}: only delete its CI ref.`
      : status === "moved" && f.jobs !== undefined
        ? `${verdict} on ${f.branch} at ${short} in ${repo}, but ${f.trunk} has moved on to ${chars(f.moved, 12)}. Do not land it: the jobs left go into a new stack on that, with new commits.`
        : status === "ready"
          ? `${f.branch} at ${short} in ${repo} is ready to land: ${verdict}. Land that commit the way the repo policy says (straight to main: git push origin ${f.sha}:${f.trunk})${landRef ? ", then delete its CI ref." : "."}`
          : status === "moved"
            ? `${verdict} on ${f.branch} at ${short} in ${repo}, but the branch has moved on to ${chars(f.moved, 12)}. Do not land it: the new commits need review and their own bercail land.`
            : status === "failed"
              ? `CI did not pass on ${f.branch} at ${short} in ${repo} (${bad}). Do not land it: ${f.jobs === undefined ? "the desk fixes it" : "the change that broke it goes back to its desk"}.`
              : `No CI result for ${f.branch} at ${short} in ${repo} after ${f.minutes} minutes (${tostring(or(f.ci.note, "CI still running") ?? null)}). Do not land it yet.`;
  return {
    source: "bercail",
    schema: "bercail.land/v1",
    kind: "land",
    sink: "shep",
    at: f.at,
    event_id: `land:${f.sha}:${f.at}`,
    land: {
      status,
      head: f.sha,
      branch: f.branch,
      runs: f.ci.runs,
      ...(status === "ready" && landRef
        ? {
            ...(f.ref === `bercail-land/${f.branch}/${f.sha}` ? null : { ci_branch: f.ref }),
            delete: { dir: f.main, ref: `refs/heads/${f.ref}`, old: f.sha },
          }
        : null),
      ...(f.jobs === undefined ? null : { jobs: f.jobs }),
    },
    space: { repo, checkout_path: f.root },
    desk: { issue: f.desk.issue, issue_title: f.desk.issue_title },
    text: landed ? `${f.branch} at ${short} in ${repo} landed on ${landed}. ${result.text}.` : text,
  };
};

// Where the record of the stack with the top commit TOP is: written once, never edited.
export const stackRecord = (top: string) =>
  Effect.map(Paths, (paths) => paths.join(paths.bstackState ?? paths.state, "shep", "land-stacks", `${top}.json`));

// The jobs of the stack TOP up to its commit SHA, bottom first, as recorded.
const stackJobs = (top: string, sha: string) =>
  Effect.gen(function* () {
    const file = yield* stackRecord(top);
    const text = yield* FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(Effect.orElseSucceed(() => ""));
    const jobs = each(field(yield* jsonOf(text), "jobs")) ?? [];
    const at = jobs.findIndex((job) => field(job, "commit") === sha);
    return at < 0 ? yield* stop(`${file} does not record ${sha}; no wait started`) : jobs.slice(0, at + 1);
  });

// Which of JOBS the trunk lacks, and its tip when SHA neither goes on top of it nor is on
// it: the trunk on origin now, or as last fetched when origin does not answer.
const stackLeft = (root: string, sha: string, trunk: string, jobs: ReadonlyArray<Schema.Json>) =>
  Effect.gen(function* () {
    const read = yield* gitOut(["-C", root, "ls-remote", "origin", `refs/heads/${trunk}`], { timeout: 60_000 });
    const now = read.out.split("\t")[0] ?? "";
    if (now !== "") {
      // Its commits, in case another checkout pushed them; no ref here moves.
      yield* git(["-C", root, "fetch", "-q", "--no-write-fetch-head", "--refmap=", "origin", now], {
        timeout: 60_000,
      });
    }
    const holds = (top: string, commit: string) =>
      gitOk(["-C", root, "merge-base", "--is-ancestor", commit, top], { quiet: true });
    const [ref = "HEAD"] = yield* trunkRefs(root);
    const tip = now === "" ? (yield* gitOut(["-C", root, "rev-parse", ref])).out : now;
    const left: Array<Schema.Json> = [];
    for (const job of jobs) {
      if (!(yield* holds(tip, String(field(job, "commit"))))) {
        left.push(job);
      }
    }
    const goes = (yield* holds(sha, tip)) || (yield* holds(tip, sha));
    return { moved: goes ? sha : tip, jobs: left };
  });

// The facts read from ROOT, then the event.
export const landEvent = (
  root: string,
  sha: string,
  branch: string,
  ci: Ci,
  minutes: string,
  ref: string,
  stack?: ReadonlyArray<Schema.Json>,
) =>
  Effect.gen(function* () {
    const main = (yield* mainCheckout(root)) ?? root;
    // The desk's last handoff record's issue and title.
    const handoff = stack === undefined ? yield* handoffFor(root) : null;
    const desk = {
      issue: or(field(handoff, "issue"), null) ?? null,
      issue_title: or(field(handoff, "issue_title"), null) ?? null,
    };
    const trunk = yield* trunkOf(root);
    const { moved, jobs } =
      stack === undefined
        ? {
            moved: (yield* gitOut(["-C", root, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).out,
            jobs: undefined,
          }
        : yield* stackLeft(root, sha, trunk, stack);
    const at = yield* isoNow;
    return eventOf({ at, sha, branch, ci, minutes, ref, root, main, trunk, moved, desk, jobs });
  });

// The event's LINE whole into Shep's inbox (a private temp file,
// then a rename), named after its ID as tr -c 'A-Za-z0-9._-' '_' named it, jq -r's line break included.
const enqueue = (line: string, id: Schema.Json) =>
  Effect.gen(function* () {
    const paths = yield* Paths;
    // Shep's state folder and its inbox, as written.
    const state = paths.join(paths.bstackState ?? paths.state, "shep");
    const inbox = paths.join(state, "inbox");
    const fs = yield* FileSystem.FileSystem;
    const there = yield* fs.stat(inbox).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
    if (!there) {
      return yield* stop(`no Shep inbox in ${state}: start Shep once; the event was: ${line}`);
    }
    const name = `${fileSafe(`${tostring(id)}\n`)}.json`;
    yield* writeWhole(inbox, ".event.", `${inbox}/${name}`, `${line}\n`).pipe(
      Effect.uninterruptible,
      Effect.catch((error) =>
        stop(
          `could not write the land event into ${inbox} (${messageOf(error.cause ?? error)}); the event was: ${line}`,
        ),
      ),
    );
  });

// The owner and name in a github.com remote URL.
const GITHUB =
  /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/;
// A card's pinned push does not update origin/TRUNK here. SHA is its own merge
// base with the remote trunk even when another push has since advanced it.
// Return its repo, "" for a branch wait, or undefined when the comparison failed.
const onTrunk = (root: string, sha: string, trunk: string) =>
  Effect.gen(function* () {
    const remote = yield* gitOut(["-C", root, "remote", "get-url", "--push", "--all", "origin"], { quiet: true });
    const [, owner, name] = GITHUB.exec(remote.out) ?? [];
    if (!remote.ok || !owner || !name) {
      return "";
    }
    const ran = yield* gh(root, [
      "api",
      "--hostname",
      "github.com",
      `repos/${owner}/${name}/compare/${sha}...${encodeURIComponent(trunk)}?per_page=1`,
    ]);
    const comparison = ran.code === 0 ? yield* readOf(ran) : undefined;
    const base = field(field(comparison?.value, "merge_base_commit"), "sha");
    const repo = `github.com/${owner}/${name}`;
    if (typeof base === "string" && /^[0-9a-f]{40}$/.test(base)) {
      return base === sha ? repo : "";
    }
    // An Actions-only token cannot compare private commits. Ask Git instead,
    // but only if origin reads from the same repo it pushes to.
    const fetch = yield* gitOut(["-C", root, "remote", "get-url", "origin"], { quiet: true });
    const [, user, project] = GITHUB.exec(fetch.out) ?? [];
    if (!fetch.ok || user !== owner || project !== name) {
      return undefined;
    }
    const ref = `refs/heads/${trunk}`;
    const opts = { quiet: true, timeout: 60_000, env: { GIT_GRAFT_FILE: "", GIT_NO_REPLACE_OBJECTS: "1" } };
    const read = yield* gitOut(["-C", root, "ls-remote", "origin", ref], opts);
    // Origin answered that it has no such branch, so SHA is not on it.
    if (read.ok && read.out === "") {
      return "";
    }
    const [tip, head] = read.out.split("\t");
    if (!read.ok || head !== ref || !tip || !/^[0-9a-f]{40}$/.test(tip)) {
      return undefined;
    }
    if (!(yield* gitOk(["-C", root, "cat-file", "-e", tip], opts))) {
      const flags = ["--no-tags", "--no-write-fetch-head", "--refmap=", "--no-recurse-submodules"];
      yield* git(["-C", root, "fetch", ...flags, "origin", tip], opts);
    }
    const held = yield* git(["-C", root, "merge-base", "--is-ancestor", sha, tip], opts);
    if (held.exitCode !== 1) {
      return held.exitCode === 0 ? repo : undefined;
    }
    // A shallow boundary can hide the commit, never prove the trunk lacks it.
    const shallow = yield* gitOut(["-C", root, "rev-parse", "--is-shallow-repository"], opts);
    return shallow.ok && shallow.out === "false" ? "" : undefined;
  });

// The trunk's latest commits, each with the checks and statuses of any app: CI outside GitHub Actions shows here.
const CHECKS =
  "query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){target{... on Commit{history(first:20){nodes{statusCheckRollup{state}}}}}}}}";

const wait = (why?: string) => ({ none: false, why }) as const;

// Whether the repo of the landed commit SHA has no CI at all, so land has no result to wait for.
// none: every place CI could show was read, and none has any. Otherwise land
// waits, with why where the commit SHA has no workflow but CI could not be ruled out:
// what cannot be read is never a no.
export const noCi = (root: string, sha: string, trunk: string) =>
  Effect.gen(function* () {
    const listed = yield* git(["-C", root, "ls-tree", "-z", "--name-only", sha, ".github/workflows/"], { quiet: true });
    if (listed.exitCode !== 0) {
      return wait("git could not list the commit's workflows");
    }
    if (listed.stdout.split("\0").some((path) => /\.ya?ml$/.test(path))) {
      return wait();
    }
    const remote = yield* git(["-C", root, "remote", "get-url", "--push", "--all", "origin"], { quiet: true });
    // Exit 2 is no origin at all, so nowhere to ask.
    if (remote.exitCode === 2) {
      return wait();
    }
    const [, owner, name] = GITHUB.exec(captured(remote.stdout)) ?? [];
    if (remote.exitCode !== 0 || owner === undefined || name === undefined) {
      return wait("origin does not push to one github.com repo");
    }
    // The main checkout's policy, never the desk's. A warning may be of a required_ci it could not take.
    const policy = yield* policyJson((yield* mainCheckout(root)) ?? root);
    if ("error" in policy || policy.warnings.length > 0) {
      return wait("the repo's policy could not be read whole: see bercail policy show");
    }
    const required = policy.json.policy.required_ci;
    if (!Array.isArray(required) || required.length > 0 || policy.json.untrusted.includes("required_ci")) {
      return wait("the repo's policy names required_ci");
    }
    const ask = (...args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const ran = yield* gh(root, ["api", "--hostname", "github.com", ...args]);
        return ran.code === 0
          ? { value: (yield* readOf(ran))?.value }
          : { failed: `gh api exited ${ran.code}: ${said(ran)}` };
      });
    const workflows = yield* ask(`repos/${owner}/${name}/actions/workflows`);
    if ("failed" in workflows) {
      return wait(workflows.failed);
    }
    const total = field(workflows.value, "total_count");
    if (total !== 0) {
      return wait(
        typeof total === "number"
          ? `GitHub lists ${total} workflow(s) for ${owner}/${name}`
          : "gh api's list of workflows could not be read",
      );
    }
    const history = yield* ask(
      "graphql",
      "-f",
      `query=${CHECKS}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-f",
      `ref=refs/heads/${trunk}`,
    );
    if ("failed" in history) {
      return wait(history.failed);
    }
    const nodes = ["data", "repository", "ref", "target", "history", "nodes"].reduce<Json>(
      (value, key) => field(value, key),
      history.value,
    );
    // GraphQL can answer in part, its errors beside the data.
    if (
      field(history.value, "errors") !== null ||
      !Array.isArray(nodes) ||
      nodes.length === 0 ||
      !nodes.every((n) => isJsonObject(n) && "statusCheckRollup" in n)
    ) {
      return wait(`the checks on ${trunk} could not be read from GitHub`);
    }
    return nodes.every((n: Schema.JsonObject) => n.statusCheckRollup === null)
      ? ({ none: true } as const)
      : wait(`commits on ${trunk} have checks or statuses on GitHub`);
  });

// The land event of SHA on BRANCH in a repo with no CI (noCi): ready, with no wait and no CI ref.
export const landUnchecked = (root: string, sha: string, branch: string) =>
  Effect.gen(function* () {
    const ci: Ci = { status: "ready", runs: [], note: "no CI to wait for" };
    const event = yield* landEvent(root, sha, branch, ci, "0", branch);
    yield* enqueue(compact(event), event.event_id ?? null);
  });

// GNU sleep's one operand, in milliseconds: strtod's decimal number (leading
// space, a sign, an exponent) of seconds, or with an s, m, h or d after it; not
// below zero, and no leading -, which sleep reads as an option. None for
// anything else, as for strtod's hex and inf, which sleep takes but no wait needs.
export const interval = (text: string) => {
  const m = /^(?!-)[ \t\n\v\f\r]*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)([smhd]?)$/.exec(text);
  const ms = m ? Number(m[1]) * ({ "": 1, s: 1, m: 60, h: 3600, d: 86_400 }[m[2] ?? ""] ?? 1) * 1000 : Number.NaN;
  return ms >= 0 && Number.isFinite(ms) ? ms : undefined;
};

// Poll SHA's CI until it is ready or failed, or the time is up
// (timeout); then one event. A ready commit the branch has moved past is
// moved, never ready. With FULL, where landFull says so and only there:
// ci.yml's run on SHA's land ref, bercail-land/FULL/SHA, read from bercail's
// GitHub repo. Otherwise the push runs on DESK, the branch land committed on
// (HEAD, for a wait started by hand), and its pull_request runs too where the
// policy does not integrate straight to the trunk. Once GitHub shows SHA on
// origin's trunk, only its push runs there count. With NAMED, SHA's CI on
// origin's NAMED instead; the branch stays the desk's, for the event and the
// moved check. BERCAIL_LAND_POLL seconds between polls, BERCAIL_LAND_TIMEOUT
// in all. A Ctrl-C ends it with 130 and no event. With TOP, SHA is a commit of that stack.
export const landWait = (sha: string, dir: string, full: string, named: string, desk: string, top = "") =>
  Effect.gen(function* () {
    const stack = top === "" ? undefined : yield* stackJobs(top, sha);
    const poll = (yield* variable("BERCAIL_LAND_POLL")) ?? "30";
    const limitText = (yield* variable("BERCAIL_LAND_TIMEOUT")) ?? "7200";
    // bash read it as an arithmetic expression; a whole number of seconds is all it was ever meant to be.
    if (!/^(0|[1-9]\d*)$/.test(limitText)) {
      return yield* stop(`BERCAIL_LAND_TIMEOUT=${limitText} is not a whole number of seconds; no wait started`);
    }
    const limit = Number(limitText);
    const root = yield* descRoot(dir);
    const backend = yield* gitBackend(root);
    if (backend === 130) {
      return yield* new ExitWith({ code: 130 });
    }
    const gated = yield* landFull(root, backend);
    if (gated.rc === 2) {
      return yield* stop(`${gated.why}; no wait started`);
    }
    let branch = desk;
    let ref: string;
    let repo = "";
    let mode: CiMode;
    if (gated.rc === 0) {
      if (full === "") {
        return yield* stop(
          `${root} lands on its CI run on a land ref: wait with --full <branch>, as bercail land ${root} starts it`,
        );
      }
      branch = full;
      mode = "full";
      ref = `bercail-land/${full}/${sha}`;
      repo = UPSTREAM.replace(/^https:\/\//, "");
    } else {
      if (full !== "") {
        return yield* stop(
          `--full is for bercail's own repo landing straight to its trunk on gh, and ${root} is not that`,
        );
      }
      if (branch === "") {
        const head = yield* gitOut(["-C", root, "symbolic-ref", "--quiet", "--short", "HEAD"], { quiet: true });
        if (!head.ok) {
          return yield* stop(`${root} is on no branch: the wait reads the CI of the branch land committed on`);
        }
        branch = head.out;
      }
      ref = branch;
      mode = styleOf(yield* policyAt(root)) === "pr" ? "pr" : "push";
    }
    if (named !== "") {
      const why = ciBad(named, gated.rc === 0, yield* trunkOf(root), backend);
      if (why !== "") {
        return yield* stop(`${why}; no wait started`);
      }
      ref = named;
    }
    const seconds = Effect.map(Clock.currentTimeMillis, (ms) => Math.floor(ms / 1000));
    const start = yield* seconds;
    const trunk = backend === "gh" && full === "" && named === "" && !stack ? yield* trunkOf(root) : "";
    let landedRepo: string | undefined = "";
    let ci: Ci;
    while (true) {
      if (trunk !== "" && !landedRepo) {
        landedRepo = yield* onTrunk(root, sha, trunk);
      }
      ci =
        landedRepo === undefined
          ? { status: "pending", runs: [], note: `could not compare the commit with ${trunk} on GitHub` }
          : landedRepo !== ""
            ? yield* landCi(root, sha, trunk, landedRepo, "push")
            : yield* landCi(root, sha, ref, repo, mode);
      if (ci.status !== "pending" || !((yield* seconds) - start < limit)) {
        break;
      }
      const ms = interval(poll);
      if (ms === undefined) {
        return yield* stop(`BERCAIL_LAND_POLL=${poll} is not a number of seconds; no event was written`);
      }
      yield* Effect.sleep(ms);
    }
    if (ci.status === "pending") {
      ci = ciWith(ci, "timeout");
    }
    if (landedRepo) {
      ci = { ...ci, landed: trunk };
    }
    const event = yield* landEvent(root, sha, branch, ci, String(Math.trunc((limit + 59) / 60)), ref, stack);
    // Its text before the verdict is said: no verdict is said of an event that cannot be written.
    const line = compact(event);
    yield* say(`CI on ${chars(sha, 12)}: ${jqRaw(field(event.land ?? null, "status"))}\n`);
    yield* enqueue(line, event.event_id ?? null);
  });
