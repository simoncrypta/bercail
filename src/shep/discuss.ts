// The Discuss modal runs a read-only Pi on the branch the question helper opens.
import { Console, Effect, Schema, Stdio, Stream } from "effect";
import { Env, Paths } from "../platform/capabilities.ts";
import { foreground } from "../platform/foreground.ts";
import { untrapSignals } from "../platform/signals.ts";
import { shepQuestion } from "../shepQuestion.ts";
import { badUsage, directory, leadProfile, problem, self, stateDir } from "./context.ts";
import { modelOf } from "./launch.ts";

const branch = Schema.fromJsonString(
  Schema.Struct({ session: Schema.NonEmptyString, cwd: Schema.optional(Schema.NullOr(Schema.String)) }),
);

const launch = (token: string) =>
  Effect.gen(function* () {
    const { models, extensions } = yield* leadProfile;
    const { code, stdout } = yield* shepQuestion(["discuss", token]);
    if (code !== 0) {
      return 1;
    }
    const opened = yield* Schema.decodeEffect(branch)(stdout).pipe(
      Effect.catch(() => problem(`could not read the discussion branch for ${token}`)),
    );
    const { home, data } = yield* Paths;
    const cwd = opened.cwd && (yield* directory(opened.cwd)) ? opened.cwd : home;
    const { BERCAIL_ROOT: _root, ...env } = yield* (yield* Env).vars;
    const unset = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "BERCAIL_SHEP_INBOX"];
    return yield* foreground(
      [
        "env",
        ...unset.flatMap((key) => ["-u", key]),
        "BERCAIL_ROLE=discuss",
        `BERCAIL_SHEP_STATE=${yield* stateDir}`,
        `BERCAIL_SHEP_BIN=${yield* self}`,
        `BERCAIL_DISCUSS_TOKEN=${token}`,
        "pi",
        "--model",
        yield* modelOf(models, "discuss"),
        ...extensions.flatMap((path) => ["-e", path]),
        "-e",
        `${data}/shep/pi/discuss.ts`,
        "--tools",
        "read,grep,find,ls",
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--session",
        opened.session,
      ],
      { ...env, PWD: cwd },
      { cwd, reraise: true },
    ).pipe(Effect.catch((error) => problem(error.message)));
  });

export const discuss = (token: string) =>
  Effect.gen(function* () {
    if (!/^Q[1-9][0-9]*@[1-9][0-9]*$/.test(token)) {
      return yield* badUsage("usage: bercail shep discuss Qn@rev (a question token from bercail shep questions)");
    }
    // Bash takes TERM immediately, even during model lookup or the Enter prompt.
    yield* untrapSignals;
    const code = yield* launch(token).pipe(Effect.catchTag("ExitWith", (error) => Effect.succeed(error.code)));
    if (code !== 0) {
      yield* Console.error(`\nShep (pi) exited with code ${code}. Press Enter to close.`);
      yield* (yield* Stdio.Stdio).stdin.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead, Effect.ignore);
    }
  });
