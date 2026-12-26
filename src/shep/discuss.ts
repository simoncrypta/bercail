// The Discuss modal runs a read-only Pi on the branch the question helper opens.
import { Console, Effect, Option, Schema, Stdio, Stream } from "effect";
import { BRIDGE, catalog, shepFamily, shepModel } from "../bstack.ts";
import { Env, Paths, Proc } from "../platform/capabilities.ts";
import { configValue, UserConfig } from "../platform/config.ts";
import { foreground } from "../platform/foreground.ts";
import { untrapSignals } from "../platform/signals.ts";
import { shepQuestion } from "../shepQuestion.ts";
import { badUsage, directory, leadProfile, problem, self, stateDir } from "./context.ts";

// As for shep run, GPT-only wins even while switching back to a mixed profile.
const modelOf = (models: string) =>
  Effect.gen(function* () {
    const records = Option.getOrElse((yield* UserConfig).records, () => []);
    if (configValue(records, ["bstack"], "gpt_only") === "true" || models.split("\n").includes("gpt_only=true")) {
      const pin = /^gpt=(.+)$/m.exec(models)?.[1];
      return pin ? pin.replace("#", ":") : yield* problem("GPT-only profile is not ready; run bercail reconfigure");
    }
    const pin = configValue(records, ["shep"], "model") ?? "";
    if (/-free([:#]|$)/i.test(pin)) {
      return yield* problem("[shep] model cannot be a -free model; choose a private model in config.toml");
    }
    if (!shepFamily(pin)) {
      return pin.replace("#", ":");
    }
    const rows = yield* (yield* Proc).run("pi", ["--offline", "-ne", "-e", BRIDGE, "--list-models"]).pipe(
      Effect.map(({ exitCode, stdout }) => catalog(exitCode, stdout).rows),
      Effect.orElseSucceed(() => []),
    );
    return shepModel(pin, rows);
  });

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
        yield* modelOf(models),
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
