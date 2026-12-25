// The deps routine's query, run = "deps" (docs/routines.md#the-deps-routine): the
// dependency tracker's open GitHub issues, read with gh issue list only, each
// with the beads issues that link it.
//
// A source that fails fails the run: a run that left its findings out would
// drop their hashes, and the next one would send them again as new.
import { Effect, Schema } from "effect";
import { byBytes, compact, jsonOf, nullable } from "./json.ts";
import { UPSTREAM } from "./land.ts";
import { Proc } from "./platform/capabilities.ts";
import { originUrl } from "./repo.ts";
import { failed, out } from "./routineList.ts";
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
const depsIssues = Effect.gen(function* () {
  const filter = ["--repo", GITHUB, "--label", "deps", "--state", "open", "--limit", "500"];
  const args = ["issue", "list", ...filter, "--json", "number,title,labels,url"];
  const { exitCode, stdout } = yield* (yield* Proc).run("gh", args, { stderrFd: 2 });
  return exitCode === 0 ? stdout : "";
}).pipe(
  Effect.flatMap(jsonOf),
  Effect.flatMap(Schema.decodeUnknownEffect(Issues)),
  Effect.mapError(() =>
    failed(`gh did not list the open deps issues of ${GITHUB} (gh issue list --repo ${GITHUB} --label deps)`),
  ),
);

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
  yield* out(findings.join(""));
});
