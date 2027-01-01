// Reads that gate a routine's offer. Only load is 75. Returning no finding
// on a failed read would drop its hash and resend it as new on the next run.
import { Console, Effect, FileSystem, Schema } from "effect";
import { ExitWith } from "./commands/failed.ts";
import { deskRoom, roomText } from "./deskRoom.ts";
import { readText, realPath, sourceExists } from "./files.ts";
import { jsonOf, nullable } from "./json.ts";
import { fromIso } from "./land.ts";
import { Paths } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { tilde } from "./repo.ts";
import { commonDir } from "./reviewSource.ts";
import { failed } from "./routineList.ts";
import type { RoutineEntry } from "./routines.ts";
import { directory, mainOf, quiet, state, stateDir } from "./shep/context.ts";
import { ledgerExists } from "./shep/ledger.ts";
import { queue } from "./shep/queue.ts";
import { backendOf, desks, records } from "./shep/sources.ts";
import { shepQuestion } from "./shepQuestion.ts";

export const source =
  (why: string) =>
  <A, E, R>(read: Effect.Effect<A, E, R>) =>
    Effect.catchCause(read, () => failed(why));

export const load = (why: string) => Console.error(why).pipe(Effect.andThen(Effect.fail(new ExitWith({ code: 75 }))));

// Keep fractions and offsets when ordering bd timestamps and timing a Not now.
const TIME = /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}:\d{2}:\d{2})(\.\d+)?(?:[Zz]|([+-]\d{2}):(\d{2}))$/;
export const epoch = (time: string) => {
  const [, day, clock, fraction = "0", hours = "+00", minutes = "0"] = TIME.exec(time) ?? [];
  const at = fromIso(`${day}T${clock}Z`);
  const offset = Math.abs(Number(hours)) * 3600 + Number(minutes) * 60;
  return at === undefined ? undefined : at + Number(fraction) - (hours.startsWith("-") ? -offset : offset);
};

export const readyRepo = (name: string, entry: RoutineEntry, config: string) =>
  Effect.gen(function* () {
    const repo = tilde((yield* Paths).home, String(entry.repo));
    const main = yield* mainOf(repo);
    if (main === undefined) {
      return yield* failed(`${repo} is not a git checkout; fix repo in [routine.${name}] of ${config}`);
    }
    // A card identifies the repo by its physical git directory, never a fallback spelling.
    const dir = yield* commonDir(main, true);
    const why = `git could not name the git dir of ${main}`;
    if (!dir.ok || !(yield* directory(dir.out))) {
      return yield* failed(why);
    }
    const common = yield* realPath(dir.out).pipe(source(why));
    const live = yield* desks().pipe(source("hc did not list the desks"));
    const room = yield* deskRoom(live.filter(({ issue }) => issue !== null).length).pipe(
      source("could not read the room for another desk"),
    );
    if (room.desks === 0) {
      return yield* load(roomText(room));
    }

    return { main, common, live, room };
  });

export const routineQueueWait = Effect.map(variable("BERCAIL_SHEP_QUEUE_WAIT"), (value) => Number(value || 30));

// A desk may have finished since the room check. The queue takes its own snapshot.
export const readyQueue = (main: string, entry: RoutineEntry) =>
  Effect.gen(function* () {
    const seconds = yield* routineQueueWait;
    const { over, lines, budget } = yield* Effect.gen(function* () {
      const current = yield* desks(seconds);
      const snapshot = yield* queue([{ path: main, backend: yield* backendOf(main) }], current, yield* records, main);
      return yield* Effect.fromNullishOr(snapshot.repo);
    }).pipe(
      Effect.timeout(seconds * 1000),
      source(`the review queue of ${main} could not be read (bercail shep queue --repo ${main} --json)`),
    );
    if (over && entry.review_budget_mode !== "advisory") {
      return yield* load(`${lines} lines wait on review in ${main}, over its budget of ${budget}`);
    }
    return over;
  });

const text = nullable(Schema.String);
const Card = Schema.Struct({
  id: Schema.String,
  revision: Schema.Finite,
  kind: Schema.String,
  status: Schema.String,
  target: Schema.Struct({ repo: text, issue: text, topic: text }),
  answer: nullable(Schema.Struct({ choice: Schema.String, at: Schema.String })),
  withdrawal: nullable(Schema.Struct({ at: Schema.String })),
});
export const LEDGER = "the question ledger could not be read (bercail shep questions --json --all)";
export const readyCards = (common: string) =>
  Effect.gen(function* () {
    const file = `${yield* stateDir}/questions.json`;
    const present = yield* ledgerExists(file);
    const fs = yield* FileSystem.FileSystem;
    if (present && (yield* fs.stat(file)).type !== "File") {
      return yield* failed(LEDGER);
    }
    // The CLI reopens the path under its lock. Bound that read in case the file changed.
    const { code, stdout } = yield* shepQuestion(["json"]).pipe(quiet, Effect.timeout("30 seconds"));
    const decode = Schema.decodeUnknownEffect(Schema.Struct({ questions: Schema.Array(Card) }));
    const { questions } = yield* decode(code === 0 ? yield* jsonOf(stdout) : undefined);
    // The store also returns an empty snapshot on ENOENT, even after a prior decision.
    if (present && questions.length === 0 && !(yield* sourceExists(file))) {
      return yield* failed(LEDGER);
    }
    return questions.flatMap(({ target: { repo, issue, topic }, ...card }) =>
      repo === common && issue ? [{ ...card, issue, topic: topic ?? "" }] : [],
    );
  }).pipe(source(LEDGER));

// The board skips bad lines. Here one could hold the issue we are about to offer.
const handoff = Schema.decodeUnknownEffect(Schema.Struct({ path: Schema.NonEmptyString, issue: text, repo: text }));
export const readyHanded = (main: string, ids: ReadonlySet<string>) =>
  Effect.flatMap(state, (dir) => {
    const file = `${dir}/handoffs.jsonl`;
    return Effect.gen(function* () {
      const handed = new Set<string>();
      const rows = (yield* sourceExists(file)) ? yield* readText(file) : "";
      for (const line of rows.split("\n").filter(Boolean)) {
        const { path, issue, repo } = yield* handoff(yield* jsonOf(line));
        if (path.includes("\0") || repo?.includes("\0") || issue?.includes("\0")) {
          return yield* Effect.fail("invalid handoff");
        }
        if (issue && ids.has(issue)) {
          const owner = (yield* mainOf(path, repo ?? "")) ?? repo;
          if (!owner || owner === main) {
            handed.add(issue);
          }
        }
      }
      return handed;
    }).pipe(source(`could not read ${file}`));
  });
