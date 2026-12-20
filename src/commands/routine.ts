// bercail routine list, show, pause, resume, ask, enable and disable
// (lib/routine.sh's, before the port): the routines and their state
// (src/routineList.ts, src/routineShow.ts, src/routineWrite.ts), and a routine's entry in
// config.toml, put in or taken out in one edit through config set's
// (editConfigFile). The Bash runner also sends query output to the internal
// findings command. Both callers pass arguments after --.
import { Console, Effect, FileSystem, Stdio, Stream } from "effect";
import { Argument, Command } from "effect/cli";
import type { ConfigChange } from "../platform/configEdit.ts";
import { editConfig } from "../platform/configEdit.ts";
import { records } from "../platform/toml.ts";
import { routineFindings } from "../routineFindings.ts";
import { routineList } from "../routineList.ts";
import { routineFinish, routineFlush, routineSkip } from "../routineFinish.ts";
import { routineShow } from "../routineShow.ts";
import { routineAsk, routinePause } from "../routineWrite.ts";
import { NAME, ROUTINE_BUILTINS, routineEntries, routineLabel } from "../routines.ts";
import { die, editConfigFile, flags } from "./config.ts";
import { Failed, usage as usageError } from "./failed.ts";

const usage = usageError(
  "error: usage: bercail routine list [--json] | show <name> [--run <id>] | run <name> [--dry-run] | pause <name> | resume <name> | enable <name> [--at <when>] [--dry-run] | disable <name> [--dry-run] | ask <name> [<request>] (else on stdin) | tick | loop | start",
);

// The schedule docs/routines.md gives each built-in, which enable sets when it is given none.
const BUILTIN_AT = new Map([
  ["cleanup", "07:30"],
  ["deps", "08:00"],
  ["entire-dispatch", "08:00"],
  ["mistakes", "Mon 08:00"],
  ["rules", "12:30"],
]);
const BUILTIN_EVERY = new Map([
  ["issues", "4h"],
  ["night", "1h"],
]);

// jq's truthiness: a key that is there and not false (routineEntries reads false as null).
const given = (v: unknown) => v !== null && v !== undefined;

const entryOf = (text: string, name: string) => routineEntries(records(text)).find((entry) => entry.name === name);

// Each change in turn, stopping at the first error.
const apply = (text: string, file: string, changes: ReadonlyArray<ConfigChange>) =>
  changes.reduce<ReturnType<typeof editConfig>>(
    (edit, change) => ("error" in edit ? edit : editConfig(edit.text, file, change)),
    { text },
  );

const words = Argument.String("word").pipe(Argument.variadic());

// enable NAME [--at WHEN]: a built-in runs itself unless it runs something
// already. --at replaces its schedule, every too; with none, it keeps its own or
// takes the built-in's.
const enable = Command.make("enable", { words }, ({ words }) =>
  Effect.gen(function* () {
    const parsed = flags(words);
    const [name, at, when] = parsed?.args ?? [];
    const withAt = parsed?.args.length === 3 && at === "--at" && when !== "";
    if (!parsed || name === undefined || (parsed.args.length !== 1 && !withAt)) {
      return yield* usage;
    }
    const section = `routine.${routineLabel(name)}`;
    const set = (key: string, value: string): ConfigChange => ({ op: "set", section, key, value });
    yield* editConfigFile(parsed, `[${section}]`, (text, file) => {
      const entry = entryOf(text, name);
      const changes: Array<ConfigChange> = [];
      if (!given(entry?.run) && !given(entry?.command)) {
        if (!ROUTINE_BUILTINS.includes(name)) {
          return {
            error: `no built-in ${name} (lib/routine/<name>.sh); declare [routine.${name}] with its command by hand (docs/routines.md)`,
          };
        }
        changes.push(set("run", name));
      }
      if (withAt && when !== undefined) {
        changes.push({ op: "unset", section, key: "every" }, set("at", when));
      } else if (!given(entry?.at) && !given(entry?.every)) {
        const every = BUILTIN_EVERY.get(name);
        changes.push(every === undefined ? set("at", BUILTIN_AT.get(name) ?? "") : set("every", every));
      }
      const edit = apply(text, file, changes);
      const errors = "text" in edit ? (entryOf(edit.text, name)?.errors ?? []) : [];
      // Without the line breaks that end them, as bash's $( ) read them.
      const said = errors.join("; ").replace(/\n+$/, "");
      return errors.length > 0 ? { error: `routine ${routineLabel(name)}: ${said}` } : edit;
    });
  }),
).pipe(Command.withDescription("Declare a built-in routine in config.toml: <name> [--at <when>] [--dry-run]"));

// disable NAME: take its entry out; its state stays, so enable brings it back
// where it was. Your own command lives only in the entry, so that one stays, as
// does an issues routine's own source command.
const disable = Command.make("disable", { words }, ({ words }) =>
  Effect.gen(function* () {
    const parsed = flags(words);
    const [name] = parsed?.args ?? [];
    if (!parsed || name === undefined || parsed.args.length !== 1) {
      return yield* usage;
    }
    const section = `routine.${routineLabel(name)}`;
    yield* editConfigFile(parsed, `[${section}]`, (text, file) => {
      const entry = entryOf(text, name);
      if (given(entry?.command) || given(entry?.source_command)) {
        return {
          error: `routine ${routineLabel(name)} runs your own command, which only its entry holds; bercail routine pause ${name} stops it, or remove [routine.${name}] by hand`,
        };
      }
      const keys = ["run", "at", "every", "repo", "hours", "review_budget_mode", "label", "source"];
      return apply(
        text,
        file,
        keys.map((key) => ({ op: "unset", section, key })),
      );
    });
  }),
).pipe(Command.withDescription("Take a routine's entry out of config.toml: <name> [--dry-run]"));

// list [--json]: as text, or as data for the Routines panel.
const list = Command.make("list", { words }, ({ words }) =>
  Effect.gen(function* () {
    if (words.length > 1 || (words.length === 1 && words[0] !== "--json")) {
      return yield* usage;
    }
    yield* routineList(words.length === 1).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message)));
  }),
).pipe(Command.withDescription("Each routine's schedule, next due, last run and pause: [--json]"));

// show NAME [--run ID]: its last runs, or what one run found.
const show = Command.make("show", { words }, ({ words }) =>
  Effect.gen(function* () {
    const [name, flag, run] = words;
    if (name === undefined || !(words.length === 1 || (words.length === 3 && flag === "--run"))) {
      return yield* usage;
    }
    yield* routineShow(name, run ?? "").pipe(Effect.catchTag("RoutineListError", (error) => die(error.message)));
  }),
).pipe(Command.withDescription("A routine's last runs, or what one found: <name> [--run <id>]"));

// pause NAME and resume NAME: its paused flag in state.json.
const pausing = (verb: "pause" | "resume") =>
  Command.make(verb, { words }, ({ words }) =>
    Effect.gen(function* () {
      const [name] = words;
      if (name === undefined || words.length !== 1) {
        return yield* usage;
      }
      yield* routinePause(name, verb === "pause").pipe(
        Effect.catchTag("RoutineListError", (error) => die(error.message)),
      );
    }),
  ).pipe(
    Command.withDescription(
      verb === "pause" ? "Stop a routine's scheduled runs: <name>" : "Let a paused routine run again: <name>",
    ),
  );

// ask NAME [REQUEST]: the person's request about it, else on stdin, to Shep.
const ask = Command.make("ask", { words }, ({ words }) =>
  Effect.gen(function* () {
    const [name, text] = words;
    if (name === undefined || words.length > 2) {
      return yield* usage;
    }
    yield* routineAsk(name, text).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message)));
  }),
).pipe(Command.withDescription("Ask Shep to change a routine: <name> [<request>] (else on stdin)"));

// finish CTX FINDINGS ERROR DRY, skip NAME DRY ID START REASON DUE MESSAGE and
// flush NAME: routine_run's end and skips, and the tick's flush, each under
// the routine's state.lock (src/routineFinish.ts). Status 1 as Bash's was.
const finish = Command.make("finish", { words }, ({ words }) =>
  Effect.gen(function* () {
    const [ctx, findingsFile, error, dry] = words;
    if (
      ctx === undefined ||
      findingsFile === undefined ||
      error === undefined ||
      (dry !== "0" && dry !== "1") ||
      words.length !== 4
    ) {
      return yield* usage;
    }
    const ok = yield* routineFinish(ctx, findingsFile, error, dry === "1").pipe(
      Effect.catchTag("RoutineListError", (failure) => die(failure.message)),
    );
    if (!ok) {
      return yield* new Failed();
    }
  }),
);

const skip = Command.make("skip", { words }, ({ words }) =>
  Effect.gen(function* () {
    const [name, dry, id, start, reason, due, message] = words;
    if (
      name === undefined ||
      !NAME.test(name) ||
      (dry !== "0" && dry !== "1") ||
      id === undefined ||
      reason === undefined ||
      message === undefined ||
      !/^[0-9]{1,12}$/.test(start ?? "") ||
      !/^[0-9]{1,12}$/.test(due ?? "") ||
      words.length !== 7
    ) {
      return yield* usage;
    }
    if (!(yield* routineSkip(name, dry === "1", id, Number(start), reason, Number(due), message))) {
      return yield* new Failed();
    }
  }),
);

const flush = Command.make("flush", { words }, ({ words }) =>
  Effect.gen(function* () {
    const [name] = words;
    if (name === undefined || !NAME.test(name) || words.length !== 1) {
      return yield* usage;
    }
    const ok = yield* routineFlush(name).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message)));
    if (!ok) {
      return yield* new Failed();
    }
  }),
);

// Only a validation error goes to stderr: the runner records it as bad output.
const findings = Command.make("findings", { file: Argument.String("file") }, ({ file }) =>
  Effect.gen(function* () {
    // jsonOf handles a BOM per line, after the check for a blank line.
    const bytes = yield* FileSystem.FileSystem.use((fs) => fs.readFile(file));
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    const rows = yield* routineFindings(text).pipe(Effect.tapError((message) => Console.error(message)));
    const stdio = yield* Stdio.Stdio;
    yield* Stream.make(`${JSON.stringify(rows)}\n`).pipe(Stream.run(stdio.stdout({ endOnDone: false })));
  }).pipe(Effect.mapError(() => new Failed())),
);

export const routineCommand = Command.make("routine", {}, () => usage).pipe(
  Command.withDescription("bercail's routines: list, show, pause, resume, ask, enable and disable"),
  Command.withSubcommands([
    list,
    show,
    pausing("pause"),
    pausing("resume"),
    ask,
    enable,
    disable,
    findings,
    finish,
    skip,
    flush,
  ]),
);
