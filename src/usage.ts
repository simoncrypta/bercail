// The usage contract for the effect/cli tree (docs/cli.md#exit-codes): a usage
// error is one line on stderr, nothing on stdout and no help dump, and exits 2.
// Help asked for and the version print as effect/cli prints them.
import { Console, Effect } from "effect";
import { CliConfig, CliError, CliOutput, GlobalFlag } from "effect/cli";
import { ExitWith } from "./commands/failed.ts";

// What went wrong, from the first error only, with at most one suggestion.
const what = (error: CliError.NonShowHelpErrors) => {
  switch (error._tag) {
    case "UnknownSubcommand": {
      const [hint] = error.suggestions;
      return `unknown command "${error.subcommand}"${hint === undefined ? "" : ` (did you mean "${hint}"?)`}`;
    }
    case "UnrecognizedOption": {
      const [hint] = error.suggestions;
      return `unknown option ${error.option}${hint === undefined ? "" : ` (did you mean ${hint}?)`}`;
    }
    case "MissingArgument":
      return `missing <${error.argument}>`;
    case "MissingOption":
      return `missing --${error.option}`;
    case "UnexpectedArgument":
      return `unexpected ${error.arguments.length === 1 ? "argument" : "arguments"} ${error.arguments.map((word) => JSON.stringify(word)).join(", ")}`;
    default:
      return error.message.split("\n")[0] ?? "";
  }
};

const line = (commandPath: ReadonlyArray<string>, said: string) => {
  const path = commandPath.join(" ");
  return Console.error(`${path}: ${said}; run ${path} --help`);
};

const presenter: CliOutput.Presenter = {
  present: (event) => {
    if (event._tag === "InvalidInvocation") {
      return line(event.commandPath, event.errors.slice(0, 1).map(what).join(""));
    }
    if (event._tag === "Help" && event.reason === "Implicit") {
      return line(event.commandPath, "needs a command");
    }
    return CliOutput.defaultPresenter.present(event);
  },
};

// The run of the tree with the presenter, no --wizard or --log-level, and a
// usage error's exit status 2 in place of effect/cli's 1 (0 for implicit help).
export const usageContract = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  run.pipe(
    Effect.catchIf(
      (error) => CliError.isCliError(error) && error._tag === "ShowHelp",
      () => Effect.fail(new ExitWith({ code: 2 })),
    ),
    Effect.provideService(CliOutput.Presenter, presenter),
    Effect.provideService(CliConfig.CliConfig, {
      builtIns: [GlobalFlag.Help, GlobalFlag.Version, GlobalFlag.Completions],
    }),
  );
