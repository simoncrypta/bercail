import { Array, Console, Effect, Option } from "effect";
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
  policy: command(
    "policyCommand",
    () => import(/* @vite-ignore */ "./commands/policy.ts"),
    () => require("./commands/policy.ts"),
  ),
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

// Public paths only: the launcher runs some commands itself and uses others
// (install, cleanup, scratch) for private steps with a different grammar.
const shell = (name: string, summary: string, detail = summary) =>
  Command.make(name).pipe(Command.withShortDescription(summary), Command.withDescription(detail));

const modelCheck = `If Pi lists models but not one you configured, reconfigure and bstack setup stop.
Update reports the error and continues. All three keep the previous Pi profile.`;
const roleScratch = `For a judge or builder, the guard refuses paths into your bercail state.
Use a scratch fixture under $TMPDIR or bercail sandbox. Nested scratch commands
use the role's own folder. Without a locked folder these roles do not start.`;

export const helpTree = Effect.gen(function* () {
  const tree = yield* bercail([]);
  const children = tree.subcommands.flatMap((group) => group.commands);
  const get = (name: keyof typeof commands, summary?: string) => {
    const child = Option.getOrThrow(Array.findFirst(children, (c) => c.name === name));
    return summary ? Command.withShortDescription(child, summary) : child;
  };
  const verbs = (name: keyof typeof commands, omit: ReadonlyArray<string> = []) =>
    get(name)
      .subcommands.flatMap((g) => g.commands)
      .filter((c) => !c.unlisted && !omit.includes(c.name));
  const desk = shell("desk", "Restore or restart a desk, switch models or answer the guard").pipe(
    Command.withSubcommands([
      ...verbs("desk", ["resume-plan", "transcript", "gate", "theme", "remember", "report-resume"]),
      shell("agent", "Start the desk agent"),
    ]),
  );
  const shep = shell("shep", "Run Shep, dispatch work and check the queue").pipe(
    Command.withSubcommands([
      ...verbs("shep", ["context"]),
      shell("run", "Start Shep on Pi"),
      shell(
        "bg",
        "Run a background task under the guard",
        `bg --issue ID [--cwd DIR] starts a background Shep under the guard.
A fresh matching limit adds limited: {model, resetsAt} to the reply, with an ISO time or null.
The worker still starts. Use its name or address with bercail desk model.`,
      ),
      shell("discuss", "Discuss a question on its branch, read-only"),
      shell("repos", "List known repos"),
      shell("board", "Show open jobs and what waits on you"),
      shell("brief", "Summarize one issue and its desk", "brief ISSUE [--repo DIR] [--budget CHARS]"),
      shell("hold", "Set or clear blockers"),
      shell("queue", "Show work waiting for review"),
      shell("remember", "Save a standing rule"),
      shell("list", "List standing rules"),
      shell("forget", "Remove a rule by number"),
      shell("mistake", "Record or list mistakes"),
      shell("questions", "List pending questions", "questions [--json [--all]]: replies are unverified."),
      shell("question", "Manage a question on the panel").pipe(
        Command.withSubcommands([
          shell("create", "Ask a question"),
          shell("revise", "Update a question"),
          shell("advise", "Record advice"),
          shell("reply", "Record a proposed answer"),
          shell("answer", "Record the person's answer"),
          shell("withdraw", "Withdraw a question"),
          shell("get", "Read one revision"),
          shell("check", "Check the target and policy"),
          shell("thread", "Read a thread"),
          shell("panel", "Print the panel as JSON"),
          shell("expire", "Record defaults that are due"),
          shell("waiting", "Show pending decisions"),
          shell("discuss", "Open a discussion branch"),
          shell("closed", "Tell Shep the discussion closed"),
          shell("push-approval", "Claim the answer for one push"),
          shell("policy-trust", "Trust the approved policy"),
        ]),
      ),
    ]),
  );
  const scratch = shell("scratch", "Manage leased temporary folders").pipe(
    Command.withSubcommands([
      shell("run", "Run a command with its own TMPDIR"),
      shell("dir", "Print a process's temporary folder"),
      shell("sweep", "Remove unused folders and old temporary files"),
    ]),
  );
  const sibling = get("sibling", "Start a builder, judge or autopilot on this desk");
  const bstack = shell(
    "bstack",
    "Set up Pi and check role logins",
    `Set up Pi and check role logins.\n${modelCheck}\n${roleScratch}`,
  ).pipe(
    Command.withSubcommands([
      ...verbs("bstack").filter((c) => c.name === "status"),
      shell("setup", "Install Pi and the Claude bridge", `Install Pi and the Claude bridge.\n${modelCheck}`),
    ]),
  );
  const policy = shell("policy", "Inspect or trust a repo's Git policy").pipe(
    Command.withSubcommands(verbs("policy", ["trust-pinned"])),
  );
  const routine = shell("routine", "Schedule, inspect and run routines").pipe(
    Command.withSubcommands(verbs("routine", ["board", "query", "restart"])),
  );
  const land = get("land", "Commit a reviewed change and start a background CI wait (Shep only)").pipe(
    Command.withSubcommands([...verbs("land"), shell("sweep", "Remove landed CI refs. Only Shep runs this.")]),
  );
  return Command.make("bercail").pipe(
    Command.withSubcommands([
      {
        group: "Desks",
        commands: [
          desk,
          bstack,
          get("web", "Check or restart the web holder"),
          shell(
            "cleanup",
            "Retire a finished worktree and its desk",
            "cleanup [--check] WORKTREE: archive .bercail, stop the desk and remove the worktree.\nUse --check to preview. Use --gone PATH only for an already removed checkout.",
          ),
        ],
      },
      {
        group: "Shep and jobs",
        commands: [shep, get("job"), get("todo", "Manage todo lists and routes"), routine, get("notify")],
      },
      {
        group: "Review and land",
        commands: [
          shell(
            "review-pr",
            "Review a PR stack. Use review-pr close to retire it.",
            "review-pr <PR URL or branch> [--no-run]",
          ).pipe(Command.withSubcommands(verbs("review-pr", ["gather"]))),
          get("describe", "Write and check a change description"),
          get("catch-up"),
          land,
          policy,
        ],
      },
      {
        group: "Setup and update",
        commands: [
          shell(
            "install",
            "Install bercail from a release",
            "Use --client MACHINE for just the Herdr app, or --yes for defaults. See ./install.sh --help.",
          ),
          shell(
            "update",
            "Refresh the installation and list sessions running older code",
            `Use --force to replace a changed layout and worktrunk config. A client updates only its app and CLI.\n${modelCheck}`,
          ),
          shell(
            "reconfigure",
            "Refresh skills and Pi from config.toml",
            `Refresh skills and Pi from config.toml.\n${modelCheck}`,
          ),
          shell("dry-run", "Preview installation without changes"),
          shell("uninstall", "Remove managed files and shell integration"),
          get("doctor"),
          get("config"),
          get("tool", "Update a tracked tool from its release"),
          get("version", "Print the version and target platform"),
          shell("help", "Show commands or help for one path"),
        ],
      },
      {
        group: "Agent helpers",
        commands: [
          sibling.pipe(Command.withDescription(`${sibling.description}\n${roleScratch}`)),
          get("beads-copy", "Back up a repo's beads to a private GitHub repo"),
          get("root", "Run one command as root with your approval"),
          get("heavy", "Queue a test suite, build or other heavy command"),
          scratch,
          shell(
            "sandbox",
            "Run a command in an isolated HOME",
            "sandbox DIR -- CMD: HOME, XDG directories and TMPDIR move into DIR.\nStop any core you start with bercail sandbox DIR -- hc server stop.",
          ),
          shell("guard", "Check and carry out guard decisions"),
        ],
      },
    ]),
  );
});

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
