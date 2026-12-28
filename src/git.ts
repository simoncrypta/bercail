// git as bercail's bash runs it: argv, an exit status that is a result, and
// bercail's own environment. What git says on stderr goes to bercail's, as it
// did from bash, unless the call is quiet (bash's 2>/dev/null). Its stdout is
// UTF-8 text with a leading U+FEFF kept, as $(...) keeps it: a name or URL that
// starts with one is not the name without it. Under
// `bercail describe` OptionalLocks is false, as its bash exported
// GIT_OPTIONAL_LOCKS=0: no read refreshes the index.
import { Buffer } from "node:buffer";
import { Console, Context, Effect } from "effect";
import { Env, Proc } from "./platform/capabilities.ts";

export const OptionalLocks = Context.Reference<boolean>("bercail/git/OptionalLocks", { defaultValue: () => true });

// Whether a child that SIGINT killed interrupts bercail itself, as a shell does when
// its foreground child dies of SIGINT (bash: 130 for the whole script). The
// compiled bercail's main sets it; an in-process test leaves it off.
export const InterruptOnChildSigint = Context.Reference<boolean>("bercail/git/InterruptOnChildSigint", {
  defaultValue: () => false,
});

// SIGINT to this process, returning once the runtime's own handler has seen it.
const interruptSelf = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      process.once("SIGINT", () => resolve());
      process.kill(process.pid, "SIGINT");
    }),
);

interface GitOptions {
  readonly cwd?: string;
  readonly stdin?: Uint8Array;
  readonly env?: Readonly<Record<string, string>>;
  readonly quiet?: boolean;
  // latin1 for a blob's bytes as they are.
  readonly stdoutEncoding?: "latin1";
  // git writes to bercail's own stdout and stderr, as a shell's child does: its hooks see them.
  readonly inheritOutput?: boolean;
  // timeout(1)'s limit, in milliseconds: git in its own process group, the group
  // killed past it, and 124 with what it printed by then.
  readonly timeout?: number;
  // Stream large blobs to disk instead of buffering them in the CLI.
  readonly stdoutFd?: number;
  // stderr straight to this open file descriptor, as 2>>FILE.
  readonly stderrFd?: number;
}

// A child's environment: bercail's, with GIT_OPTIONAL_LOCKS=0 where it is set.
export const childEnv = Effect.gen(function* () {
  const vars = yield* (yield* Env).vars;
  return (yield* OptionalLocks) ? vars : { ...vars, GIT_OPTIONAL_LOCKS: "0" };
});

// git's UTF-8 text, a leading BOM included.
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });

// RAN, a child of the person's Ctrl-C too. The signal reaches the whole group, and a
// child can die of it before bercail sees its own: its failure is no error to report.
// RAN comes from a run with keepOutputOnSignal.
export const heedSigint = <A extends object>(ran: A) =>
  Effect.gen(function* () {
    if ("signal" in ran && ran.signal === "SIGINT" && (yield* InterruptOnChildSigint)) {
      yield* interruptSelf;
    }
    return ran;
  });

// The same for any signal, by RAN's status alone: time for bercail to see its own.
export const heedSignal = <A extends { readonly exitCode: number }>(ran: A) =>
  ran.exitCode > 128 ? Effect.as(Effect.sleep("100 millis"), ran) : Effect.succeed(ran);

// A git that cannot start exits 127, as a shell's would.
export const git = (args: ReadonlyArray<string>, options: GitOptions = {}) =>
  Effect.gen(function* () {
    const env = { ...(yield* childEnv), ...options.env };
    const ran = yield* (yield* Proc)
      .run("git", args, {
        cwd: options.cwd,
        stdin: options.stdin,
        env,
        stdoutEncoding: "latin1",
        inheritOutput: options.inheritOutput,
        stdoutFd: options.stdoutFd,
        stderrFd: options.stderrFd,
        ...(options.timeout === undefined
          ? null
          : { timeout: options.timeout, killGroup: true, keepOutputOnTimeout: true }),
        // Always: a git a signal killed still printed what it printed, which bash's
        // $(...) kept, and its status is 128 + the signal.
        keepOutputOnSignal: true,
      })
      .pipe(
        Effect.map((read) =>
          options.stdoutEncoding === "latin1"
            ? read
            : { ...read, stdout: utf8.decode(Buffer.from(read.stdout, "latin1")) },
        ),
        Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "" })),
      );
    if (!options.quiet && ran.stderr !== "") {
      yield* Console.error(ran.stderr.replace(/\n$/, ""));
    }
    return yield* heedSigint(ran);
  });

// $(git ...): its stdout less the NULs and last line breaks, and whether it exited 0.
export const gitOut = (args: ReadonlyArray<string>, options?: GitOptions) =>
  git(args, options).pipe(
    Effect.map((ran) => ({ ok: ran.exitCode === 0, out: ran.stdout.replaceAll("\0", "").replace(/\n+$/, "") })),
  );

// git exited 0.
export const gitOk = (args: ReadonlyArray<string>, options?: GitOptions) =>
  git(args, options).pipe(Effect.map((ran) => ran.exitCode === 0));
