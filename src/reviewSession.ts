// The review desk: one Pi session a stack, in its review space's desk. This finds the
// desk that has it, or starts one, and never takes over a desk at the person's work.
import { randomUUID } from "node:crypto";
import { Effect, Schema } from "effect";
import { Failed } from "./commands/failed.ts";
import { makeDirectory, remove } from "./files.ts";
import { hc, spaceDesk, spaceShell } from "./herdr.ts";
import { at, jsonOf, pretty } from "./json.ts";
import { writeWhole } from "./notify/inbox.ts";
import { Paths } from "./platform/capabilities.ts";
import { variable } from "./platform/env.ts";
import { saved } from "./reviewCard.ts";
import { deskRecord, deskReviewer, isLive, refuse, reviewerArgv } from "./reviewDesk.ts";
import { withReviewLock } from "./reviewLock.ts";
import { reviewSpace } from "./reviewSpace.ts";

// The stack's session id, minted on first use: a desk started again resumes it.
const sessionOf = (stack: string) =>
  Effect.gen(function* () {
    const file = `${stack}/desk.json`;
    const id = at(yield* saved(file, Schema.Unknown), "session_id");
    if (typeof id === "string" && id) {
      return id;
    }
    const session = randomUUID();
    yield* writeWhole(stack, "desk.json.", file, `${pretty({ session_id: session })}\n`).pipe(
      Effect.catch(() => refuse(`cannot write ${file}`)),
    );
    return session;
  });

// Ends the terminal OLD, whose Pi has quit, or refuses.
const retire = (old: string, state: unknown, quit: boolean) =>
  Effect.gen(function* () {
    if (state !== "idle" && state !== "done") {
      return yield* refuse(`review desk ${old} is working; let it finish before opening the review session`);
    }
    if (!quit) {
      return yield* refuse(
        `cannot verify review desk ${old}; /quit Pi when idle and close that terminal before reopening the stack`,
      );
    }
    for (const verb of ["kill", "rm"]) {
      if ((yield* hc([verb, old])).exitCode !== 0) {
        return yield* new Failed();
      }
    }
  });

// In the stack dir, so Pi reads no project config from the reviewed repo and its
// session lives with the stack.
const start = (stack: string, space: string, session: string, argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const shell = yield* spaceShell(space);
    if (!shell) {
      return yield* refuse("the review space has no shell to parent its desk");
    }
    yield* makeDirectory(`${stack}/desk/inbox`, { recursive: true }).pipe(Effect.ignore);
    yield* remove(`${stack}/desk/pi.json`).pipe(Effect.ignore);
    const agent = (yield* variable("BERCAIL_DESK_AGENT")) ?? `${(yield* Paths).home}/.local/bin/bercail-desk-agent`;
    const labels = ["bercail.role=agent", `bercail.space=${space}`, `bercail.review.session=${session}`];
    const run = ["run", "--bg", "--keep", "--outlive-parent", "--no-notify", "--parent", shell, "--cwd", stack];
    const pi = [agent, ...argv, "--session-dir", `${stack}/sessions`, "--session-id", session];
    const args = [...run, ...labels.flatMap((label) => ["--label", label]), ...pi];
    if ((yield* hc(args, { TERM: "xterm-256color", COLORTERM: "truecolor" })).exitCode !== 0) {
      return yield* refuse(`could not attach the review desk to ${session}`);
    }
    for (let i = 0; i < 120; i++) {
      if (yield* deskRecord(stack)) {
        return;
      }
      yield* Effect.sleep("500 millis");
    }
    return yield* refuse("the review desk did not start Pi; see its terminal in the review space");
  });

// The session's id, once the desk's Pi runs it as the deployed reviewer. GIVEN is the
// review space, or "" for the one on the worktree WT.
export const deskSession = (helper: string, profile: string, stack: string, wt: string, given: string) =>
  Effect.gen(function* () {
    const argv: ReadonlyArray<string> = yield* reviewerArgv(helper, profile);
    const open = Effect.gen(function* () {
      const space = given || (yield* reviewSpace(stack, wt));
      const old = yield* spaceDesk(space);
      if (old === undefined) {
        return yield* refuse(
          `cannot tell whether space ${space} already has a review desk; check hc ls --label bercail.space=${space} before reopening the stack`,
        );
      }
      const session = yield* sessionOf(stack);
      const facts = old ? yield* hc(["get", old, "--json"]) : undefined;
      if (facts?.exitCode) {
        return yield* refuse(`could not inspect the review desk ${old}`);
      }
      const said = yield* jsonOf(facts?.stdout ?? "");
      // No record, or one that cannot be read, is not evidence that Pi quit.
      const record = yield* deskRecord(stack);
      const live = record !== undefined && (yield* isLive(record));
      if (!old || !live || at(at(said, "labels"), "bercail.review.session") !== session) {
        if (old) {
          yield* retire(old, at(at(said, "status"), "state"), record !== undefined && !live);
        }
        yield* start(stack, space, session, argv);
      }
      yield* deskReviewer(helper, profile, stack, session);
      return session;
    });
    return yield* withReviewLock(`${stack}/desk-init`, 30, "the review desk is busy starting", open);
  });
