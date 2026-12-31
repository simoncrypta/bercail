// Exercise the examples as argv, not shell code. The table uses [optional]
// groups, including nested ones; take the whole group so every flag is tried.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Option } from "effect";
import { CliConfig, Command, CommandSpec } from "effect/cli";
import manifest from "../manifest.json" with { type: "json" };
import { helpTree } from "../src/cli.ts";

function* words(example: string) {
  const text = example
    .replaceAll("<when>", "09:00")
    .replaceAll("<json>", `'["echo"]'`)
    .replaceAll("<version>", "1.2.3")
    .replaceAll(/<[^>]+>/g, "example")
    .replaceAll(/(^|\s)\[+|\]+(?=\s|$)/g, "$1")
    .replaceAll("\\|", "|");
  // Some words list alternatives: title|body|commit, yes|no.
  let choices: string[][] = [[]];
  for (const [, single, double, word] of text.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)) {
    if (word === "/") {
      yield* choices;
      choices = [[]];
      continue;
    }
    const values = word ? word.split("|") : [single ?? double];
    choices = choices.flatMap((args) => values.map((value) => [...args, value === "N" ? "1" : value]));
  }
  yield* choices;
}

// Inline spans can wrap lines. In code blocks and indented examples, use
// shell lines instead. Keep each command of a chain, but not its neighbours.
function* examples(file: string) {
  const source = readFileSync(file, "utf8")
    .replaceAll(/^[ \t]*```.*\n([\s\S]*?)^[ \t]*```/gm, (_, block: string) => block.replaceAll(/^/gm, "    "))
    .replaceAll(/\\\r?\n/g, " ")
    .replaceAll(/` +\/ +`/g, " / ");
  // Handoff also prints plain command instructions, with %s for the trail.
  for (const [, command] of source.matchAll(/\bprintf '[^'`\n]*?\bbercail ([a-z-]+ [^'`\n(]+)/g)) {
    yield command.trim();
  }
  for (const match of source.matchAll(/`([^`]+)`|^[ \t]*(?:\$ )?bercail[ \t][^`\n]*/gm)) {
    const code = match[1] ?? match[0];
    if (!match[1] && file.endsWith(".md") && !/^ {4}|--/.test(code)) continue;
    // Consume quotes whole before treating ;, pipes or ) as command boundaries.
    for (const [, text] of code.matchAll(/(?:^|[\s(]|bin\/)bercail\s+((?:'[^']*'|"[^"]*"|[^'";)…&|]|\|(?![|\s]))+)/g)) {
      yield text.trim();
    }
  }
}

function* invocations(tree: Command.Command.Any, example: string) {
  const resolve = (path: string[]) => Option.getOrUndefined(CommandSpec.resolve(tree, path, { builtIns: [] }));
  // `bercail routine list` / `enable ...` inherits the group; `/ --dry-run`
  // inherits the verb. A repeated group, as in `/ desk answer`, starts higher.
  const path = [tree.name];
  for (const args of words(example)) {
    if (args[0] === tree.name) args.shift();
    if (!args[0]?.startsWith("-")) {
      while (path.length > 2 && !resolve([...path, args[0]])) path.pop();
      if (resolve([tree.name, args[0]])) path.length = 1;
    }
    while (args.length && resolve([...path, args[0]])) path.push(args.shift()!);
    const spec = resolve(path)!;
    // Keep unknown verbs with operands under a group that declares options.
    // Bare names can be prose (for instance, `bercail desk event`).
    if (!spec.flags.length) {
      if (args.length < 2 || (path.length === 1 && !args.some((arg) => arg.startsWith("--") && arg !== "--help")))
        continue;
      if (!spec.subcommands.some((sub) => resolve([...path, sub.name])?.flags.length)) continue;
    }
    // A bare name like `bercail job merge` can refer to the command in prose.
    if (!args.length && spec.arguments.some((arg) => arg.required)) continue;
    yield [...path.slice(1), ...args];
  }
}

it.effect("documented bercail invocations parse with the command tree's declared options", () =>
  Effect.gen(function* () {
    const tree = yield* helpTree;
    // Replace dispatch on the assembled tree: Effect still parses down to
    // the chosen leaf, but can never dispatch to its real handler.
    let calls = 0;
    const stub = Command.withHandler(tree, () =>
      Effect.sync(() => {
        calls++;
      }),
    );
    const parse = Command.runWith(stub, { version: manifest.version, renderErrors: false });
    const skills = readdirSync("skills", { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    const failures: string[] = [];
    for (const files of [["shep/SHEP.md"], skills, ["docs/cli.md"]]) {
      const before = calls;
      for (const file of files) {
        for (const example of examples(file)) {
          for (const args of invocations(tree, example)) {
            const exit = yield* Effect.exit(parse(args));
            if (Exit.isFailure(exit)) failures.push(`${file}: bercail ${args.join(" ")}`);
          }
        }
      }
      expect(calls, files[0]).toBeGreaterThan(before);
    }
    expect(failures).toEqual([]);
  }).pipe(Effect.provideService(CliConfig.CliConfig, { builtIns: [] }), Effect.provide(NodeServices.layer)),
);
