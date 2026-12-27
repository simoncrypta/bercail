// The deps routine's query, run = "deps" (docs/routines.md#the-deps-routine): the
// dependency tracker's open GitHub issues with the beads issues that link each,
// and the nightly full CI run on master.
//
// A source that fails fails the run: a run that left its findings out would
// drop their hashes, and the next one would send them again as new.
import { Effect, Schema } from "effect";
import { byBytes, compact, jsonOf, nullable } from "./json.ts";
import { UPSTREAM } from "./land.ts";
import { Proc } from "./platform/capabilities.ts";
import { originUrl } from "./repo.ts";
import { failed, out } from "./routineList.ts";
import { now } from "./routineRun.ts";
import { bd, directory, stateDir } from "./shep/context.ts";
import { repoList } from "./shep/sources.ts";

const GITHUB = UPSTREAM.replace("https://github.com/", "");
const ORIGINS = new Set([UPSTREAM, `git@github.com:${GITHUB}`, `ssh://git@github.com/${GITHUB}`]);

const Issues = Schema.Array(
  Schema.Struct({
    number: Schema.Number,
    title: Schema.String,
    url: Schema.String,
    labels: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
);
const Beads = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    title: nullable(Schema.String),
    status: nullable(Schema.String),
    description: nullable(Schema.String),
    external_ref: nullable(Schema.String),
  }),
);
type Issue = (typeof Issues.Type)[number];
type Bead = (typeof Beads.Type)[number];

// The person's bercail checkout: the one of Shep's repos whose origin is
// bercail's GitHub repo. Two would each hold their own beads, so a finding
// could not say which one links it.
const bercailCheckout = Effect.gen(function* () {
  const found: Array<string> = [];
  for (const { path } of yield* repoList()) {
    const url = ((yield* originUrl(path)) ?? "").replace(/\/$/, "").replace(/\.git$/, "");
    if (ORIGINS.has(url)) {
      found.push(path);
    }
  }
  const [checkout] = found;
  if (checkout === undefined) {
    return yield* failed(
      `no bercail checkout among Shep's repos (bercail shep repos); add its path to ${yield* stateDir}/repos`,
    );
  }
  if (found.length > 1) {
    return yield* failed(
      `Shep knows ${found.length} bercail checkouts (${found.join(" ")}); retire all but one, so its beads say which deps issues have a job`,
    );
  }
  if (!(yield* directory(`${checkout}/.beads`))) {
    return yield* failed(`${checkout} has no beads, so no issue there can name a deps issue`);
  }
  return checkout;
});

// gh's stderr goes to the query's own.
const gh = <S extends Schema.Decoder<unknown>>(args: ReadonlyArray<string>, schema: S, what: string) =>
  Effect.gen(function* () {
    const { exitCode, stdout } = yield* (yield* Proc).run("gh", args, { stderrFd: 2 });
    return exitCode === 0 ? stdout : "";
  }).pipe(
    Effect.flatMap(jsonOf),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(() => failed(`gh did not list ${what} (gh ${args.join(" ")})`)),
  );

const filter = ["--repo", GITHUB, "--label", "deps", "--state", "open", "--limit", "500"];
const depsIssues = gh(
  ["issue", "list", ...filter, "--json", "number,title,labels,url"],
  Issues,
  `the open deps issues of ${GITHUB}`,
);

const Runs = Schema.Array(
  Schema.Struct({
    databaseId: Schema.Int.check(Schema.isGreaterThan(0)),
    attempt: Schema.Int.check(Schema.isGreaterThan(0)),
    status: Schema.NonEmptyString,
    conclusion: Schema.NullOr(Schema.String),
    createdAt: Schema.DateFromString,
    headSha: Schema.NonEmptyString,
    url: Schema.NonEmptyString,
  }).check(Schema.makeFilter((run) => (run.status === "completed") === Boolean(run.conclusion))),
);
const Attempt = Schema.Struct({
  conclusion: Schema.NonEmptyString,
  jobs: Schema.Array(Schema.Struct({ name: Schema.NonEmptyString, conclusion: Schema.NonEmptyString })),
});
const red = (conclusion: string | null) => conclusion === "failure" || conclusion === "timed_out";

// A rerun keeps its ID. Look behind a pending or cancelled attempt before
// falling back to an older night, or that older failure can look new again.
const lastFailure = (runs: typeof Runs.Type) =>
  Effect.gen(function* () {
    for (const run of runs) {
      if (run.conclusion === "success") {
        return;
      }
      const from = red(run.conclusion) ? run.attempt : run.attempt - 1;
      for (let n = from; n > 0; n--) {
        const view = ["run", "view", String(run.databaseId), "--attempt", String(n), "--repo", GITHUB];
        const { conclusion, jobs } = yield* gh(
          [...view, "--json", "conclusion,jobs"],
          Attempt,
          `the jobs for ${run.url}`,
        );
        if (conclusion === "success") {
          return;
        }
        if (red(conclusion)) {
          return { run, jobs };
        }
      }
    }
  });

const nightly = (repo: string) =>
  Effect.gen(function* () {
    const list = ["run", "list", "--repo", GITHUB, "--workflow", "ci.yml", "--branch", "master", "--event", "schedule"];
    const runs = yield* gh(
      [...list, "--limit", "7", "--json", "databaseId,attempt,status,conclusion,createdAt,headSha,url"],
      Runs,
      "the nightly CI runs",
    );
    const [latest] = runs;
    if (!latest) {
      return yield* failed(`no scheduled runs of ci.yml on master; check gh ${list.join(" ")}`);
    }
    const findings = [];
    const failure = yield* lastFailure(runs);
    if (failure) {
      const { databaseId, headSha, url } = failure.run;
      const names = failure.jobs
        .filter((job) => red(job.conclusion))
        .map((job) => job.name)
        .sort(byBytes);
      const key = `ci:nightly:${databaseId}`;
      const title = "Nightly CI failed on master";
      const detail = `${url}; commit ${headSha}; failed jobs: ${names.join(", ") || "none listed"}`;
      findings.push(`${compact({ key, title, detail, repo })}\n`);
    }
    const stale = (yield* now) - latest.createdAt.getTime() / 1000 > 36 * 3600;
    if (stale || (latest.conclusion !== "success" && !red(latest.conclusion))) {
      const key = "ci:nightly:status";
      const status = latest.conclusion || "pending";
      const title = stale ? "No nightly CI run on master in 36 hours" : `Nightly CI on master: ${status}`;
      const detail = `${latest.url}; ${latest.createdAt.toISOString()}; ${status}`;
      findings.push(`${compact({ key, title, detail, repo })}\n`);
    }
    return findings;
  });

// A beads issue links a deps issue when its external ref is gh-<number> or the
// URL, or its title or description holds the URL not followed by a digit:
// issues/7 is not issues/72. A bare #71 or "tuicr 0.30.0" in prose does not:
// the issue that planned this routine reads so too.
const links =
  ({ number, url }: Issue) =>
  ({ title, description, external_ref }: Bead) =>
    external_ref === `gh-${number}` ||
    external_ref === url ||
    `${title ?? ""}\n${description ?? ""}`
      .split(url)
      .slice(1)
      .some((rest) => !/^[0-9]/.test(rest));

export const routineDeps = Effect.gen(function* () {
  const repo = yield* bercailCheckout;
  const issues = yield* depsIssues;
  // Nobody waits on a routine: bd gets 10 seconds, well past the 3 or more a
  // call takes under load.
  const beads = yield* bd(["list", "--all", "--json", "--limit", "0"], repo, 10).pipe(
    Effect.flatMap(jsonOf),
    Effect.flatMap(Schema.decodeUnknownEffect(Beads)),
    Effect.mapError(() => failed(`bd did not list the issues in ${repo}`)),
  );

  // One finding per deps:<name> label, the newest issue's when two have it.
  const newest = new Map<string, Issue>();
  for (const issue of issues) {
    for (const { name } of issue.labels) {
      if (name.startsWith("deps:") && issue.number >= (newest.get(name)?.number ?? 0)) {
        newest.set(name, issue);
      }
    }
  }
  const findings = [...newest]
    .sort(([a], [b]) => byBytes(a, b))
    .map(([key, issue]) => {
      const { title, url } = issue;
      // The open ones first.
      const linked = beads
        .filter(links(issue))
        .map(({ id, status }) => ({ id, closed: status === "closed" }))
        .sort((a, b) => Number(a.closed) - Number(b.closed));
      const named = linked.map(({ id, closed }) => `${id} (${closed ? "closed" : "open"})`).join(", ");
      const detail = [
        url,
        // The title's last word. The tracker's own failing issue has no version.
        ...(key === "deps:tracker" ? [] : [`version ${title.split(" ").at(-1)}`]),
        named === "" ? "no beads issue links it" : `linked by ${named}`,
      ].join("; ");
      return `${compact({ key, title, detail, repo, ...(named !== "" && { issue: linked[0].id }) })}\n`;
    });
  findings.push(...(yield* nightly(repo)));
  yield* out(findings.join(""));
});
