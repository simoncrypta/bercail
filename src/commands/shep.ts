// Shep's compiled commands.
import { resolve } from "node:path";
import { Console, Effect, Option, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { taskCommand } from "../dispatch/ready.ts";
import { compact, parseJson } from "../json.ts";
import { outcomes as outcomesOf, outcomesText } from "../outcomes.ts";
import { reported } from "../reasons.ts";
import { runtimeOfInstall } from "../runtime.ts";
import { shepChats } from "../shep/chats.ts";
import { shepDiagram } from "../shep/diagram.ts";
import { stalePis, staleReport } from "../shep/staleCode.ts";
import { shepStatus } from "../shep/status.ts";
import { failAs, usage } from "./failed.ts";
import { contextCommand } from "./shepContext.ts";

// JSON on stdin; the answer on stdout, as one JSON line, or a refusal's error
// document on stderr.
const dispatch = Command.make(
  "dispatch",
  {
    waitReady: Flag.Boolean("wait-ready").pipe(
      Flag.withDefault(false),
      Flag.withDescription("once a new desk starts, wait for its Pi and queue the message there"),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("dispatch's checks, then would-start or would-queue, and nothing created or recorded"),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const text = yield* Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin)));
      const answer = yield* taskCommand(yield* parseJson(text), flags);
      yield* Console.log(JSON.stringify(answer));
    }).pipe(reported("dispatch_refused")),
).pipe(
  Command.withShortDescription("Start a task's first desk, or queue a follow-up to its desk (JSON on stdin)"),
  Command.withDescription(
    `Send JSON on stdin: repo, requestId, message and either issue (beads ID) with target
(task:ID, pr:N or GitHub PR URL), or a trail:N as issue or target. Retry with the same requestId and payload.
After an interruption the same dispatch can reclaim its lock once the last writer exits.
A dry run cannot reclaim it. Never delete a lock to force a retry.
For a first dispatch, give branch and optionally model (PROVIDER/MODEL[:thinking]).
To start on unmerged work, give stackReason and stackedOn. For a trail, list exactly the trails it
still waits on, e.g. ["trail:12","trail:15"]. For beads, name one parent as ["task:ID"].
A follow-up reaches the desk on its next turn. Give kind: rebase, ci, review, decision or scope.
Switch a live desk with desk model. A new desk can take over a gone owner's checkout.
For a closed or complete trail, send only a follow-up to its live desk. Set successor to an open,
incomplete trail:N in the same repo.
If a bare desk outlives its space and blocks a retry, next tells you how to end it.
For a first desk, read each Decided before: reference from --dry-run,
then list them in "decisionsRead":["Q1083@1","app-2"].`,
  ),
);

// No op is a usage error.
const task = Command.make("task", {}, () =>
  usage("bercail shep task: usage: bercail shep task dispatch (JSON on stdin)"),
).pipe(Command.withDescription("Dispatch to desks"), Command.withSubcommands([dispatch]));

const diagram = Command.make("diagram", {}, () => shepDiagram).pipe(
  Command.withDescription("Filter click and link statements from a Mermaid diagram on stdin"),
);

const status = Command.make("status", {}, () => shepStatus).pipe(
  Command.withDescription("Shep's inbox, delivery receipts, routine loop and background workers"),
);

const chats = Command.make("chats", { id: Argument.String("SESSION:ENTRY").pipe(Argument.optional) }, ({ id }) =>
  shepChats(Option.getOrUndefined(id)).pipe(
    Effect.flatMap((text) => Console.log(text)),
    failAs("bercail shep chats"),
  ),
).pipe(Command.withDescription("List local conversations newest first, or print one by ID without resuming it"));

const runtime = Command.make("runtime", {}, () =>
  Effect.gen(function* () {
    yield* Console.log(JSON.stringify(yield* runtimeOfInstall));
  }),
).pipe(Command.withDescription("What source, install and running desks bercail has, read-only"));

const outcomes = Command.make(
  "outcomes",
  {
    repo: Flag.String("repo").pipe(Flag.optional, Flag.withDescription("the jobs' repo (default: here)")),
    limit: Flag.Int("limit").pipe(Flag.withDefault(20), Flag.withDescription("how many recently closed jobs")),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("print JSON")),
  },
  ({ repo, limit, json }) =>
    Effect.gen(function* () {
      const value = yield* outcomesOf(resolve(Option.getOrElse(repo, () => process.cwd())), limit);
      yield* Console.log(json ? JSON.stringify(value) : outcomesText(value));
    }).pipe(failAs("bercail shep outcomes")),
).pipe(
  Command.withDescription("Per recently closed job: its follow-ups, land results, card picks and mistakes, read-only"),
);

const staleCode = Command.make(
  "stale-code",
  {
    report: Flag.Boolean("report").pipe(
      Flag.withDefault(false),
      Flag.withDescription("print how to restart each, as bercail update does; nothing when there is none"),
    ),
  },
  ({ report }) =>
    (report ? staleReport : Effect.flatMap(stalePis, (rows) => Console.log(compact(rows)))).pipe(
      failAs("bercail shep stale-code"),
    ),
).pipe(Command.withDescription("The live Pis that may run older bercail code than is installed, read-only"));

export const shepCommand = Command.make("shep").pipe(
  Command.withDescription("Shep's commands in TypeScript"),
  Command.withSubcommands([status, chats, task, runtime, outcomes, diagram, staleCode, contextCommand]),
);
