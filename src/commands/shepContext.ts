// The shell forwards the original words after --. Keep usage errors distinct
// from a source that failed after the board or queue started reading.
import { Cause, Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";
import { OptionalLocks } from "../git.ts";
import { compact, parseJson } from "../json.ts";
import { at, hc, isArray, isObject, or, text } from "../notify/lookups.ts";
import { Paths } from "../platform/capabilities.ts";
import { variable } from "../platform/env.ts";
import { brief } from "../shep/brief.ts";
import { atomic, badUsage, bd, bdIssue, mainOf, problem, queueWait, run, self, stateDir } from "../shep/context.ts";
import { queue, queueText } from "../shep/queue.ts";
import { settings } from "../shep/settings.ts";
import { backendOf, desks, handoffs, recordsOf, repoList, repos } from "../shep/sources.ts";
import { rules, store } from "../shep/store.ts";
import { boardText, reposText, startText } from "../shep/views.ts";
import { ExitWith, Failed, failAs } from "./failed.ts";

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

const warn = (path: string, fallback: string) => () =>
  Console.error(`bercail shep: could not write ${path}; ${fallback}`);

const writeContext = (file: string) =>
  Effect.gen(function* () {
    const all = yield* repos();
    const targets = yield* run(yield* self, ["todo", "target", "list"], undefined, 10_000).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    yield* atomic(file, startText(all, targets, yield* rules, (yield* Paths).home));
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

const boardSnapshot = (seconds: number) =>
  Effect.gen(function* () {
    const bin = yield* self;
    const checks = 4 + Math.max(0, seconds - 10);
    // The ledger checks run alongside the desk scan. Board and queue share the
    // same desk details, issue lists and trail pages, not two views of a job.
    const [decisions, review] = yield* Effect.all(
      [
        run(bin, ["shep", "question", "waiting"], undefined, checks * 1000).pipe(Effect.orElseSucceed(() => "")),
        Effect.gen(function* () {
          const { home } = yield* Paths;
          const live = yield* desks();
          const rows = yield* handoffs;
          const all = yield* repos(live, rows);
          const rec = yield* recordsOf(rows);
          const todos = yield* parseJson(yield* run(bin, ["shep", "board-todos"], undefined, seconds * 1000));
          // Compaction keeps the part that arrived before a timeout.
          yield* Console.log(boardText(all, live, rec, todos, home));
          const routine = yield* run(bin, ["shep", "board-routines"], undefined, seconds * 1000);
          if (routine) {
            yield* Console.log(routine);
          }
          return yield* queue(all, live, rec, "").pipe(
            Effect.map((q) => queueText(q, home)),
            Effect.orElseSucceed(() => undefined),
          );
        }),
      ],
      { concurrency: "unbounded" },
    );
    const ledger =
      decisions ||
      `Decisions: UNKNOWN (the ledger could not be read, or its cards checked within ${checks}s; the Decisions panel shows them)`;
    yield* Console.log(review ? `${ledger}\n${review}` : ledger);
    if (review === undefined) {
      return yield* new Failed();
    }
  });

const snapshot = (verb: string, args: ReadonlyArray<string>, routineWait?: number) =>
  Effect.gen(function* () {
    const board = verb.startsWith("board");
    if (board && args.length) {
      return yield* badUsage("usage: bercail shep board");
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
    const seconds = board
      ? Number((yield* variable("BERCAIL_SHEP_BOARD_WAIT")) ?? 10)
      : (routineWait ?? (yield* queueWait));
    const read = Effect.gen(function* () {
      if (board) {
        return yield* boardSnapshot(seconds);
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

const backgroundSheps = Effect.gen(function* () {
  const terminals = at(yield* hc("ls", "--json", "--label", "bercail.shep=bg"), "terminals");
  const workers = isArray(terminals) ? terminals : isObject(terminals) ? Object.values(terminals) : [];
  const none = "background Sheps: none";
  const rows: Array<string> = [];
  for (const worker of workers) {
    // As in jq, a bad field access discards the whole listing, not just one row.
    if (worker !== null && !isObject(worker)) {
      return none;
    }
    if (worker?.state !== "live") {
      continue;
    }
    const status = worker.status ?? {};
    const labels = worker.labels ?? {};
    if (!isObject(status) || !isObject(labels)) {
      return none;
    }
    const address = worker.address ?? null;
    const name = text(or(worker.name, address));
    const issue = text(or(labels["bercail.issue"], "?"));
    const title = text(or(labels["bercail.issue_title"], ""));
    rows.push(`- ${name} (${text(address)}) ${text(or(status.state, "?"))}: ${issue} ${title}`);
  }
  return rows.length ? `background Sheps:\n${rows.join("\n")}` : none;
});

const context = (verb: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    switch (verb) {
      case "brief":
        return yield* brief(args);
      case "repos":
        return yield* showRepos(args[0]);
      case "routine-queue":
        return yield* snapshot("queue", args.slice(1), Number(args[0]));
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
        const file = `${args[0]}/workspace/.pi/settings.json`;
        const prompt = `${args[0]}/context.md`;
        return yield* Effect.all(
          [
            settings(file, Number(args[1]), args[2] ?? "", args.slice(3)).pipe(
              failAs("bercail shep"),
              Effect.catch(warn(file, "Pi's compaction defaults apply")),
            ),
            writeContext(prompt).pipe(failAs("bercail shep"), Effect.catch(warn(prompt, "Shep starts without it"))),
          ],
          { concurrency: "unbounded", discard: true },
        );
      }
      // Other Bash areas still consume these projections directly.
      case "bg-list":
        return yield* Console.log(yield* backgroundSheps);
      case "desks":
        return yield* Console.log(compact(yield* desks().pipe(Effect.mapError(() => new Failed()))));
      case "repo-list": {
        for (const row of yield* repoList()) {
          yield* Console.log(`${row.path}\t${row.from.join(",")}`);
        }
        return;
      }
      case "bd-issue": {
        const one = yield* bdIssue(args[0], args[1], Number(args[2]), Number(args[3]));
        if (!one) {
          return yield* new ExitWith({ code: 1 });
        }
        return yield* Console.log(compact(one));
      }
      case "bd": {
        const result = yield* bd(args.slice(2), args[0], Number(args[1])).pipe(Effect.result);
        if (result._tag === "Failure") {
          if (result.failure.stderr) {
            yield* Console.error(result.failure.stderr.replace(/\n+$/, ""));
          }
          return yield* new ExitWith({ code: result.failure.status ?? 1 });
        }
        if (result.success) {
          yield* Console.log(result.success);
        }
        return;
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
