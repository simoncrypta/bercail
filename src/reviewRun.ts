// review-pr run: the decisions pass of one PR, or with no PR named, one for each PR of the
// stack that waits for it, all at once. Each of those is a review-pr run of its own. And
// rereview: a new gather, then the pass of one PR.
import { randomUUID } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Clock, Console, Effect, Schema } from "effect";
import { die } from "./commands/config.ts";
import { Failed } from "./commands/failed.ts";
import { remove } from "./files.ts";
import { hasHelper, herdrQuiet } from "./herdr.ts";
import { nullable, numberAs, pretty, savedJson } from "./json.ts";
import { isoNow, writeWhole } from "./notify/inbox.ts";
import { Env, Proc } from "./platform/capabilities.ts";
import { untrapSignals } from "./platform/signals.ts";
import { isDirectory, isFile } from "./repo.ts";
import { reviewLock, saved } from "./reviewCard.ts";
import { reviewerArgv } from "./reviewDesk.ts";
import { holdLock, withReviewLock } from "./reviewLock.ts";
import { need } from "./reviewOpen.ts";
import { passResult, readTurn } from "./reviewPass.ts";
import { deskSession } from "./reviewSession.ts";
import { savedStack, Stack } from "./reviewState.ts";
import { detached, spawnSummary } from "./reviewSummary.ts";
import { deskTurn, piTurn, inPlace, stoppable } from "./reviewTurn.ts";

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

type Passes = Effect.Success<ReturnType<typeof eligiblePasses>>;
const passArgs = (stack: string, self: string, number: number, sha: string) => [
  self,
  "review-pr",
  "run",
  String(number),
  "--head",
  sha,
  "--stack",
  stack,
];

// Starts PASSES off the caller's terminal, and gives their run dirs.
export const launchPasses = (stack: string, self: string, passes: Passes) =>
  Effect.forEach(passes, ({ number, sha }) =>
    Effect.gen(function* () {
      const dir = `${stack}/pr-${number}/${sha}`;
      yield* need("pi");
      yield* detached(`${dir}/pass.log`, passArgs(stack, self, number, sha));
      return dir;
    }),
  );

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
        const ran = yield* (yield* Proc)
          .run("sh", ["-c", job, "sh", ...passArgs(stack, self, number, sha)], {
            env,
            stdoutFd: out.fd,
            stderrFd: nothing.fd,
          })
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

// Whether passes run in the review desk, else headless.
const hasDesk = Effect.gen(function* () {
  return (yield* hasHelper) && (yield* herdrQuiet(["status"])).exitCode === 0;
});

// run.json for a pass with no result of its own.
const failed = (reason: string, session: string) =>
  Effect.map(isoNow, (now) => ({
    status: "failed",
    summary: "",
    session_id: session || null,
    finished_at: now,
    reason,
  }));

// The pass of PR NUMBER at SHA, and its run.json on stdout. It holds the stack's lock only
// until it has the PR's own, which also keeps a gather out.
export const runPass = (
  helper: string,
  profile: string,
  stack: string,
  wt: string,
  self: string,
  number: number,
  sha: string,
) =>
  Effect.gen(function* () {
    const at = `pr-${number}/${sha}`;
    const dir = `${stack}/${at}`;
    const [out, err] = [`${dir}/pass.jsonl`, `${dir}/pass.err`];
    const save = (name: string, value: unknown) =>
      Effect.catch(writeWhole(dir, `${name}.`, `${dir}/${name}`, `${pretty(value)}\n`), () =>
        die(`cannot write ${dir}/${name}`),
      );
    const drop = (name: string) => Effect.ignore(remove(`${dir}/${name}`));

    yield* need("pi");
    const argv = yield* reviewerArgv(helper, profile);
    yield* withReviewLock(
      `${stack}/context`,
      15,
      "the review stack is busy gathering; try again",
      Effect.flatMap(holdLock(`${dir}/pass`), (got) =>
        got ? Effect.void : die(`a decisions pass for PR #${number} is already running`),
      ),
    );
    const head = (yield* saved(`${stack}/stack.json`, Stack))?.prs.find((pr) => pr.number === number)?.head_sha ?? "";
    if (head !== sha) {
      const heads = `queued head ${sha.slice(0, 7)} is not the gathered head ${head.slice(0, 7)}`;
      const run = yield* failed(`${heads} in stack.json; run review-pr again`, "");
      yield* drop("review.json");
      yield* save("run.json", run);
      yield* Console.log(pretty(run));
      return yield* new Failed();
    }

    const session = (yield* hasDesk) ? yield* deskSession(helper, profile, stack, wt, "") : undefined;
    const turn = Effect.gen(function* () {
      const began = yield* Clock.currentTimeMillis;
      yield* inPlace(out, "");
      yield* inPlace(err, "");
      // Stopped, or in error: whatever it left is no review.
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          if (!(yield* isFile(`${dir}/run.json`))) {
            const why = "the pass stopped before it finished; see pass.err and pass.log";
            yield* save("run.json", yield* failed(why, (yield* readTurn(out)).session));
            yield* drop("review.json");
          }
        }).pipe(Effect.ignore),
      );
      yield* drop("run.json");
      yield* drop("review.json");
      const prompt = `Review the PR in ${at}/ (a bercail review-pr run dir). Files at that head that this PR changes are in ${at}/source/ (text only; a symlink is the link target as text, not a link). Follow your instructions and end with the one JSON block.`;
      const rc = yield* session === undefined
        ? piTurn(argv, stack, out, err, prompt)
        : deskTurn(helper, profile, stack, session, out, err, prompt);
      return { began, rc };
    });
    const { began, rc } = yield* session === undefined
      ? turn
      : withReviewLock(`${stack}/desk-pass`, 3600, "the review desk is busy; try again later", turn);
    const { review, ...result } = {
      review: undefined,
      ...(yield* passResult(dir, number, sha, rc).pipe(Effect.mapError(() => new Failed()))),
    };
    if (review) {
      yield* save("review.json", review);
    }
    const seconds = (((yield* Clock.currentTimeMillis) - began) / 1000).toFixed(1);
    const run = { ...result, ...numberAs("seconds", seconds), finished_at: yield* isoNow };
    yield* save("run.json", run);
    yield* Console.log(pretty(run));
    if (session !== undefined && run.status === "ready") {
      yield* spawnSummary(stack, self);
    }
    if (run.status === "failed") {
      return yield* new Failed();
    }
  }).pipe(Effect.scoped);

const Placed = Schema.Struct({ ...Stack.fields, worktree: nullable(Schema.String) });

// The stack gathered again from the checkout SOURCE (heads, CI, bodies), by its root PR's
// URL, then the pass of PR NUMBER, even if it was ready.
export const rereview = (
  helper: string,
  profile: string,
  stack: string,
  wt: string,
  self: string,
  number: number,
  source: string,
  url: string,
) =>
  Effect.gen(function* () {
    if (yield* hasDesk) {
      yield* deskSession(helper, profile, stack, wt, "");
    }
    const file = `${stack}/stack.json`;
    if (!source || !url) {
      return yield* die(`missing source or root URL in ${file}; run review-pr <url> again`);
    }
    if (!(yield* isDirectory(source))) {
      return yield* die(`could not gather the stack again: no folder ${source}`);
    }
    // BERCAIL_ROOT is this program's own.
    const { BERCAIL_ROOT: _, ...env } = yield* (yield* Env).vars;
    const proc = yield* Proc;
    // What they print is for the person: stdout is the pass's. One that fails has said
    // why, and nothing goes after it: the Stack tab shows only the last line.
    const ok = (cwd: string | undefined, ...args: ReadonlyArray<string>) =>
      proc.run(self, ["review-pr", ...args], { cwd, env, stdoutFd: 2, stderrFd: 2 }).pipe(
        Effect.match({ onFailure: () => false, onSuccess: ({ exitCode }) => exitCode === 0 }),
        // A signal to the whole group can end it before this program sees its own.
        Effect.tap((done) => (done ? Effect.void : Effect.sleep("100 millis"))),
      );
    if (!(yield* ok(source, url, "--no-run"))) {
      return yield* new Failed();
    }
    // A gather puts the worktree and current back on the root: this PR again.
    if (!(yield* ok(undefined, "select", String(number), "--stack", stack))) {
      return yield* new Failed();
    }
    const now = yield* saved(file, Placed);
    if (!now) {
      return yield* die(`cannot read review stack at ${file}`);
    }
    const sha = now.prs.find((pr) => pr.number === number)?.head_sha;
    if (!sha) {
      return yield* die(`PR #${number} is not in the stack at ${stack}`);
    }
    yield* runPass(helper, profile, stack, now.worktree ?? "", self, number, sha);
  });

// Prints what each pass printed, in stack order.
export const runWaiting = (helper: string, profile: string, stack: string, wt: string, self: string) =>
  Effect.gen(function* () {
    if (yield* hasDesk) {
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
