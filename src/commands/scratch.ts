// lib/scratch.sh still runs scratch and holds the sweep lock.
import { writeFileSync } from "node:fs";
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Processes } from "../platform/capabilities.ts";
import { eachOld, ended, recordSweep, removeOld, size, writer } from "../scratch.ts";
import { ExitWith, Failed, failAs, usage } from "./failed.ts";

// Prints one pid a line. Bash removes only a folder whose pid it reads here,
// so a check that fails, or never ran, keeps them all.
const endedCommand = Command.make(
  "ended",
  {
    root: Argument.String("root"),
    caller: Argument.Int("caller-pid"),
    pid: Argument.String("pid").pipe(Argument.optional),
  },
  ({ root, caller, pid }) =>
    Effect.gen(function* () {
      // Node decoded argv: a root that is not UTF-8 would read as another folder's name.
      if (root.includes("�")) {
        yield* Console.error(`error: the scratch root's path is not UTF-8, so its folders stay: ${root}`);
        return yield* new Failed();
      }
      const pids = yield* ended(root, caller, Option.getOrUndefined(pid)).pipe(
        failAs(`error: cannot tell which scratch folders under ${root} have ended`),
      );
      yield* Effect.forEach(pids, (one) => Console.log(one));
    }),
);

// Keep incomplete UTF-8 in entry names and Bash's silent SIGPIPE exit.
const line = (bytes: Buffer) =>
  Effect.try({
    try: () => writeFileSync(1, bytes),
    catch: (e) => new ExitWith({ code: e instanceof Error && "code" in e && e.code === "EPIPE" ? 141 : 1 }),
  });

const oldCommand = Command.make(
  "old",
  {
    root: Argument.String("root"),
    days: Argument.Int("days"),
    dry: Flag.Boolean("dry-run").pipe(Flag.withoutNegation, Flag.withDefault(false)),
    parent: Flag.Int("parent").pipe(Flag.withDefault(0)),
    lock: Flag.String("lock").pipe(Flag.optional),
    started: Flag.Int("started-fd").pipe(Flag.optional),
  },
  ({ root, days, dry, parent, lock, started }) =>
    Effect.gen(function* () {
      if (days < 1 || days > 3650 || (!dry && parent <= 0)) {
        return yield* usage("error: expected 1 to 3650 days and --dry-run or --parent PID");
      }
      if (Option.isSome(started)) {
        yield* Effect.sync(() => writeFileSync(started.value, "1"));
      }
      const write = writer(parent, Option.getOrUndefined(lock));
      let count = 0;
      const scan = Effect.gen(function* () {
        if (root.includes("\uFFFD")) {
          return yield* Console.error(`error: the temp dir's path is not UTF-8, so its entries stay: ${root}`);
        }
        const held = yield* (yield* Processes).held.pipe(
          failAs("error: cannot tell what processes hold, so the temp dir's entries stay"),
        );
        yield* eachOld(root, days, held, (path, checkRoot) =>
          Effect.gen(function* () {
            if (dry) {
              yield* line(Buffer.from(`would remove ${path} (${yield* size(path)})\n`, "latin1"));
            } else {
              if (!(yield* removeOld(path, checkRoot, write))) {
                return;
              }
              yield* line(Buffer.concat([Buffer.from("→ removed "), Buffer.from(`${path}\n`, "latin1")]));
            }
            count++;
          }),
        );
      });
      // A failed look stops the scan but still reports what went before it.
      yield* scan.pipe(
        Effect.catchTags({
          Failed: () => Effect.void,
          LookFailed: (e) =>
            Console.error(`error: cannot tell which of the temp dir's entries may go, so the rest stay: ${e.message}`),
        }),
      );
      const total = `${count} entries from ${root} older than ${days} days\n`;
      if (dry) {
        return yield* line(Buffer.from(`would remove ${total}`));
      }
      if (count > 0) {
        yield* line(Buffer.from(`→ removed ${total}`));
      }
      yield* write(() => recordSweep(root, days, count));
    }),
);

export const scratchCommand = Command.make("scratch").pipe(
  Command.withDescription("Check leased folders and sweep old temp entries"),
  Command.withSubcommands([endedCommand, oldCommand]),
);
