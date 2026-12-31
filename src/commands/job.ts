// bercail job: a trail job in an Entire repo (src/jobs/).
//
//   bercail job show trail:<n> [--repo DIR] [--json]   the trail and its comments
//   bercail job comment trail:<n> [--repo DIR]         add a comment, text on stdin
//   bercail job list [--repo DIR] [--json]             the repo's open trails, with their records
//   bercail job id trail:<n> [--repo DIR]              the trail's Entire id and URL, for a question
//   bercail job merge trail:<n> [--change R/N] [--repo DIR]   merge its change; complete once none is open
//   bercail job supersede trail:<n> --with trail:<m>|<commit> [--repo DIR]   record where the work landed
import { resolve } from "node:path";
import { Console, Effect, Option, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { entireExtension } from "../entireExtension.ts";
import { mergeJob, supersedeJob } from "../jobs/merge.ts";
import { addComment } from "../jobs/records.ts";
import { job, list, listText, showText } from "../jobs/show.ts";
import { JobError, mainOf, ownTrail, trailNumber, trailShow } from "../jobs/trails.ts";
import { readRunLog } from "../piLog.ts";
import { failAs, usage } from "./failed.ts";

const repoFlag = Flag.String("repo").pipe(Flag.optional, Flag.withDescription("the trail's repo (default: here)"));
const jsonFlag = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("print JSON"));
const idArgument = Argument.String("trail").pipe(Argument.withDescription("trail:<n>"));

// The repo's main checkout, from --repo or here.
const repoOf = (repo: Option.Option<string>) => {
  const dir = Option.getOrElse(repo, () => process.cwd());
  return mainOf(resolve(dir)).pipe(
    Effect.mapError(() => new JobError({ message: `${dir} is not a git checkout; pass the trail's repo with --repo` })),
  );
};

// The checks every op on one trail runs first: the repo, then the id.
export const forTrail = (repo: Option.Option<string>, id: string) =>
  Effect.gen(function* () {
    const main = yield* repoOf(repo);
    yield* trailNumber(id);
    return main;
  });

const report = failAs("bercail job");

const show = Command.make("show", { id: idArgument, repo: repoFlag, json: jsonFlag }, ({ id, repo, json }) =>
  Effect.gen(function* () {
    const value = yield* job(yield* forTrail(repo, id), id);
    yield* Console.log(json ? JSON.stringify(value) : yield* showText(value));
  }).pipe(report),
).pipe(Command.withDescription("The trail and its comments"));

// job comment, and desk answer's note on a trail: TEXT is read once the trail is the repo's.
export const commentTrail = <E, R>(repo: Option.Option<string>, id: string, text: Effect.Effect<string, E, R>) =>
  Effect.gen(function* () {
    const main = yield* forTrail(repo, id);
    // The trail must be this repo's: a comment never points at a trail that is not.
    yield* ownTrail(main, id);
    yield* addComment(main, id, yield* text);
    return main;
  });

const comment = Command.make("comment", { id: idArgument, repo: repoFlag }, ({ id, repo }) =>
  Effect.gen(function* () {
    const stdin = Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin)));
    const main = yield* commentTrail(repo, id, stdin);
    yield* Console.log(`commented on ${id} (on this machine; bercail job show ${id} --repo ${main})`);
  }).pipe(report),
).pipe(Command.withDescription("Save a comment on this machine only, text on stdin"));

const listCommand = Command.make("list", { repo: repoFlag, json: jsonFlag }, ({ repo, json }) =>
  Effect.gen(function* () {
    const trails = yield* list(yield* repoOf(repo));
    yield* Console.log(json ? JSON.stringify(trails) : listText(trails));
  }).pipe(report),
).pipe(Command.withDescription("The repo's open trails, with their records"));

// Who the trail is, project-wide: a question binds to its Entire id, and
// links its page, whichever repo of the project it is scoped to.
// --json is taken, as it always was; the answer is JSON either way.
const id = Command.make("id", { id: idArgument, repo: repoFlag, json: jsonFlag }, ({ id, repo }) =>
  Effect.gen(function* () {
    const trail = yield* trailShow(yield* forTrail(repo, id), id);
    yield* Console.log(JSON.stringify({ id, trail_id: trail.id, url: trail.url }));
  }).pipe(report),
).pipe(Command.withDescription("The trail's Entire id and URL, for a question"));

const merge = Command.make(
  "merge",
  {
    id: idArgument,
    repo: repoFlag,
    change: Flag.String("change").pipe(Flag.optional, Flag.withDescription("the change to merge, REPO/N")),
  },
  ({ id, repo, change }) =>
    Effect.gen(function* () {
      yield* Console.log(
        yield* mergeJob(
          yield* forTrail(repo, id),
          id,
          Option.getOrElse(change, () => ""),
        ),
      );
    }).pipe(report),
).pipe(Command.withDescription("Shep merges the change and cleans up a finished desk where policy allows"));

const supersede = Command.make(
  "supersede",
  {
    id: idArgument,
    repo: repoFlag,
    by: Flag.String("with").pipe(Flag.withDescription("where its work landed: trail:<m> or a commit")),
  },
  ({ id, repo, by }) =>
    Effect.gen(function* () {
      yield* Console.log(yield* supersedeJob(yield* forTrail(repo, id), id, by));
    }).pipe(report),
).pipe(Command.withDescription("Record where the work landed. Close only a trail with no changes."));

// Private, for the handoff scripts: what FILE, the log of a headless Pi run, says of it.
const log = Command.make("log", { file: Argument.String("file") }, ({ file }) =>
  readRunLog(file).pipe(
    Effect.flatMap((run) => Console.log(JSON.stringify(run))),
    report,
  ),
).pipe(Command.unlisted);

// Private, for the launchers still in Bash: Entire's extension for a Pi that starts in DIR, or nothing.
const extension = Command.make(
  "entire-extension",
  { dir: Argument.String("dir"), agent: Argument.String("agent-dir").pipe(Argument.optional) },
  ({ dir, agent }) =>
    entireExtension(dir, Option.getOrUndefined(agent)).pipe(
      Effect.flatMap((file) => (file === undefined ? Effect.void : Console.log(file))),
    ),
).pipe(Command.unlisted);

const USAGE =
  "usage: bercail job show trail:<n> [--repo DIR] [--json] | comment trail:<n> [--repo DIR] (text on stdin) | list [--repo DIR] [--json] | id trail:<n> [--repo DIR] | merge trail:<n> [--change REPO/N] [--repo DIR] | supersede trail:<n> --with trail:<m>|COMMIT [--repo DIR]";

// No op is a usage error, once the folder is known to be a checkout.
export const jobCommand = Command.make("job", {}, () =>
  repoOf(Option.none()).pipe(report, Effect.andThen(usage(`bercail job: ${USAGE}`))),
).pipe(
  Command.withDescription("A trail job in an Entire repo"),
  Command.withSubcommands([show, comment, listCommand, id, merge, supersede, log, extension]),
);
