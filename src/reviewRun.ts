// review-pr run with no PR named: a pass for each PR of the stack that waits for one, all
// at once. Each is a review-pr run of its own.
import { randomUUID } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Console, Effect, Schema } from "effect";
import { die } from "./commands/config.ts";
import { Failed } from "./commands/failed.ts";
import { hasHelper, herdrQuiet } from "./herdr.ts";
import { pretty, savedJson } from "./json.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { untrapSignals } from "./platform/signals.ts";
import { reviewLock, saved } from "./reviewCard.ts";
import { deskSession } from "./reviewSession.ts";
import { savedStack } from "./reviewState.ts";
import { stoppable } from "./reviewTurn.ts";

// An unreadable display field must not cause a ready pass to run again.
const Ready = Schema.Struct({ status: Schema.Literal("ready") });

// The PRs of STACK that wait for a pass: not thin, not ready, and none running. The whole
// stack is checked before any starts.
export const eligiblePasses = (stack: string) =>
  Effect.gen(function* () {
    const data = yield* savedStack(`${stack}/stack.json`);
    if (!data?.prs.length) {
      return yield* new Failed();
    }
    const seen = new Set<number>();
    const passes = [];
    for (const { number, head_sha: sha, thin } of data.prs) {
      if (!thin || number <= 0 || seen.has(number) || sha.includes("\0")) {
        return yield* new Failed();
      }
      seen.add(number);
      const dir = `${stack}/pr-${number}/${sha}`;
      if (thin.length || (yield* reviewLock(`${dir}/pass.lock`)) === "live") {
        continue;
      }
      if (!(yield* saved(`${dir}/run.json`, Ready))) {
        passes.push({ number, sha });
      }
    }
    return passes;
  });

// A file that is gone when its last user is. A pass that outlives this program still has
// somewhere to print, which a pipe would not be.
const unnamed = async () => {
  const path = `${tmpdir()}/review-run-${randomUUID()}`;
  const file = await open(path, "wx+", 0o600);
  await unlink(path);
  return file;
};

// The exit status of a pass, and the run.json it printed, if any.
const pass = (stack: string, self: string, number: number, sha: string) =>
  Effect.acquireUseRelease(
    Effect.promise(() => Promise.all([unnamed(), open("/dev/null", "r+")])),
    ([out, nothing]) =>
      Effect.gen(function* () {
        // BERCAIL_ROOT is this program's own.
        const { BERCAIL_ROOT: _, ...env } = yield* (yield* Env).vars;
        // As a shell's background job: a Ctrl-C is for the run, not for its passes.
        const job = `trap '' INT QUIT; exec "$@" </dev/null`;
        const args = [self, "review-pr", "run", String(number), "--head", sha, "--stack", stack];
        const ran = yield* (yield* Proc)
          .run("sh", ["-c", job, "sh", ...args], { env, stdoutFd: out.fd, stderrFd: nothing.fd })
          .pipe(Effect.orElseSucceed(() => ({ exitCode: 1 })));
        // From its start: the pass left the shared offset at its end.
        const text = yield* Effect.promise(async () => {
          const bytes = Buffer.alloc((await out.stat()).size);
          await out.read(bytes, 0, bytes.length, 0);
          return bytes.toString();
        });
        return { ok: ran.exitCode === 0, said: yield* savedJson(text) };
      }),
    (files) => Effect.promise(() => Promise.all(files.map((file) => file.close()))),
  );

// Prints what each pass printed, in stack order.
export const runWaiting = (helper: string, profile: string, stack: string, wt: string, self: string) =>
  Effect.gen(function* () {
    // The passes' own rule (_review_herdr in lib/review.sh): else they run without a desk.
    if ((yield* hasHelper) && (yield* herdrQuiet(["status"])).exitCode === 0) {
      yield* stoppable(deskSession(helper, profile, stack, wt, ""));
    }
    const passes = yield* eligiblePasses(stack).pipe(
      Effect.catch(() => die(`could not select passes for ${stack}; check stack.json and retry`)),
    );
    if (!passes.length) {
      return yield* Console.log('{"prs":[]}');
    }
    // From here a signal ends this program at once, and its passes go on.
    yield* untrapSignals;
    const ran = yield* Effect.forEach(passes, ({ number, sha }) => pass(stack, self, number, sha), {
      concurrency: "unbounded",
    });
    yield* Console.log(pretty(ran.flatMap(({ said }) => (said === undefined ? [] : [said]))));
    if (!ran.every(({ ok }) => ok)) {
      return yield* new Failed();
    }
  });
