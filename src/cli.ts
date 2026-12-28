import { Console, Effect } from "effect";
import { Command } from "effect/cli";
import { Failed } from "./commands/failed.ts";

// Keep Node and Vitest on their ESM loader in source. vp pack follows the
// literal require instead: import() would leave chunks outside the executable.
const from =
  <A>(source: () => Promise<A>, bundled: () => NoInfer<A>) =>
  async (): Promise<A> =>
    import.meta.filename.endsWith(".ts") ? source() : bundled();

const command = <K extends string, A extends Record<K, Command.Command.Any>>(
  key: K,
  source: () => Promise<A>,
  bundled: () => NoInfer<A>,
) => {
  const read = from(source, bundled);
  return async () => (await read())[key];
};

/* oxlint-disable typescript/no-require-imports, typescript/no-unsafe-return -- Node's require is untyped. */
export const policy = from(
  () => import(/* @vite-ignore */ "./commands/policy.ts"),
  () => require("./commands/policy.ts"),
);
export const routine = from(
  () => import(/* @vite-ignore */ "./commands/routine.ts"),
  () => require("./commands/routine.ts"),
);
const commands = {
  version: command(
    "version",
    () => import(/* @vite-ignore */ "./commands/version.ts"),
    () => require("./commands/version.ts"),
  ),
  doctor: command(
    "doctor",
    () => import(/* @vite-ignore */ "./commands/doctor.ts"),
    () => require("./commands/doctor.ts"),
  ),
  install: command(
    "install",
    () => import(/* @vite-ignore */ "./commands/install.ts"),
    () => require("./commands/install.ts"),
  ),
  "beads-copy": command(
    "beadsCopyCommand",
    () => import(/* @vite-ignore */ "./commands/beadsCopy.ts"),
    () => require("./commands/beadsCopy.ts"),
  ),
  bstack: command(
    "bstackCommand",
    () => import(/* @vite-ignore */ "./commands/bstack.ts"),
    () => require("./commands/bstack.ts"),
  ),
  "catch-up": command(
    "catchUpCommand",
    () => import(/* @vite-ignore */ "./commands/catchUp.ts"),
    () => require("./commands/catchUp.ts"),
  ),
  cleanup: command(
    "cleanupCommand",
    () => import(/* @vite-ignore */ "./commands/cleanup.ts"),
    () => require("./commands/cleanup.ts"),
  ),
  config: command(
    "configCommand",
    () => import(/* @vite-ignore */ "./commands/config.ts"),
    () => require("./commands/config.ts"),
  ),
  desk: command(
    "deskCommand",
    () => import(/* @vite-ignore */ "./commands/desk.ts"),
    () => require("./commands/desk.ts"),
  ),
  describe: command(
    "describeCommand",
    () => import(/* @vite-ignore */ "./commands/describe.ts"),
    () => require("./commands/describe.ts"),
  ),
  heavy: command(
    "heavyCommand",
    () => import(/* @vite-ignore */ "./commands/heavy.ts"),
    () => require("./commands/heavy.ts"),
  ),
  job: command(
    "jobCommand",
    () => import(/* @vite-ignore */ "./commands/job.ts"),
    () => require("./commands/job.ts"),
  ),
  land: command(
    "landCommand",
    () => import(/* @vite-ignore */ "./commands/land.ts"),
    () => require("./commands/land.ts"),
  ),
  notify: command(
    "notifyCommand",
    () => import(/* @vite-ignore */ "./commands/notify.ts"),
    () => require("./commands/notify.ts"),
  ),
  policy: async () => (await policy()).policyCommand,
  "review-pr": command(
    "reviewPrCommand",
    () => import(/* @vite-ignore */ "./commands/reviewPr.ts"),
    () => require("./commands/reviewPr.ts"),
  ),
  root: command(
    "rootCommand",
    () => import(/* @vite-ignore */ "./commands/root.ts"),
    () => require("./commands/root.ts"),
  ),
  routine: async () => (await routine()).routineCommand,
  scratch: command(
    "scratchCommand",
    () => import(/* @vite-ignore */ "./commands/scratch.ts"),
    () => require("./commands/scratch.ts"),
  ),
  shep: command(
    "shepCommand",
    () => import(/* @vite-ignore */ "./commands/shep.ts"),
    () => require("./commands/shep.ts"),
  ),
  sibling: command(
    "siblingCommand",
    () => import(/* @vite-ignore */ "./commands/sibling.ts"),
    () => require("./commands/sibling.ts"),
  ),
  todo: command(
    "todoCommand",
    () => import(/* @vite-ignore */ "./commands/todo.ts"),
    () => require("./commands/todo.ts"),
  ),
  tool: command(
    "toolCommand",
    () => import(/* @vite-ignore */ "./commands/tool.ts"),
    () => require("./commands/tool.ts"),
  ),
  web: command(
    "webCommand",
    () => import(/* @vite-ignore */ "./commands/web.ts"),
    () => require("./commands/web.ts"),
  ),
};
/* oxlint-enable typescript/no-require-imports, typescript/no-unsafe-return */

type Child = Awaited<ReturnType<(typeof commands)[keyof typeof commands]>>;

export const load = <A>(name: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => `bercail: could not load ${name}: ${String(error)}` }).pipe(
    Effect.catch((error) => Console.error(error).pipe(Effect.andThen(Effect.fail(new Failed())))),
  );

export const bercail = (args: ReadonlyArray<string>) => {
  const all = Object.entries(commands);
  const match = all.find(([name]) => name === args[0]);
  // Completions describe the entire tree, even when the flag follows a command.
  const end = args.indexOf("--");
  const flags = end < 0 ? args : args.slice(0, end);
  const entries = match && !flags.some((arg) => /^--completions(=|$)/.test(arg)) ? [match] : all;
  return Effect.forEach(entries, ([name, command]) => load<Child>(name, command), { concurrency: "unbounded" }).pipe(
    Effect.map((children) =>
      Command.make("bercail").pipe(
        Command.withDescription("bercail's compiled commands"),
        Command.withSubcommands(children),
      ),
    ),
  );
};
