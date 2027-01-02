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
  const desk = shell("desk", "Read a desk's job, restore or restart it, switch models or answer the guard").pipe(
    Command.withSubcommands([
      ...verbs("desk", ["resume-plan", "transcript", "gate", "theme", "remember", "report-resume"]),
      shell("agent", "Start bercail-desk-agent if installed, otherwise plain Pi"),
    ]),
  );
  const shep = shell("shep", "Run Shep, dispatch work and check the queue").pipe(
    Command.withSubcommands([
      ...verbs("shep", ["context", "diagram"]),
      shell(
        "diagram",
        "Filter Mermaid links and clicks",
        "diagram [FILE]: filter click and link statements. Default: stdin.",
      ),
      shell("run", "Start Shep on Pi"),
      shell(
        "bg",
        "Run a background task under the guard",
        `bg --issue ID [--cwd DIR]: wait on a beads job or trail:N and report to Shep's inbox.
The worker can run checks, not edit the checkout, commit or push. It reports an
interruption if the guard cannot load or takes over a minute to resume the wait.
A fresh matching limit adds limited: {model, resetsAt} to the reply, with an ISO time or null.
The worker still starts. Use its name or address with bercail desk model.`,
      ),
      shell("discuss", "Start a read-only Pi on the branch for Qn@rev"),
      shell("repos", "List known repos [--json]"),
      shell("board", "Show open jobs, orphaned sessions and what waits on you"),
      shell(
        "brief",
        "Summarize one job and its desk",
        "brief ISSUE [--repo DIR] [--budget CHARS]\nShow the desk, staged change or report check and latest report for a beads ID or trail:N.",
      ),
      shell(
        "history",
        "Read one job's history",
        "history ISSUE [--repo DIR] [--json | --all]\nShow cards, reports, notices and landings across desks. A Beads report can reference the card it answers.",
      ),
      shell(
        "hold",
        "Set or clear blockers",
        `hold ISSUE --repo DIR (--reason TEXT BLOCKER... | --clear)
Use a full beads ID for ISSUE. Each blocker is a beads ID or commit:FULL_SHA.`,
      ),
      shell(
        "queue",
        "Show work waiting for review",
        `queue [--repo DIR] [--json]: show work waiting for review.
UNKNOWN means the check failed or timed out. It doesn't mean empty or block dispatch.`,
      ),
      shell(
        "remember",
        "Save a standing rule",
        '"RULE" [--scope all|REPO|ISSUE|DESK] [--replaces "numbered line from shep list"]',
      ),
      shell("list", "List standing rules"),
      shell("forget", "Remove rule N from shep list"),
      shell(
        "mistake",
        "Record or list mistakes",
        'mistake KEY "WHAT" [--group ID] [--repo DIR] [--issue ID]\nUse --group for a new key.',
      ).pipe(
        Command.withSubcommands([
          shell("group", "Create or rename a group", 'group ID "NAME" --against process|tool|conduct [KEY...]'),
          shell("list", "Show mistakes by group [--json]"),
        ]),
      ),
      shell(
        "questions",
        "List pending questions",
        `questions [--json [--all]]: replies are unverified.
--json includes pending cards, defaults awaiting your OK and land cards still running.
Add --all for the whole ledger.`,
      ),
      shell("question", "Manage a question on the panel").pipe(
        Command.withSubcommands([
          shell("create", "Ask a question from JSON on stdin"),
          shell("revise", "Revise a question from JSON on stdin"),
          shell("advise", "Add advice to a pending guard or land card without picking (JSON on stdin)"),
          shell("reply", "Record an unverified reply from JSON on stdin"),
          shell("answer", "Record the person's answer from JSON on stdin or in one argument"),
          shell("withdraw", "Withdraw a question from JSON on stdin"),
          shell("get", "Read revision Qn@rev"),
          shell("proposal", "Check Autoresearch evidence only", "proposal WORKTREE ISSUE REPORT-UUID"),
          shell(
            "check",
            "Check freshness",
            `check Qn@rev: check freshness only. Rebased means the patch is unchanged.
If the card includes a push, it can follow a replay only for a policy-only push to origin's trunk.`,
          ),
          shell("thread", "Select TOPIC, or use - to clear the selection"),
          shell("panel", "Print Decisions as JSON. Ask again requests a refresh without answering."),
          shell("expire", "Record due defaults and sweep land and guard cards"),
          shell("waiting", "Show cards and defaults waiting on you"),
          shell("discuss", "Create or find the discussion branch for Qn@rev"),
          shell("closed", "Qn@rev OPENING: tell Shep the discussion closed"),
          shell("push-approval", "DIR REMOTE REFSPEC...: spend the approval for this push"),
          shell("policy-trust", "Qn@rev: trust the policy the approved push put on trunk"),
        ]),
      ),
    ]),
  );
  const scratch = shell("scratch", "Manage leased temporary folders").pipe(
    Command.withSubcommands([
      shell(
        "run",
        "Run a command in scratch space",
        `run -- CMD: try to give CMD its own TMPDIR and return its exit code.
If the folder can't be locked, builders and judges stop. Other roles warn and keep the current TMPDIR.
On Linux, removing the folder stops programs as in scratch sweep.`,
      ),
      shell("dir", "Create or reuse PID's folder and print its path: /var/tmp/bercail-<uid>/PID"),
      shell(
        "sweep",
        "Remove unused folders and old temporary files",
        `sweep [--dry-run] [--days N]: remove scratch folders of runs that ended.
On Linux, stop your programs with a working directory or HC_TERMINAL_SOCKET
inside each such folder (TERM, then KILL after 5 seconds if still there).
Also remove your /tmp entries that nobody holds, reads or changes for N days
(default 2, range 1 to 3650). Use --dry-run to preview both. Recorded desks
sweep at startup and exit.`,
      ),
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
    Command.withSubcommands([
      ...verbs("land"),
      shell(
        "sweep",
        "Remove landed CI refs (Shep only)",
        `Shep only. sweep [--dry-run] CHECKOUT deletes the bercail-land/ refs on origin whose
commit or patch reached trunk. Fetch first. --dry-run lists what would go and why the rest stay.`,
      ),
    ]),
  );
  const todo = get("todo", "Manage todo lists and routes").pipe(
    Command.withSubcommands([
      ...verbs("todo", ["target"]),
      shell("target", "Manage the Fizzy boards Shep uses for todos").pipe(
        Command.withSubcommands([
          shell("add", "NAME URL [--backend fizzy] [--json]: read the Fizzy board before saving it"),
          shell("list", "Show targets and their routes [--json]"),
          shell("show", "NAME [--json]: show one target"),
          shell("rm", "NAME: forget a target and its routes"),
        ]),
      ),
    ]),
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
            `cleanup [--check] WORKTREE: archive .bercail, stop the desk and your processes
in the worktree, remove the worktree and close its space. Delete the local branch
only if its work landed on trunk. After the stop, wait up to 60 seconds for remaining
processes to exit. Never signal newcomers. Use --check to preview or see what blocks removal.
Both find your terminal and questions from the caller's environment, not worktrunk's
layout. HOME must be absolute. Removal refuses Bash's nocasematch option; --check does not.
cleanup --gone PATH: record an already removed checkout so dispatch can start a new desk.
An empty folder there is removed. A symlink is refused.`,
          ),
        ],
      },
      {
        group: "Shep and jobs",
        commands: [shep, get("job"), todo, routine, get("notify")],
      },
      {
        group: "Review and land",
        commands: [
          shell(
            "review-pr",
            "Review a PR stack. Use review-pr close to retire it.",
            `review-pr <PR URL or branch> [--no-run]: gather the stack in one detached worktree.
Reviews start in parallel except for thin PRs. --no-run gathers without starting reviews.`,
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
            `Use -f or --force to replace a changed layout and worktrunk config. A client updates only its app and CLI.
Run npm ci in a clone first: stale dependencies leave no compiled bercail.
${modelCheck}`,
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
            `sandbox DIR -- CMD: HOME, XDG directories and TMPDIR move into DIR.
hc uses a separate core via DIR/run (0700). Stop it with bercail sandbox DIR -- hc server stop.`,
          ),
          shell("guard", "Check and carry out guard decisions").pipe(
            Command.withSubcommands([
              shell("ask", "TICKET: wait for a decision and run once on Allow. Only the guard starts this worker."),
              shell("check", "Check a guard card: {op, facts} on stdin, {reasons} out"),
              shell("decide", "Read {command, cwd} on stdin and report the guard's decision as Shep"),
            ]),
          ),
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
