// bercail routine: the routines, their schedule and their state. Enable and
// disable edit config.toml through config set's editConfigFile.
import { Effect, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import type { ConfigChange } from "../platform/configEdit.ts";
import { editConfig, visible } from "../platform/configEdit.ts";
import { text as configText } from "../platform/config.ts";
import { records } from "../platform/toml.ts";
import { routineDeps } from "../routineDeps.ts";
import { routineEntireDispatch } from "../routineEntireDispatch.ts";
import { routineIssues } from "../routineIssues.ts";
import { routineMistakes } from "../routineMistakes.ts";
import { routineModels } from "../routineModels.ts";
import { routineNight } from "../routineNight.ts";
import { routineRules } from "../routineRules.ts";
import { routineRun } from "../routineRun.ts";
import { routineBoard, routineList } from "../routineList.ts";
import { routineRestart, routineStart } from "../routineLoop.ts";
import { routineSchedule } from "../routineSchedule.ts";
import { routineShow } from "../routineShow.ts";
import { panelAsk, routinePause } from "../routineWrite.ts";
import { AT, NAME, ROUTINE_BUILTINS, routineEntries, routineLabel } from "../routines.ts";
import { editArg, editConfigFile, editFlags } from "./config.ts";
import { die, ExitWith, Failed, usage as usageError } from "./failed.ts";

const usage = usageError(
  "error: usage: bercail routine list [--json] | show <name> [--run <id>] | run <name> [--dry-run] | pause <name> | resume <name> | enable <name> [--at <when> [--command <json>]] [--dry-run] | disable <name> [--dry-run] | ask <name> [<request>] (else on stdin) | ask --setting <row> -- <request> | tick | loop | start",
);

// The launcher passes the pinned query folder and literal words after --.
// Only the scheduler can supply a slot; board, query and restart are private.
export const routineArgs = ([lib, verb, ...args]: ReadonlyArray<string>) => {
  switch (verb) {
    // Launchers before the edit commands moved here also use this entry.
    case "enable":
    case "disable":
      return ["routine", verb, ...args];
    case "list":
    case "show":
    case "pause":
    case "resume":
    case "ask":
      return ["routine", verb, "--", ...args];
    case "run":
      if (args.length === 1 || (args.length === 2 && args[1] === "--dry-run")) {
        return ["routine", verb, "--", lib, ...args];
      }
      break;
    case "tick":
    case "loop":
      return ["routine", verb, "--", lib, ...args];
    case "start":
      if (args.length === 0) {
        return ["routine", verb];
      }
  }
  return ["routine"];
};

// The schedule docs/routines.md gives each built-in, which enable sets when it is given none.
const BUILTIN_AT = new Map([
  ["cleanup", "07:30"],
  ["deps", "08:00"],
  ["entire-dispatch", "08:00"],
  ["mistakes", "Mon 08:00"],
  ["models", "Mon 08:00"],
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

const editArgs = {
  name: editArg("name").pipe(Argument.filter<string>(Boolean, () => "a routine name")),
  flags: editFlags,
};

const at = Flag.String("at").pipe(
  Flag.filter(
    (when) => AT.test(when) && !when.includes("\n"),
    () => "HH:MM or a day and HH:MM, e.g. Mon 08:00",
  ),
  Flag.withDefault(undefined),
  Flag.withDescription("Replace the schedule with a time such as 09:00 or 'Mon 08:00'"),
);

const argv = Flag.String("command").pipe(
  Flag.filter(visible, () => "a one-line JSON array"),
  Flag.withSchema(Schema.fromJsonString(Schema.Array(Schema.String))),
  Flag.filter(
    (args) => Boolean(args[0]) && args.every(visible),
    () => "a program and its arguments without control characters",
  ),
  Flag.withDefault(undefined),
  Flag.withDescription(
    'Add a new routine with --at and a one-line JSON array of strings, e.g. \'["check", "--json"]\'',
  ),
);

// Keep an existing schedule unless --at replaces it, even an interval.
const enable = Command.make("enable", { ...editArgs, at, argv }, ({ name, at: when, argv: args, flags }) =>
  Effect.gen(function* () {
    const section = `routine.${routineLabel(name)}`;
    if (args !== undefined) {
      if (!NAME.test(name) || !visible(name) || when === undefined) {
        return yield* usageError("bercail routine enable: --command needs a valid routine name and --at <when>");
      }
      return yield* editConfigFile({ ...flags, pinFile: true }, `[${section}]`, (text, file) =>
        apply(text, file, [
          { op: "add", section, key: "command", value: args },
          { op: "set", section, key: "at", value: when },
        ]),
      );
    }
    const set = (key: string, value: string): ConfigChange => ({ op: "set", section, key, value });
    yield* editConfigFile(flags, `[${section}]`, (text, file) => {
      const entry = entryOf(text, name);
      const query = given(entry?.command) ? undefined : (entry?.run ?? name);
      if (query === "models" && !configText(records(text), ["bstack"], "aa_key_ref")?.trim().startsWith("op://")) {
        return {
          error:
            "models needs an Artificial Analysis key: bercail config set bstack aa_key_ref with its op:// reference (docs/routines.md#the-models-routine)",
        };
      }
      const changes: Array<ConfigChange> = [];
      if (!given(entry?.run) && !given(entry?.command)) {
        if (!ROUTINE_BUILTINS.includes(name)) {
          return {
            error: `no built-in ${name} (lib/routine/<name>.sh); use --at <when> --command <json> for a new routine (docs/routines.md)`,
          };
        }
        changes.push(set("run", name));
      }
      if (when !== undefined) {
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
).pipe(Command.withDescription("Add a built-in or command routine. Models options: [routine.models] skip and go_plan"));

// disable NAME: take its entry out; its state stays, so enable brings it back
// where it was. Your own command lives only in the entry, so that one stays, as
// does an issues routine's own source command.
const disable = Command.make("disable", editArgs, ({ name, flags }) =>
  Effect.gen(function* () {
    const section = `routine.${routineLabel(name)}`;
    yield* editConfigFile(flags, `[${section}]`, (text, file) => {
      const entry = entryOf(text, name);
      if (given(entry?.command) || given(entry?.source_command)) {
        return {
          error: `routine ${routineLabel(name)} runs your own command, which only its entry holds; bercail routine pause ${name} stops it, or remove [routine.${name}] by hand`,
        };
      }
      const keys = ["run", "at", "every", "repo", "hours", "review_budget_mode", "label", "source", "skip", "go_plan"];
      return apply(
        text,
        file,
        keys.map((key) => ({ op: "unset", section, key })),
      );
    });
  }),
).pipe(Command.withDescription("Remove a built-in from config.toml. For your own command, use pause."));

// list [--json]: as text, or as data for the Routines panel.
const list = Command.make("list", { words }, ({ words }) =>
  Effect.gen(function* () {
    if (words.length > 1 || (words.length === 1 && words[0] !== "--json")) {
      return yield* usage;
    }
    yield* routineList(words.length === 1).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message)));
  }),
).pipe(Command.withDescription("Each routine's schedule, next due, last run and pause: [--json]"));

// What the runner runs for a built-in in COMPILED_QUERIES: its findings, a JSON line each.
// NAME is the routine's, which may not be the built-in's: entire-dispatch and mistakes keep files under it.
const query = Command.make("query").pipe(
  Command.withSubcommands([
    Command.make("deps", { name: Argument.String("name") }, () =>
      routineDeps.pipe(Effect.catchTag("RoutineListError", (error) => die(error.message))),
    ),
    Command.make("entire-dispatch", { name: Argument.String("name") }, ({ name }) =>
      routineEntireDispatch(name).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message))),
    ),
    Command.make("issues", { name: Argument.String("name") }, ({ name }) =>
      routineIssues(name).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message))),
    ),
    Command.make("mistakes", { name: Argument.String("name") }, ({ name }) =>
      routineMistakes(name).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message))),
    ),
    Command.make("models", { name: Argument.String("name") }, ({ name }) =>
      routineModels(name).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message))),
    ),
    Command.make("night", { name: Argument.String("name") }, ({ name }) =>
      routineNight(name).pipe(Effect.catchTag("RoutineListError", (error) => die(error.message))),
    ),
    Command.make("rules", { name: Argument.String("name") }, () =>
      routineRules.pipe(Effect.catchTag("RoutineListError", (error) => die(error.message))),
    ),
  ]),
);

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

// Keep both panels behind the guard's existing routine ask restriction.
const ask = Command.make("ask", { words }, ({ words }) =>
  Effect.gen(function* () {
    const setting = words[0] === "--setting";
    const [name, text] = setting ? [words[1], words[3]] : words;
    if (name === undefined || (setting ? words.length !== 4 || words[2] !== "--" : words.length > 2)) {
      return yield* usage;
    }
    yield* panelAsk(setting ? "setting" : "routine", name, text).pipe(
      Effect.catchTag("RoutineListError", (error) => die(error.message)),
    );
  }),
).pipe(Command.withDescription("Ask Shep: <routine> [<request>] (else on stdin) or --setting <row> -- <request>"));

// Use the same lib/routine folder the caller loaded, even across a deploy.
const run = Command.make("run", { words }, ({ words }) =>
  Effect.gen(function* () {
    const [lib, name, arg] = words;
    if (
      lib === undefined ||
      name === undefined ||
      words.length > 3 ||
      (arg !== undefined && arg !== "--dry-run" && !/^[0-9]{1,12}$/.test(arg))
    ) {
      return yield* usage;
    }
    const when = arg === undefined || arg === "--dry-run" ? arg : Number(arg);
    const ok = yield* routineRun(lib, name, when).pipe(
      Effect.catchTag("RoutineListError", (error) => die(error.message)),
    );
    if (!ok) {
      return yield* new Failed();
    }
  }),
).pipe(
  Command.withShortDescription("Run a routine now under its locks"),
  Command.withDescription(
    `run NAME [--dry-run] runs the query under its locks. New findings or an automatic pause notify Shep.
--dry-run still runs the query but prints findings without recording the run.`,
  ),
);

// The same command for start, update and Herdr's resume report. Its login
// shell may not have bercail on PATH yet.
const LOOP_RUN =
  'command -v bercail >/dev/null || PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"; exec bercail routine loop';

const scheduler = (verb: "tick" | "loop") =>
  Command.make(verb, { words }, ({ words }) =>
    Effect.gen(function* () {
      const [lib] = words;
      if (lib === undefined || words.length !== 1) {
        return yield* usage;
      }
      yield* routineSchedule(lib, verb === "loop" ? LOOP_RUN : undefined).pipe(
        Effect.catchTag("RoutineListError", (error) => die(error.message)),
      );
    }),
  );

const start = Command.make("start", {}, () =>
  Effect.gen(function* () {
    const code = yield* routineStart(LOOP_RUN);
    if (code !== 0) {
      return yield* new ExitWith({ code });
    }
  }),
);
const restart = Command.make("restart", {}, () => routineRestart(LOOP_RUN));

export const routineCommand = Command.make("routine", {}, () => usage).pipe(
  Command.withDescription(
    "bercail's routines: run, tick, loop, start, list, show, pause, resume, ask, enable and disable",
  ),
  Command.withSubcommands([
    list,
    Command.make("board", {}, () => routineBoard),
    query,
    show,
    pausing("pause"),
    pausing("resume"),
    ask,
    enable,
    disable,
    run,
    scheduler("tick").pipe(Command.withDescription("Start the routines that are due")),
    scheduler("loop").pipe(Command.withDescription("Run a scheduler tick every minute")),
    start.pipe(Command.withDescription("Start the loop in the hidden bercail-routines terminal")),
    restart,
  ]),
);
