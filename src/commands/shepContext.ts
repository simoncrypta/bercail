// The shell forwards the original words after --. Keep usage errors distinct
// from a source that failed after the board or queue started reading.
import { Buffer } from "node:buffer";
import { Cause, Console, Effect, Schema, Stdio, Stream } from "effect";
import { Argument, Command } from "effect/cli";
import { deskRoom, roomAndCards } from "../deskRoom.ts";
import { FileError } from "../files.ts";
import { OptionalLocks } from "../git.ts";
import { compact, parseJson } from "../json.ts";
import { omarchyTheme } from "../omarchy.ts";
import { Paths } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { commonDir } from "../reviewSource.ts";
import { startBackground } from "../shep/background.ts";
import { brief } from "../shep/brief.ts";
import {
  RequireComplete,
  atomic,
  badUsage,
  bd,
  bdIssue,
  deskRepo,
  directory,
  flat,
  mainOf,
  problem,
  queueWait,
  run,
  self,
  short,
  stateDir,
} from "../shep/context.ts";
import { discuss } from "../shep/discuss.ts";
import { history } from "../shep/history.ts";
import { issueId, validBlocker } from "../shep/hold.ts";
import { prepareRun } from "../shep/launch.ts";
import { queue, queueText } from "../shep/queue.ts";
import { settings } from "../shep/settings.ts";
import { backendOf, desks, explorers, handoffs, recordsOf, repoList, repos } from "../shep/sources.ts";
import { store } from "../shep/store.ts";
import { boardText, reposText, startText } from "../shep/views.ts";
import { targetList, todoTargets } from "../todo.ts";
import { todoBoard } from "../todoList.ts";
import { ExitWith, Failed, failAs } from "./failed.ts";
import { webNotice } from "./web.ts";

const showRepos = (arg: string) =>
  Effect.gen(function* () {
    if (arg && arg !== "--json") {
      return yield* badUsage("usage: bercail shep repos [--json]");
    }
    const all = yield* repos();
    if (arg) {
      const summary = all.map(({ path, backend, policy, open, from }) => ({ path, backend, policy, open, from }));
      yield* Console.log(JSON.stringify(summary, null, 2));
    } else {
      yield* Console.log(reposText(all, (yield* Paths).home, yield* stateDir));
    }
  });

const hold = ([id, flag, repo, action, raw, ...blockers]: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const clear = action === "--clear";
    const reason = flat(raw ?? "");
    const valid = clear
      ? raw === undefined
      : action === "--reason" && reason && blockers.length && blockers.every((b) => b !== id && validBlocker(b));
    if (!id || !issueId.test(id) || flag !== "--repo" || !repo || !valid) {
      return yield* badUsage("usage: bercail shep hold ISSUE --repo DIR (--reason TEXT BLOCKER... | --clear)");
    }
    const main = yield* mainOf(repo);
    if (!main || !(yield* directory(`${main}/.beads`))) {
      return yield* problem(`${repo} is not a checkout with beads; pass its checkout with --repo`);
    }
    const issue = yield* bdIssue(main, id);
    if (issue?.id !== id) {
      return yield* problem(`use the full beads issue id in ${main} (bd list --all)`);
    }
    if (!clear && issue.status === "closed") {
      return yield* problem(`${id} is closed; name an open job`);
    }
    const patch = clear
      ? ["--unset-metadata", "bercail_hold"]
      : ["--metadata", compact({ bercail_hold: { reason, blockers } })];
    yield* bd(["update", id, ...patch], main).pipe(
      Effect.catch((error) =>
        problem(`bd update ${id} failed: ${error.stderr?.trim() || error.message}; check bd show ${id}`),
      ),
    );
    yield* Console.log(`${id}: ${clear ? "hold cleared" : `held for ${blockers.join(", ")}`}`);
  });

const warn = (path: string, fallback: string) => () =>
  Console.error(`bercail shep: could not write ${path}; ${fallback}`);

const writeContext = (file: string) =>
  Effect.gen(function* () {
    const all = yield* repos();
    const { home } = yield* Paths;
    const targets = yield* todoTargets.pipe(
      Effect.map((found) => targetList(found, home)),
      Effect.orElseSucceed(() => undefined),
    );
    yield* atomic(file, startText(all, targets, home));
  });

const queueSnapshot = (repo: string, json: boolean, seconds: number) =>
  Effect.gen(function* () {
    const main = repo ? yield* mainOf(repo) : "";
    if (main === undefined) {
      return yield* problem(`${repo} is not a git checkout`);
    }
    const live = yield* desks(seconds);
    const rows = yield* handoffs;
    const known = main ? [{ path: main }] : yield* repoList(live, rows);
    const backends = yield* Effect.forEach(
      known,
      ({ path }) =>
        Effect.gen(function* () {
          return { path, backend: yield* backendOf(path) };
        }),
      { concurrency: 8 },
    );
    const snapshot = yield* queue(backends, live, yield* recordsOf(rows), main);
    const text = json ? compact(snapshot) : queueText(snapshot, (yield* Paths).home);
    if (text) {
      yield* Console.log(text);
    }
  });

// The seconds a todo target gets, and what they leave the rest of the board after
// them: a list that does not answer costs its own line, not the board.
const TODO_WAIT = 10;
const TODO_SPARE = 3;

// Match JSON.stringify, including escaped surrogates that jq rejects.
const decisionRecord = (text: string) => parseJson(text).pipe(Effect.orElseSucceed(() => undefined));

// waiting --board writes the unchecked block, then [line number, checked line]
// as each check finishes. A timeout can cut the last JSON record in two.
const boardDecisions = (bin: string, seconds: number) =>
  Effect.gen(function* () {
    const output = yield* run(bin, ["shep", "question", "waiting", "--board"], undefined, seconds * 1000).pipe(
      Effect.catch((error) => Effect.succeed(error.status === 124 ? (error.stdout ?? "") : "")),
    );
    const [first, ...updates] = output.split("\n");
    const block: unknown = yield* decisionRecord(first ?? "");
    if (!Schema.is(Schema.Array(Schema.String))(block) || block[0] !== "Decisions:") {
      return "";
    }
    const lines = [...block];
    for (const update of updates) {
      const row = yield* decisionRecord(update);
      if (Array.isArray(row) && typeof row[0] === "number" && typeof row[1] === "string") {
        lines[row[0]] = row[1];
      }
    }
    return lines.join("\n");
  });

const boardSources = Effect.gen(function* () {
  const live = yield* desks();
  const rows = yield* handoffs;
  return { live, all: yield* repos({ live, rows }), rec: yield* recordsOf(rows) };
});

// Home needs the board's job identities, not its todos, decisions or review queue.
const boardJobs = Effect.gen(function* () {
  const { live, all, rec } = yield* boardSources.pipe(Effect.provideService(RequireComplete, true));
  const desksByJob = new Set<string>();
  const orphans = [];
  for (const d of live) {
    if (!d.issue) {
      continue;
    }
    const project = deskRepo(d, rec);
    desksByJob.add(`${project}\u001f${d.issue}`);
    if (d.space && d.missing_folder) {
      orphans.push({
        terminal: d.address,
        space: d.space,
        issue: d.issue,
        folder: d.missing_folder,
        project: project || null,
      });
    }
  }
  const groups = yield* Effect.forEach(
    all,
    ({ path, issues, backend, beads, entire }) =>
      Effect.gen(function* () {
        if (!backend || (issues === null && (beads || entire))) {
          return yield* new FileError({ message: `cannot read the jobs of ${path}` });
        }
        // Match boardText: a gone desk alone doesn't make a backlog issue a job.
        const jobs = (issues ?? []).filter(
          (i) =>
            i.hold || i.status === "in_progress" || i.status === "blocked" || desksByJob.has(`${path}\u001f${i.id}`),
        );
        if (!jobs.length) {
          return [];
        }
        const common = yield* commonDir(path, false);
        if (!common.ok || !common.out.startsWith("/")) {
          return yield* new FileError({ message: `cannot read the Git folder of ${path}` });
        }
        return jobs.map(({ id, title }) => ({ repo: common.out, project: path, issue: id, title }));
      }),
    { concurrency: 8 },
  );
  yield* Console.log(compact({ jobs: groups.flat(), ...(orphans.length ? { orphans } : null) }));
}).pipe(failAs("bercail shep"));

const boardSnapshot = (seconds: number) =>
  Effect.gen(function* () {
    const bin = yield* self;
    const checks = 4 + Math.max(0, seconds - 10);
    // Keep each answer as it arrives: the board deadline can interrupt the other read.
    let decisions = "";
    let review: string | undefined;
    const printTail = () => {
      const ledger =
        decisions ||
        `Decisions: UNKNOWN (the ledger could not be read, or its cards checked within ${checks}s; the Decisions panel shows them)`;
      const text = review ?? `Review queue: UNKNOWN (status sources failed or exceeded ${seconds}s)`;
      return Console.log(text ? `${ledger}\n${text}` : ledger);
    };
    // Board and queue share the same desk details, issue lists and trail pages.
    yield* Effect.all(
      [
        Effect.gen(function* () {
          decisions = yield* boardDecisions(bin, checks);
        }),
        Effect.gen(function* () {
          const { home } = yield* Paths;
          // The todos beside the desks and repos: neither waits on the other's time.
          const [{ live, all, rec }, todos, explore, web] = yield* Effect.all(
            [boardSources, todoBoard(Math.max(1, Math.min(TODO_WAIT, seconds - TODO_SPARE))), explorers, webNotice],
            { concurrency: "unbounded" },
          );
          const room = yield* deskRoom(live.filter((desk) => desk.issue !== null).length);
          // Compaction keeps the part that arrived before a timeout.
          yield* Console.log(`Desk room: ${yield* roomAndCards(room)}`);
          if (web) {
            yield* Console.log(web);
          }
          if (explore.length > 0) {
            const each = explore.map((t) => `${t.address} (${short(t.cwd, home)})`);
            yield* Console.log(`Explore sessions on main checkouts, not desks: ${each.join(", ")}`);
          }
          yield* Console.log(boardText(all, live, rec, todos, home));
          const routine = yield* run(bin, ["shep", "board-routines"], undefined, seconds * 1000);
          if (routine) {
            yield* Console.log(routine);
          }
          review = yield* queue(all, live, rec, "").pipe(
            Effect.map((q) => queueText(q, home)),
            Effect.orElseSucceed(() => undefined),
          );
        }),
      ],
      { concurrency: "unbounded", discard: true },
    ).pipe(Effect.onInterrupt(printTail));
    yield* printTail();
    if (review === undefined) {
      return yield* new Failed();
    }
  });

const snapshot = (verb: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const board = verb.startsWith("board");
    if (board && args.length && !(verb === "board" && args.length === 1 && args[0] === "--json")) {
      return yield* badUsage("usage: bercail shep board [--json]");
    }
    let json = false;
    let repo = "";
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--json") {
        json = true;
      } else if (arg === "--repo") {
        repo = args[++i] ?? "";
      } else if (arg.startsWith("--repo=")) {
        repo = arg.slice(7);
      } else {
        return yield* badUsage("usage: bercail shep queue [--repo DIR] [--json]");
      }
    }
    const seconds = board ? Number((yield* variable("BERCAIL_SHEP_BOARD_WAIT")) ?? 10) : yield* queueWait;
    const read = Effect.gen(function* () {
      if (board) {
        return yield* json ? boardJobs : boardSnapshot(seconds);
      }
      return yield* queueSnapshot(repo, json, seconds);
    }).pipe(Effect.mapError(() => new Failed()));
    if (verb.endsWith("-snapshot")) {
      return yield* read;
    }
    const result = yield* read.pipe(Effect.timeout(seconds * 1000), Effect.result);
    if (result._tag === "Failure") {
      const error = `status sources failed or exceeded ${seconds}s`;
      if (board) {
        yield* Console.error(`Board incomplete: UNKNOWN (${error}); dispatch is not gated on this snapshot.`);
      } else if (json) {
        yield* Console.log(
          JSON.stringify({
            schema: "bercail.queue/v1",
            status: "unknown",
            items: null,
            repos: null,
            error: `${error}; not a dispatch gate`,
          }),
        );
      } else {
        yield* Console.error(`Review queue: UNKNOWN (${error}); accepted work can still dispatch.`);
      }
      return yield* new ExitWith({
        code: Cause.isTimeoutError(result.failure) ? 124 : 1,
      });
    }
  });

const context = (verb: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    switch (verb) {
      case "bg":
        return yield* startBackground(args);
      case "brief":
        return yield* brief(args);
      case "history":
        return yield* history(args);
      case "hold":
        return yield* hold(args);
      case "discuss":
        return yield* discuss(args[0] ?? "");
      case "repos":
        return yield* showRepos(args[0]);
      case "board":
      case "queue":
      case "queue-snapshot":
      case "board-snapshot":
        return yield* snapshot(verb, args);
      case "remember":
      case "list":
      case "forget":
      case "mistake":
        return yield* store(verb, args);
      case "start": {
        // Load the CLI once. Neither write may keep the other or Pi from starting.
        const state = yield* stateDir;
        const launch = yield* prepareRun(state, yield* omarchyTheme());
        if (!launch) {
          return;
        }
        const { argv, model, extensions } = launch;
        const file = `${state}/workspace/.pi/settings.json`;
        const prompt = `${state}/context.md`;
        yield* Effect.all(
          [
            settings(file, Number(args[0]), model, extensions).pipe(
              failAs("bercail shep"),
              Effect.catch(warn(file, "Pi's compaction defaults apply")),
            ),
            writeContext(prompt).pipe(failAs("bercail shep"), Effect.catch(warn(prompt, "Shep starts without it"))),
          ],
          { concurrency: "unbounded", discard: true },
        );
        const bytes = Buffer.from(`${argv.join("\0")}\0`);
        return yield* Stream.run(Stream.make(bytes), (yield* Stdio.Stdio).stdout({ endOnDone: false })).pipe(
          failAs("bercail shep"),
        );
      }
      // Other Bash areas still consume these projections directly.
      case "desks":
        return yield* Console.log(compact(yield* desks().pipe(Effect.mapError(() => new Failed()))));
      case "bd-issue": {
        const one = yield* bdIssue(args[0], args[1], Number(args[2]), Number(args[3]));
        if (!one) {
          return yield* new ExitWith({ code: 1 });
        }
        return yield* Console.log(compact(one));
      }
      default:
        return yield* badUsage("unknown context command");
    }
  });

export const contextCommand = Command.make(
  "context",
  { verb: Argument.String("verb"), args: Argument.String("arg").pipe(Argument.variadic()) },
  ({ verb, args }) => context(verb, args).pipe(Effect.provideService(OptionalLocks, false)),
);
