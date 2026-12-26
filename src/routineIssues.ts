// The issues routine offers one job at a time. A manual desk on that job
// doesn't take the slot: both the Start card's token and the desk must match.
import { Effect, Schema } from "effect";
import { OptionalLocks } from "./git.ts";
import { job } from "./jobs/show.ts";
import { isTrail } from "./jobs/trails.ts";
import { nullable } from "./json.ts";
import { failed } from "./routineList.ts";
import { epoch, LEDGER, load, readyCards, readyQueue, readyRepo, source } from "./routineReady.ts";
import { now, validEntry } from "./routineRun.ts";
import { bdIssue } from "./shep/context.ts";

const Task = Schema.Struct({
  creation: Schema.optional(
    Schema.Struct({
      id: Schema.Union([Schema.NonEmptyString, Schema.Finite]),
      status: Schema.optional(Schema.String),
      result: Schema.optional(Schema.Struct({ desk: Schema.NonEmptyString })),
    }),
  ),
});
const Bead = Schema.Struct({
  id: Schema.NonEmptyString,
  metadata: nullable(Schema.Struct({ bercail_task: nullable(Task) })),
});

const creationOf = (main: string, issue: string, desk: string) =>
  Effect.gen(function* () {
    const task = isTrail(issue)
      ? yield* Schema.decodeUnknownEffect(Schema.NullOr(Task))(
          (yield* job(main, issue).pipe(Effect.timeout(20_000))).record,
        )
      : (yield* Schema.decodeUnknownEffect(Bead)(yield* bdIssue(main, issue))).metadata?.bercail_task;
    const creation = task?.creation;
    if (creation && !creation.result && creation.status !== "creating" && creation.status !== "unknown") {
      return yield* Effect.fail("missing desk");
    }
    return creation;
  }).pipe(source(`could not check which dispatch started ${desk} on ${issue}`));

export const issuesContext = (name: string) =>
  Effect.gen(function* () {
    const { entry, file } = yield* validEntry(name);
    if (entry.run !== "issues") {
      return yield* failed(`[routine.${name}] in ${file} does not run issues`);
    }
    const time = yield* now;
    const { main, common, live } = yield* readyRepo(name, entry, file);
    const cards = [];
    for (const card of yield* readyCards(common)) {
      if (card.kind !== "planning" || card.topic !== `routine:${name}`) {
        continue;
      }
      const { issue, id, revision, status, answer, withdrawal } = card;
      if (status !== "answered" && status !== "withdrawn") {
        continue;
      }
      const said = status === "answered" ? answer?.choice : "withdrawn";
      const at = epoch((status === "answered" ? answer : withdrawal)?.at ?? "");
      if (said === undefined || at === undefined) {
        return yield* failed(LEDGER);
      }
      cards.push({ issue, token: `${id}@${revision}`, said, at });
    }
    for (const { repo, issue, address } of live) {
      if (!issue || (repo && repo !== main)) {
        continue;
      }
      const starts = cards.filter((card) => card.issue === issue && card.said === "Start");
      if (starts.length) {
        const creation = yield* creationOf(main, issue, address);
        if (creation?.result?.desk === address && starts.some(({ token }) => token === creation.id)) {
          return yield* load(`desk ${address} on ${issue}, which it offered, is still open`);
        }
      }
    }
    yield* readyQueue(main, entry);
    return { entry, main, now: time, desks: live, cards };
  }).pipe(Effect.provideService(OptionalLocks, false));
