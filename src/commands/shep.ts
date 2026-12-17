// bercail shep task, runtime and outcomes: the parts of Shep in TypeScript.
import { resolve } from "node:path";
import { Console, Effect, Option, Stdio, Stream } from "effect";
import { Command, Flag } from "effect/cli";
import { DispatchError } from "../dispatch/host.ts";
import { taskCommand } from "../dispatch/ready.ts";
import { parseJson } from "../json.ts";
import { outcomes as outcomesOf, outcomesText } from "../outcomes.ts";
import { reported } from "../reasons.ts";
import { runtimeOfInstall } from "../runtime.ts";
import { failAs } from "./failed.ts";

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
      Flag.withDescription("check everything, write nothing and start no desk"),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const text = yield* Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin)));
      const answer = yield* taskCommand(yield* parseJson(text), flags);
      yield* Console.log(JSON.stringify(answer));
    }).pipe(reported("dispatch_refused")),
).pipe(Command.withDescription("Start a task's first desk, or queue a follow-up to its desk (JSON on stdin)"));

// No op is a usage error.
const task = Command.make("task", {}, () =>
  Effect.fail(new DispatchError({ message: "usage: bercail shep task dispatch (JSON on stdin)" })).pipe(
    failAs("bercail shep task"),
  ),
).pipe(Command.withDescription("Dispatch to desks"), Command.withSubcommands([dispatch]));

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

export const shepCommand = Command.make("shep").pipe(
  Command.withDescription("Shep's commands in TypeScript"),
  Command.withSubcommands([task, runtime, outcomes]),
);
