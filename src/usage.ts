// The usage contract for the effect/cli tree (docs/cli.md#exit-codes): a usage
// error is one line on stderr, nothing on stdout and no help dump, and exits 2.
import { writeFileSync } from "node:fs";
import { Console, Effect, Option } from "effect";
import { CliConfig, CliError, CliOutput, Command, CommandSpec, GlobalFlag } from "effect/cli";
import manifest from "../manifest.json" with { type: "json" };
import { bercail, helpTree, load, routine } from "./cli.ts";
import { ExitWith, failAs, usage } from "./commands/failed.ts";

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

const helpless = (args: ReadonlyArray<string>) =>
  /^review-pr (run|ui|summarize|rereview|select|checkout)( |$)/.test(args.join(" "));

const line = (commandPath: ReadonlyArray<string>, said: string) => {
  // Only the public group has help for these.
  const path = helpless(commandPath.slice(1)) ? "bercail review-pr" : commandPath.join(" ");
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

const parserArgs = (args: ReadonlyArray<string>) => {
  const verb = args[1] ?? "";
  if (args[0] === "review-pr") {
    if (["", "help", "-h", "--help"].includes(verb)) {
      return Effect.succeed(["review-pr"]);
    }
    // These three parse their own options. An unrecognized word is a branch or URL.
    if (verb === "run" || verb === "close") {
      return Effect.succeed(["review-pr", verb, "--", ...args.slice(2)]);
    }
    if (!["dir", "card", "state", "select", "checkout", "open", "ui", "summarize", "rereview"].includes(verb)) {
      return Effect.succeed(["review-pr", "gather", "--", ...args.slice(1)]);
    }
  }
  if (args[0] === "routine" && verb === "--") {
    return load("routine", routine).pipe(Effect.map(({ routineArgs }) => routineArgs(args.slice(2))));
  }
  // Policy verbs handle their own options. Pass even --version literally.
  if (args[0] === "policy" && ["show", "preview", "untrust", "trust", "trust-pinned", "init"].includes(verb)) {
    return Effect.succeed(["policy", verb, "--", ...args.slice(2)]);
  }
  // The guard takes one literal word after --reason, even "--version". Join
  // it only for Effect; desk answer checks the original argv from Stdio.
  return Effect.succeed(
    args[0] === "desk" && args[1] === "answer" && args[6] === "--reason" && args[7]?.startsWith("-")
      ? [...args.slice(0, 6), `--reason=${args[7]}`, ...args.slice(8)]
      : args,
  );
};

// Project the path without parsing any values. Even a flag that takes --help
// as its value must never reach a handler, prompt or effectful default.
export const launcherHelp = (args: ReadonlyArray<string>, build: string) =>
  Effect.gen(function* () {
    const tree = yield* helpTree;
    const path: Array<string> = [tree.name];
    const resolve = () => Option.getOrThrow(CommandSpec.resolve(tree, path, { builtIns: [] }));
    let spec = resolve();
    const end = args.findIndex((word) => word === "--" || word === "-h" || word === "--help");
    const flagged = end >= 0 && args[end] !== "--";
    for (const name of end < 0 ? args : args.slice(0, end)) {
      if (!spec.subcommands.some((sub) => sub.name === name && !sub.unlisted)) {
        if (path.length > 1 && flagged) {
          break;
        }
        return yield* usage(`error: unknown command: ${name}; run bercail help`);
      }
      path.push(name);
      spec = resolve();
    }
    const lines: Array<string> = [];
    if (path.length === 1) {
      lines.push(
        `bercail v${manifest.version}`,
        `Build: ${build}`,
        "Usage: bercail <command> ...   |   help <path>   |   -h, --help   |   -v, --version",
      );
    } else {
      // todo's timeout and usage line come from its launcher, not the caller.
      const positional = spec.arguments.filter((a) => path[1] !== "todo" || a.name === "word");
      const words = positional.map((a) => {
        const arg = `<${a.metavar ?? a.name}>${a.variadic ? "..." : ""}`;
        return a.required ? arg : `[${arg}]`;
      });
      lines.push([...path, ...words].join(" "));
      if (spec.description) {
        lines.push(spec.description);
      }
      for (const arg of positional) {
        if (arg.description) {
          lines.push(`  ${arg.name}  ${arg.description}`);
        }
      }
      for (const flag of spec.flags.filter((f) => !f.hidden)) {
        const value = flag.typeName === "boolean" ? "" : ` <${flag.metavar ?? flag.typeName}>`;
        const aliases = flag.aliases.map((alias) => `-${alias}, `).join("");
        const required = flag.required ? " (required)" : "";
        lines.push(`  ${aliases}--${flag.name}${value}${required}  ${flag.description ?? ""}`.trimEnd());
      }
    }
    let group;
    for (const sub of spec.subcommands.filter((s) => !s.unlisted)) {
      if (group !== sub.group) {
        group = sub.group;
        lines.push("", `${group}:`);
      }
      lines.push(`  ${sub.name.padEnd(13)} ${sub.shortDescription ?? sub.description ?? ""}`.trimEnd());
    }
    yield* Effect.try({
      try: () => writeFileSync(1, `${lines.join("\n")}\n`),
      catch: (cause) => ({ message: String(cause) }),
    }).pipe(failAs("bercail help"));
  });

// The run of the tree with the presenter, no --wizard or --log-level, and a
// usage error's exit status 2 in place of effect/cli's 1 (0 for implicit help).
export const prepareCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const words = yield* parserArgs(args);
    const tree = yield* bercail(words);
    return Command.runWith(tree, { version: manifest.version })(words).pipe(
      Effect.catchIf(
        (error) => CliError.isCliError(error) && error._tag === "ShowHelp",
        () => Effect.fail(new ExitWith({ code: 2 })),
      ),
      Effect.provideService(CliOutput.Presenter, presenter),
      Effect.provideService(CliConfig.CliConfig, {
        // A --version of theirs is a mistake, not a question.
        builtIns: helpless(args) ? [] : [GlobalFlag.Help, GlobalFlag.Version, GlobalFlag.Completions],
      }),
    );
  });

export const runCli = (args: ReadonlyArray<string>) => Effect.flatten(prepareCli(args));
