// --wait-ready: once a new desk started, wait for its Pi, then retry the
// request, which binds that session as the owner and queues the message there.
// Shep gets one answer instead of sleeping and retrying.
import { join } from "node:path";
import { Clock, Effect, Schema } from "effect";
import { readJson } from "../files.ts";
import { decodeFields, loose, messageOf } from "../json.ts";
import { variable } from "../platform/env.ts";
import { Spawned } from "./create.ts";
import type { Answer } from "./create.ts";
import { dispatch } from "./dispatch.ts";
import { DryRun, state } from "./host.ts";

const READY_SECONDS = 60;

const DeskRecord = Schema.Struct({
  pid: Schema.optional(Schema.Unknown),
  session: loose(Schema.String),
  follow_up: Schema.optional(Schema.Unknown),
});
const Claim = Schema.Struct({ sessions: loose(Schema.Array(Schema.Unknown)) });

// The new desk's Pi is up once its record and its open-session claim name the
// session handoff-spawn pinned: what verify reads.
const up = (desk: string, session: string) =>
  Effect.gen(function* () {
    const r = yield* Effect.flatMap(
      readJson(join(yield* state, "desk-sessions", `${desk}.json`)),
      decodeFields(DeskRecord, "no desk record"),
    );
    const runtime = String(yield* variable("XDG_RUNTIME_DIR"));
    const claim = yield* Effect.flatMap(
      readJson(join(runtime, "bercail/open-sessions", `${String(r.pid)}.json`)),
      decodeFields(Claim, "no session claim"),
    );
    return r.session === session && r.follow_up === 1 && !!claim.sessions?.includes(session);
  }).pipe(Effect.orElseSucceed(() => false));

export const taskCommand = (input: unknown, flags: { readonly waitReady: boolean; readonly dryRun: boolean }) =>
  Effect.gen(function* () {
    const done = yield* dispatch(input).pipe(Effect.provideService(DryRun, flags.dryRun));
    if (flags.dryRun) {
      const answer: Answer = { dry_run: true, ...done };
      return answer;
    }
    if (!flags.waitReady || done.status !== "started") {
      return done;
    }
    const creation = yield* decodeFields(Spawned, "handoff-spawn's answer cannot be read")(done.creation);
    const desk = String(creation.desk);
    const session = String(creation.session);
    const until = (yield* Clock.currentTimeMillis) + READY_SECONDS * 1000;
    while (!(yield* up(desk, session))) {
      if ((yield* Clock.currentTimeMillis) >= until) {
        const answer: Answer = {
          ...done,
          ready: false,
          next: `desk ${desk}'s Pi did not claim its session in ${READY_SECONDS}s; retry this requestId once it is up`,
        };
        return answer;
      }
      yield* Effect.sleep("250 millis");
    }
    // The desk exists either way: a refused binding keeps the creation's answer.
    const queued = yield* dispatch(input).pipe(Effect.result);
    if (queued._tag === "Failure") {
      const answer: Answer = {
        ...done,
        ready: false,
        next: `the message was not queued: ${messageOf(queued.failure)}`,
      };
      return answer;
    }
    const { retry: _, ...rest } = queued.success;
    const answer: Answer = { ...done, ...rest, ready: true };
    return answer;
  });
