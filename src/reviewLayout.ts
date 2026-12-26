// After publication, still under the gather's context.lock.
import { Clock, Console, Effect } from "effect";
import { die } from "./commands/config.ts";
import { ExitWith, Failed } from "./commands/failed.ts";
import { heedSigint } from "./git.ts";
import { writeWhole } from "./notify/inbox.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { orSay } from "./reviewDesk.ts";
import { eligiblePasses } from "./reviewRun.ts";
import { deskSession } from "./reviewSession.ts";
import { openSpace } from "./reviewSpace.ts";

// Worktrunk owns the naming and the per-checkout lock. Only the review session
// may start a desk. Distinguish an absent app (headless) from a failed space.
const create = `if [[ ! -f "$1" ]]; then echo headless; exit; fi
source "$1" >&2 || exit 1
if ! _wt_herdr_app_running >&2; then echo headless; exit; fi
WT_HERDR_NO_DESK=1 wt_herdr_layout_create "$(_wt_generate_session_name "$2")" "$2" >&2`;

export const gatherSpace = (stack: string, wt: string, self: string) =>
  Effect.gen(function* () {
    const { BERCAIL_ROOT: _, ...env } = yield* (yield* Env).vars;
    const helper = env.BERCAIL_HERDR_LAYOUT || `${env.HOME}/.config/worktrunk/herdr-layout.sh`;
    const args = ["-uo", "pipefail", "-c", create, "review", helper, wt];
    const result = yield* (yield* Proc)
      .run("bash", args, {
        env,
        stderrFd: 2,
        killGroup: true,
        keepOutputOnSignal: true,
      })
      .pipe(Effect.flatMap(heedSigint));
    if (result.exitCode !== 0) {
      return yield* new Failed();
    }
    if (result.stdout === "headless\n") {
      return "";
    }
    return yield* openSpace(stack, wt, self);
  });

// Keep jq's formatting and status. Never replace the stack with a partial read.
const update = (stack: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const file = `${stack}/stack.json`;
    const result = yield* (yield* Proc).run("jq", [...args, file], { stderrFd: 2, keepOutputOnSignal: true }).pipe(
      Effect.flatMap(heedSigint),
      Effect.catch(() => die("review-pr needs jq on PATH")),
    );
    if (result.exitCode !== 0) {
      return yield* new ExitWith({ code: result.exitCode });
    }
    yield* writeWhole(stack, "stack.json.", file, result.stdout).pipe(
      Effect.uninterruptible,
      Effect.catch(() => die(`cannot write ${file}`)),
    );
  });

type Layout = Readonly<
  Record<"helper" | "profile" | "stack" | "worktree" | "self" | "start", string> & { run: number }
>;

// Return the saved space to the lock owner before starting a desk. A signal
// sent only to Bash is deferred until the foreground command returns.
export const reviewLayout = ({ stack, worktree, self }: Layout) =>
  Effect.gen(function* () {
    const space = yield* gatherSpace(stack, worktree, self).pipe(
      Effect.catch(() => Console.error(`warning: the Herdr space for ${worktree} did not open; passes not started`)),
    );
    if (space) {
      yield* update(stack, ["--arg", "s", space, ".space = $s"]);
    }
    return space;
  });

export const reviewPasses = ({ helper, profile, stack, worktree, start, run }: Layout, space: string | void) =>
  Effect.gen(function* () {
    let ready = false;
    if (space) {
      ready = yield* orSay(deskSession(helper, profile, stack, worktree, space)).pipe(Effect.isSuccess);
      if (!ready) {
        yield* Console.error("warning: the review desk is unavailable; passes not started");
      }
    }
    const passes =
      run && (space === "" || ready)
        ? yield* eligiblePasses(stack).pipe(
            Effect.catch(() => die(`could not select passes for ${stack}; check stack.json and retry`)),
          )
        : [];
    const seconds = ((yield* Clock.currentTimeMillis) / 1000 - Number(start)).toFixed(1);
    yield* update(stack, ["--argjson", "g", seconds, ".gather_s = $g"]);
    return { ready, passes };
  });
