// A child process the way the old bercail ran one with execFileSync: its
// trimmed stdout, or an error carrying the message, status and output Node gave.
import { Effect, Predicate, Schema } from "effect";
import { isPlatformError } from "effect/PlatformError";
import { Env, Proc } from "./platform/capabilities.ts";

// status is null when the child did not exit on its own: it never started
// (code ENOENT), ran out of time (ETIMEDOUT), or a signal ended it.
export class RunError extends Schema.TaggedError<RunError>()("RunError", {
  message: Schema.String,
  status: Schema.NullOr(Schema.Number),
  code: Schema.optional(Schema.String),
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
}) {}

// String(error) of the old code's errors: "Error: <message>", or the kind a
// JSON parse failure had.
export const errorText = (error: { readonly message: string; readonly kind?: string }): string =>
  `${error.kind ?? "Error"}: ${error.message}`;

// The errno a spawn failed with, as Node names it.
const errno = (cause: unknown): string | undefined => {
  if (!isPlatformError(cause)) {
    return undefined;
  }
  const code = Predicate.hasProperty(cause.cause, "code") ? cause.cause.code : undefined;
  return typeof code === "string" ? code : cause.reason._tag === "NotFound" ? "ENOENT" : undefined;
};

// run(command, args, cwd, timeout ms) for a module whose children get
// bercail's environment minus the variables `drop` matches, plus `extra`, and
// may print maxBuffer bytes on stdout and stderr together, as execFileSync's
// option of that name allowed. stdin, when given, is the child's input.
export const runner =
  (drop: RegExp, extra: Readonly<Record<string, string>>, maxBuffer: number) =>
  (
    command: string,
    args: ReadonlyArray<string>,
    cwd: string | undefined,
    timeout: number,
    stdin?: string,
    inheritFd?: number,
  ): Effect.Effect<string, RunError, Proc | Env> =>
    Effect.gen(function* () {
      const vars = yield* (yield* Env).vars;
      const env = { ...Object.fromEntries(Object.entries(vars).filter(([key]) => !drop.test(key))), ...extra };
      const line = [command, ...args].join(" ");
      const input = stdin === undefined ? {} : { stdin: new TextEncoder().encode(stdin) };
      const options = { cwd, timeout, env, maxBuffer, inheritFd, ...input };
      const result = yield* (yield* Proc).run(command, args, options).pipe(
        Effect.catchTags({
          ProcTimeout: () =>
            Effect.fail(
              new RunError({
                message: `spawnSync ${command} ETIMEDOUT`,
                status: null,
                code: "ETIMEDOUT",
                stdout: "",
                stderr: "",
              }),
            ),
          // Node kept what it had read, and callers print its stderr.
          ProcOutputLimit: (error) =>
            Effect.fail(
              new RunError({
                message: `spawnSync ${command} ENOBUFS`,
                status: null,
                code: "ENOBUFS",
                stdout: error.stdout,
                stderr: error.stderr,
              }),
            ),
          ProcError: (error) => {
            const code = errno(error.cause);
            return Effect.fail(
              code
                ? new RunError({ message: `spawnSync ${command} ${code}`, status: null, code })
                : new RunError({ message: `Command failed: ${line}`, status: null }),
            );
          },
        }),
      );
      if (result.exitCode !== 0) {
        return yield* new RunError({
          message: `Command failed: ${line}${result.stderr ? `\n${result.stderr}` : ""}`,
          status: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
        });
      }
      return result.stdout.trim();
    });
