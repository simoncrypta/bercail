// bercail shep bg: a background Shep, for one job that waits and reports.
import { createHash } from "node:crypto";
import { basename, isAbsolute } from "node:path";
import { Console, Effect, FileSystem, Option } from "effect";
import { modelList } from "../bstack.ts";
import { ExitWith } from "../commands/failed.ts";
import { modelLimit } from "../deskRoom.ts";
import { hc, hcQuiet } from "../herdr.ts";
import { isTrail, mainOf as jobMain } from "../jobs/trails.ts";
import { at, jsonOf } from "../json.ts";
import { Paths, Which } from "../platform/capabilities.ts";
import { physical } from "../repo.ts";
import {
  badUsage,
  bdIssue,
  cut,
  directory,
  flat,
  leadProfile,
  mainOf,
  problem,
  stateDir,
  trailJob,
  validId,
} from "./context.ts";

const USAGE = "usage: bercail shep bg --issue ID [--cwd DIR]";
// Past this, a label title is cut and ends in "…", as handoff-spawn's are.
const TITLE_MAX = 60;
const ELSEWHERE = "run it from the job's repo or pass --cwd";

const options = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    let issue = "";
    let cwd: string | undefined;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--issue") {
        issue = args[++i] ?? "";
      } else if (arg.startsWith("--issue=")) {
        issue = arg.slice(8);
      } else if (arg === "--cwd") {
        cwd = args[++i] ?? "";
      } else if (arg.startsWith("--cwd=")) {
        cwd = arg.slice(6);
      } else {
        return yield* badUsage(USAGE);
      }
    }
    return issue ? { issue, cwd } : yield* badUsage(USAGE);
  });

// The main checkout as `bercail job` finds it: from DIR alone, whatever GIT_DIR names.
const trailMain = (dir: string) =>
  jobMain(dir).pipe(
    Effect.catch((error) => {
      const why = (error._tag === "RunError" && error.stderr?.trim()) || error.message;
      return problem(`git cannot read ${dir}: ${why.split("\n")[0]}; ${ELSEWHERE}`);
    }),
  );

// The job's title, one line. Only bd or Entire saying it has no such job is an
// unknown job: a read that failed says what failed.
const titleOf = (cwd: string, main: string, issue: string) =>
  Effect.gen(function* () {
    const trail = isTrail(issue);
    const read = trail
      ? trailJob(main, issue, cwd, ELSEWHERE)
      : bdIssue(cwd, issue).pipe(Effect.mapError(() => new ExitWith({ code: 1 })));
    const title = (yield* read)?.title;
    if (typeof title !== "string") {
      return yield* problem(
        trail ? `Entire gave ${issue} a title that is not text` : `bd does not know ${issue} in ${cwd}; ${ELSEWHERE}`,
      );
    }
    return cut(flat(title), TITLE_MAX);
  });

// What hc allows in a name; any other byte is a dash.
const slug = (text: string) =>
  Buffer.from(text.toLowerCase())
    .toString("latin1")
    .replaceAll(/[^a-z0-9_-]/g, "-");

// Trail numbers repeat across projects: a trail's worker is named by its main
// checkout too (a hash of its path, after a hint of its name), cut to fit hc's 32.
const workerName = (issue: string, main: string) => {
  if (!isTrail(issue)) {
    return `shep-bg-${slug(issue)}`.slice(0, 32);
  }
  const hash = createHash("sha256").update(main).digest("hex").slice(0, 4);
  return `shep-bg-${slug(basename(main)).slice(0, 18 - issue.length)}-${hash}-${slug(issue)}`;
};

const readable = (path: string) =>
  FileSystem.FileSystem.use((fs) => fs.access(path, { readable: true })).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const workerProfile = Effect.gen(function* () {
  const { argv, models, extensions } = yield* leadProfile;
  // A desk may leave the model to Pi, but a worker needs a known route.
  const pin = (family: string) => new RegExp(`^${family}=(.+)$`, "m").exec(models)?.[1].replace("#", ":");
  const index = argv.indexOf("--model");
  const model =
    modelList(models, "background")?.[0] ?? pin("gpt") ?? pin("fable") ?? (index < 0 ? undefined : argv[index + 1]);
  return { model, extensions: extensions.filter((path) => !path.endsWith("review.ts")) };
});

// Pi on the lead's setup (guard and repo policy included) in a background hc
// terminal with no space, so nothing in the app moves. Its labels let the
// follower report blocks but leave the finish to the worker.
// --no-notify: the event is the report, not a note typed into Shep's prompt.
// --outlive-parent: a Shep restart does not drop the wait. --rm: `hc kill` is
// the whole cleanup once it has reported.
export const startBackground = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { issue, cwd: given } = yield* options(args);
    yield* validId(issue);
    const asked =
      given !== undefined && isAbsolute(given)
        ? given
        : yield* Effect.try(() => {
            const here = process.cwd();
            return given ?? here;
          }).pipe(Effect.catch(() => problem("the folder this runs in is gone; pass the repo's full path with --cwd")));
    if (!(yield* directory(asked))) {
      return yield* problem(`no folder ${asked}; pass the repo's checkout with --cwd`);
    }
    const cwd = yield* physical(asked);
    const main = isTrail(issue) ? yield* trailMain(cwd) : ((yield* mainOf(cwd)) ?? cwd);
    const full = yield* titleOf(cwd, main, issue);
    const name = workerName(issue, main);
    const known = yield* hcQuiet(["get", name, "--json"]);
    if (known.exitCode === 0 && at(yield* jsonOf(known.stdout), "state") === "live") {
      return yield* problem(
        `${name} is already running; see it with: hc read ${name}, or end it with: hc kill ${name}`,
      );
    }
    const { data, home } = yield* Paths;
    const brief = `${data}/shep/BACKGROUND.md`;
    const extension = `${data}/shep/pi/background.ts`;
    const { model, extensions } = yield* workerProfile;
    if (!(yield* readable(brief)) || !(yield* readable(extension))) {
      return yield* problem("background profile is missing; run bercail update");
    }
    if (!model) {
      return yield* problem(
        "no GPT, Fable or lead model for background Shep; check bercail bstack status and run bercail reconfigure",
      );
    }
    const title = full.replace(/\.$/, "");
    const stop = title.endsWith("…") ? "" : ".";
    const [what, read] = isTrail(issue)
      ? [issue, `\`bercail job show ${issue}\` (its body and comments)`]
      : [`beads issue ${issue}`, `\`bd show ${issue}\` (read its comments too)`];
    const agent = yield* (yield* Which).find(`${home}/.local/bin/bercail-desk-agent`);
    const labels = [
      "bercail.role=agent",
      "bercail.shep=bg",
      `bercail.issue=${issue}`,
      `bercail.issue_title=${title}`,
    ].flatMap((label) => ["--label", label]);
    const started = yield* hc([
      "run",
      "--bg",
      "--json",
      "--name",
      name,
      "--cwd",
      cwd,
      "--outlive-parent",
      "--no-notify",
      "--rm",
      ...labels,
      "--",
      "env",
      "-u",
      "ANTHROPIC_API_KEY",
      "-u",
      "ANTHROPIC_BASE_URL",
      "-u",
      "ANTHROPIC_AUTH_TOKEN",
      "-u",
      "BERCAIL_SHEP_INBOX",
      "BERCAIL_ROLE=shep-bg",
      `BERCAIL_ISSUE=${issue}`,
      `BERCAIL_BG_BRIEF=${brief}`,
      `BERCAIL_SHEP_STATE=${yield* stateDir}`,
      `BERCAIL_BG_MAIN=${main}`,
      `BERCAIL_ISSUE_TITLE=${title}`,
      "TERM=xterm-256color",
      "COLORTERM=truecolor",
      Option.getOrElse(agent, () => "bercail-desk-agent"),
      "--prompt",
      `Your job is ${what}: ${title}${stop} Run ${read} and do exactly what it describes, then stop.`,
      "pi",
      "--model",
      model,
      ...extensions.flatMap((path) => ["-e", path]),
      "-e",
      extension,
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "--no-approve",
      "--tools",
      "read,grep,find,ls,bash,shep_wait,web_search,web_ask",
      "--system-prompt",
      brief,
    ]);
    if (started.exitCode === 127) {
      return yield* problem(`could not run hc to start ${name}; check that it is on PATH`);
    }
    if (started.exitCode !== 0) {
      return yield* problem(`hc could not start ${name}; its error is above`);
    }
    const said = yield* jsonOf(started.stdout);
    if (said === undefined) {
      return yield* problem(`hc started ${name} but did not answer in JSON; see it with: hc read ${name}`);
    }
    const [address, named, folder] = ["address", "name", "cwd"].map((key) => at(said, key) ?? null);
    const limited = yield* modelLimit(model);
    yield* Console.log(JSON.stringify({ address, name: named, cwd: folder, issue, issue_title: title, limited }));
  });
