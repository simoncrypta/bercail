// Shep and Discuss use the lead's extensions but choose their own model.
import { Console, Effect, Option } from "effect";
import { isPlatformError } from "effect/PlatformError";
import { BRIDGE, catalog, modelList, shepFamily, shepModel } from "../bstack.ts";
import { ExitWith } from "../commands/failed.ts";
import { Env, Paths, Proc } from "../platform/capabilities.ts";
import { configValue, UserConfig } from "../platform/config.ts";
import { directory, leadProfile, problem, self } from "./context.ts";

export const modelOf = (role: "shep" | "discuss", models: string) =>
  Effect.gen(function* () {
    const records = Option.getOrElse((yield* UserConfig).records, () => []);
    const pin = modelList(models, role)?.[0] ?? configValue(records, ["shep"], "model") ?? "";
    if (/-free([:#]|$)/i.test(pin)) {
      return yield* problem("[shep] model cannot be a -free model; choose a private model in config.toml");
    }
    if (!shepFamily(pin)) {
      return pin.replace("#", ":");
    }
    // Only run used the rows already printed when the catalog process died.
    const rows = yield* (yield* Proc)
      .run("pi", ["--offline", "-ne", "-e", BRIDGE, "--list-models"], { keepOutputOnSignal: role === "shep" })
      .pipe(
        Effect.map(({ exitCode, stdout }) => catalog(exitCode, stdout).rows),
        Effect.orElseSucceed(() => []),
      );
    return shepModel(pin, rows);
  });

export const prepareRun = (state: string, theme: string) =>
  Effect.gen(function* () {
    const profile = yield* leadProfile.pipe(Effect.option);
    if (Option.isNone(profile)) {
      return undefined;
    }
    // Unlike a profile error, mkdir's diagnostic and exit status go straight to the terminal.
    const dirs = ["workspace", "pi-sessions", "inbox", "delivered"].map((name) => `${state}/${name}`);
    const made = yield* (yield* Proc).run("mkdir", ["-p", ...dirs], { stderrFd: 2, keepOutputOnSignal: true }).pipe(
      Effect.catch((error) => {
        const reason = error._tag === "ProcError" && isPlatformError(error.cause) ? error.cause.reason._tag : undefined;
        const missing = reason === "NotFound";
        const detail = missing
          ? "command not found"
          : reason === "PermissionDenied"
            ? "Permission denied"
            : "cannot execute";
        return Console.error(`mkdir: ${detail}`).pipe(
          Effect.andThen(Effect.fail(new ExitWith({ code: missing ? 127 : 126 }))),
        );
      }),
    );
    if (made.signal) {
      yield* Console.error(`bercail shep: mkdir -p ${dirs.join(" ")} terminated by ${made.signal}`);
    }
    if (made.exitCode !== 0) {
      return yield* new ExitWith({ code: made.exitCode });
    }
    const pin = yield* modelOf("shep", profile.value.models).pipe(Effect.option);
    if (Option.isNone(pin)) {
      return undefined;
    }
    // Bash read one extension per line and dropped NULs. They delimit argv now.
    const model = pin.value.replaceAll("\0", "");
    const extensions = profile.value.extensions
      .flatMap((path) => path.replaceAll("\0", "").split("\n"))
      .filter(Boolean)
      .flatMap((path) => ["-e", path]);
    const { data, agentSkills } = yield* Paths;
    const records = Option.getOrElse((yield* UserConfig).records, () => []);
    const rollover = configValue(records, ["shep"], "rollover") === "true";
    const timeout = configValue(records, ["shep"], "decision_timeout") ?? "";
    const bdKeys = Object.keys(yield* (yield* Env).vars).filter((key) => key.startsWith("BD_"));
    const argv = [
      "env",
      ...["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", ...bdKeys].flatMap((key) => ["-u", key]),
      "GIT_EDITOR=true",
      "GIT_SEQUENCE_EDITOR=true",
      "GIT_MERGE_AUTOEDIT=no",
      "BERCAIL_ROLE=shep",
      "PI_CLIPBOARD_OSC52=1",
      `BERCAIL_SHEP_INBOX=${state}/inbox`,
      `BERCAIL_SHEP_STATE=${state}`,
      `BERCAIL_SHEP_BIN=${yield* self}`,
      `BERCAIL_SHEP_ROLLOVER=${rollover ? 1 : 0}`,
      `BERCAIL_SHEP_DECISION_TIMEOUT=${timeout}`,
      "pi",
      "--model",
      model,
      "--no-extensions",
      ...extensions,
      "-e",
      `${data}/pi/extensions/pi-unicode-charts/src/index.ts`,
      "-e",
      `${data}/pi-extensions/bercail-desk.ts`,
      ...["inbox", "follower", "compaction", "question-commands", "fold"].flatMap((name) => [
        "-e",
        `${data}/shep/pi/${name}.ts`,
      ]),
      "--append-system-prompt",
      `${data}/shep/SHEP.md`,
      "--append-system-prompt",
      `${state}/context.md`,
      "--no-context-files",
      "--no-skills",
      // Only bercail writes this workspace. Load its compaction settings without asking.
      "--approve",
      "--session-dir",
      `${state}/pi-sessions`,
      "--continue",
    ];
    if (theme) {
      argv.push("--use-theme", theme);
    }
    for (const id of ["handoff", "desk-restore", "how", "why", "unslop", "describe"]) {
      const path = `${agentSkills}/${id}`;
      if (yield* directory(path)) {
        argv.push("--skill", path);
      }
    }
    return { argv, model, extensions };
  });
