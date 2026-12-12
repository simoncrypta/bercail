// git as bercail's bash runs it: argv, an exit status that is a result, and
// bercail's own environment. What git says on stderr goes to bercail's, as it
// did from bash, unless the call is quiet (bash's 2>/dev/null). Under
// `bercail describe` OptionalLocks is false, as its bash exported
// GIT_OPTIONAL_LOCKS=0: no read refreshes the index.
import { Console, Context, Effect } from "effect";
import { Env, Proc } from "./platform/capabilities.ts";

export const OptionalLocks = Context.Reference<boolean>("bercail/git/OptionalLocks", { defaultValue: () => true });

interface GitOptions {
  readonly cwd?: string;
  readonly stdin?: Uint8Array;
  readonly env?: Readonly<Record<string, string>>;
  readonly quiet?: boolean;
}

// A child's environment: bercail's, with GIT_OPTIONAL_LOCKS=0 where it is set.
export const childEnv = Effect.gen(function* () {
  const vars = yield* (yield* Env).vars;
  return (yield* OptionalLocks) ? vars : { ...vars, GIT_OPTIONAL_LOCKS: "0" };
});

// A git that cannot start exits 127, as a shell's would.
export const git = (args: ReadonlyArray<string>, options: GitOptions = {}) =>
  Effect.gen(function* () {
    const env = { ...(yield* childEnv), ...options.env };
    const ran = yield* (yield* Proc)
      .run("git", args, { cwd: options.cwd, stdin: options.stdin, env })
      .pipe(Effect.orElseSucceed(() => ({ exitCode: 127, stdout: "", stderr: "" })));
    if (!options.quiet && ran.stderr !== "") {
      yield* Console.error(ran.stderr.replace(/\n$/, ""));
    }
    return ran;
  });

// $(git ...): its stdout less the NULs and last line breaks, and whether it exited 0.
export const gitOut = (args: ReadonlyArray<string>, options?: GitOptions) =>
  git(args, options).pipe(
    Effect.map((ran) => ({ ok: ran.exitCode === 0, out: ran.stdout.replaceAll("\0", "").replace(/\n+$/, "") })),
  );

// git exited 0.
export const gitOk = (args: ReadonlyArray<string>, options?: GitOptions) =>
  git(args, options).pipe(Effect.map((ran) => ran.exitCode === 0));
