import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { heavy } from "../heavy.ts";
import { Which } from "../platform/capabilities.ts";
import { ExitWith } from "./failed.ts";

// It ran nothing: no slot in time, or no queue. Not 1, which the job can give:
// a statechart check's 1 is a broken rule.
const RAN_NOTHING = 75;

const say = (error: { readonly message: string }) => Console.error(`bercail heavy: ${error.message}`);

export const heavyCommand = Command.make(
  "heavy",
  {
    name: Flag.String("name").pipe(
      Flag.optional,
      Flag.withDescription("what the queue calls it (default: the program and its first argument)"),
    ),
    command: Argument.String("command").pipe(
      Argument.withDescription("the program and its arguments, after --"),
      Argument.atLeast(1),
    ),
  },
  ({ name, command: [program, ...args] }) =>
    Effect.gen(function* () {
      // Before the wait, not after it.
      if (Option.isNone(yield* (yield* Which).find(program))) {
        yield* say({ message: `${program}: command not found` });
        return yield* new ExitWith({ code: 127 });
      }
      const code = yield* heavy([program, ...args], Option.getOrUndefined(name)).pipe(
        Effect.catch((error) => say(error).pipe(Effect.andThen(new ExitWith({ code: RAN_NOTHING })))),
      );
      if (code !== 0) {
        return yield* new ExitWith({ code });
      }
    }),
).pipe(
  Command.withDescription(
    `heavy [--name WHAT] -- CMD queues work on this machine. [tests] slots defaults to 2.
With multiple slots, the last is for checkout lint and tests, traces or model checks estimated at 20s or less.
Estimates use test file weights or the same command's past run time. Unknown jobs wait in arrival order.
Leftover processes in the job's systemd scope end with it. heavy.jsonl records timings, not commands or paths.
Returns CMD's status, or 75 if the queue failed or the wait expired.`,
  ),
);
