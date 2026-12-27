// Bash starts a foreground run without Node and guards admission to the temp sweep.
import { readSync, writeFileSync } from "node:fs";
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Processes } from "../platform/capabilities.ts";
import { checkLease, eachOld, ended, recordSweep, removeEntry, size, sweepLease, writer } from "../scratch.ts";
import { ExitWith, Failed, failAs, usage } from "./failed.ts";

// Node decoded argv: a root that is not UTF-8 would read as another folder's name.
const checkRoot = (root: string) =>
  root.includes("�")
    ? Console.error(`error: the scratch root's path is not UTF-8, so its folders stay: ${root}`).pipe(
        Effect.andThen(Effect.fail(new Failed())),
      )
    : Effect.void;

const leasesCommand = Command.make(
  "leases",
  {
    root: Argument.String("root"),
    caller: Argument.Int("caller-pid"),
    dry: Flag.Boolean("dry-run").pipe(Flag.withoutNegation, Flag.withDefault(false)),
  },
  ({ root, caller, dry }) =>
    Effect.gen(function* () {
      yield* checkRoot(root);
      if (!root || caller !== process.ppid) {
        return yield* new Failed();
      }
      // The unlocked look only picks candidates.
      for (const pid of yield* ended(root, caller, undefined)) {
        if (caller !== process.ppid) {
          break;
        }
        if (yield* sweepLease(root, caller, pid, dry)) {
          // The wrapper acknowledges each printed line. EOF means it exited.
          const printed = yield* Effect.try({
            try: () => {
              writeFileSync(3, `${pid}\n`);
              return readSync(0, Buffer.alloc(1)) === 1;
            },
            catch: () => new Failed(),
          });
          if (!printed) {
            break;
          }
        }
      }
    }),
);

// Without the wrapper's lease descriptor this is a read-only query.
const endedCommand = Command.make(
  "ended",
  {
    root: Argument.String("root"),
    caller: Argument.Int("caller-pid"),
    pid: Argument.String("pid").pipe(Argument.optional),
    drop: Flag.Int("drop-fd").pipe(Flag.optional),
  },
  ({ root, caller, pid, drop }) =>
    Effect.gen(function* () {
      yield* checkRoot(root);
      const only = Option.getOrUndefined(pid);
      if (Option.isNone(drop)) {
        const pids = yield* ended(root, caller, only);
        return yield* Effect.forEach(pids, (one) => Console.log(one), { discard: true });
      }
      // Only the waiting wrapper can end its own run without a pid check.
      if (!root || only === undefined || !/^[0-9]+$/.test(only) || caller !== process.ppid || drop.value < 3) {
        return yield* new Failed();
      }
      const removed = yield* checkLease(root, caller, only, drop.value, "run").pipe(
        Effect.mapError(() => new Failed()),
      );
      if (removed) {
        yield* Console.log(only);
      }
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
              if (!(yield* removeEntry(Buffer.from(path, "latin1"), checkRoot, write))) {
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
  Command.withSubcommands([endedCommand, leasesCommand, oldCommand]),
);
