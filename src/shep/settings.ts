// Shep's project settings take precedence over Pi's user-wide defaults.
import type { Schema } from "effect";
import { Console, Effect, Option } from "effect";
import { raw } from "../desk/resume.ts";
import { readText } from "../files.ts";
import { isJsonObject, jsonOf } from "../json.ts";
import { Env, Paths, Proc } from "../platform/capabilities.ts";
import { configValue, UserConfig } from "../platform/config.ts";
import { variable } from "../platform/env.ts";
import { atomic, directory, stateDir } from "./context.ts";

const read = (path: string) =>
  readText(path).pipe(
    Effect.flatMap(jsonOf),
    Effect.orElseSucceed(() => undefined),
  );
const warn = (text: string) => Console.error(`bercail shep: ${text}`);

const lead = Effect.gen(function* () {
  const share = (yield* variable("BERCAIL_SHARE_DIR")) ?? (yield* Paths).data;
  const dir = (yield* variable("BSTACK_PI_DIR")) ?? `${share}/pi`;
  const profile = yield* read(`${dir}/lead.json`);
  const argv = Array.isArray(profile) ? profile : [];
  const index = argv.indexOf("--model");
  if (index < 0) {
    return { model: "", extensions: [] };
  }
  const model = raw(argv[index + 1]).replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "");
  const extensions = argv.flatMap((arg, i) => {
    const ext = arg === "-e" ? raw(argv[i + 1]) : "";
    return ext ? ["-e", ext] : [];
  });
  return { model, extensions };
});

// The first matching row in Pi's offline catalog, including providers from the lead's extensions.
const modelWindow = (model: string, extensions: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const provider = model.split("/", 1)[0];
    const id = model.slice(model.indexOf("/") + 1);
    const state = yield* stateDir;
    const cwd = (yield* directory(state)) ? state : "/";
    const env = { ...(yield* (yield* Env).vars) };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_BASE_URL;
    delete env.ANTHROPIC_AUTH_TOKEN;
    const stdout = yield* (yield* Proc)
      .run("pi", ["--offline", "--list-models", id, ...extensions], { env, cwd, keepOutputOnSignal: true })
      .pipe(
        Effect.map((result) => result.stdout),
        Effect.orElseSucceed(() => ""),
      );
    for (const line of stdout.split("\n")) {
      const [source, name, size = ""] = line.replace(/^[ \t]+/, "").split(/[ \t]+/);
      if (source === provider && name === id) {
        const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(size);
        if (!match) {
          return undefined;
        }
        const unit = match[2].toLowerCase();
        return Math.round(Number(match[1]) * (unit === "m" ? 1_000_000 : unit === "k" ? 1000 : 1));
      }
    }
    return undefined;
  });

const tokens = (key: string, value: string | undefined, fallback: number) => {
  if (!value) {
    return Effect.succeed(fallback);
  }
  return /^\d+$/.test(value)
    ? Effect.succeed(Number(value))
    : warn(`[shep] ${key} = ${value} in config.toml is not a number of tokens; using ${fallback}`).pipe(
        Effect.as(fallback),
      );
};

export const settings = (file: string, bridgeReserve: number) =>
  Effect.gen(function* () {
    const config = Option.getOrElse((yield* UserConfig).records, () => []);
    const configured = configValue(config, ["shep"], "compact_at");
    const at = yield* tokens("compact_at", configured, 250_000);
    const keepRecentTokens = yield* tokens("keep_recent", configValue(config, ["shep"], "keep_recent"), 50_000);
    const { model, extensions } = yield* lead;
    let reserveTokens: number | undefined;
    if (model && at > 0) {
      const window = yield* modelWindow(model, extensions);
      if (window === undefined) {
        yield* warn(
          `pi --list-models does not show ${model}'s context window; Shep compacts when that window is nearly full`,
        );
      } else if (at < window) {
        reserveTokens = Math.max(window - at, model.startsWith("claude-bridge/") ? bridgeReserve : 0);
      } else if (configured) {
        yield* warn(
          `[shep] compact_at = ${at} is not below ${model}'s ${window}-token window; Shep compacts when the window is nearly full`,
        );
      }
    }
    const modelOverrides = model ? { [model]: { keepRecentTokens, reserveTokens } } : undefined;
    const compaction = { enabled: true, keepRecentTokens, modelOverrides };
    const current = yield* read(file);
    const next: Record<string, Schema.Json | typeof compaction> = isJsonObject(current) ? current : {};
    next.compaction = compaction;
    yield* atomic(file, `${JSON.stringify(next, null, 2)}\n`);
  });
