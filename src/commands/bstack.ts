// bstack status, and the steps of lib/bstack.sh's deploy that touch Pi's own folder.
// None calls a model.
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import type { Provider } from "../bstack.ts";
import { BRIDGE, known, newestListed, providers, variant } from "../bstack.ts";
import { bridgeCached, bridgeDeclared, claudeReady, listModels, piReady } from "../bstackLogins.ts";
import { deployKeys, mergeModels, reserveBridge } from "../bstackPi.ts";
import { Env, Paths, Proc, Which } from "../platform/capabilities.ts";
import { configValue, UserConfig } from "../platform/config.ts";
import { foreground } from "../platform/foreground.ts";
import { Failed, failAs } from "./failed.ts";

const ROLES = ["lead", "build", "judge"] as const;
const PLAN = {
  claude: "Claude plan (Claude Code via pi-claude-bridge)",
  gpt: "Sign in with ChatGPT (openai, or openai-codex)",
};
const LOGIN = { claude: "claude auth login", gpt: "/login openai (inside pi)" };
const { log } = Console;
const warn = (line: string) => Console.error(`warning: ${line}`);
// config.toml writes a level as model#high; Pi's --model takes model:high.
const shown = (model: string) => model.replace("#", ":");

const status = Effect.gen(function* () {
  const paths = yield* Paths;
  const user = yield* UserConfig;
  if (paths.piAgent === undefined) {
    yield* Console.error("error: bercail bstack is not on this OS yet");
    return yield* new Failed();
  }
  const records = Option.getOrElse(user.records, () => []);
  const value = (key: string) => configValue(records, ["bstack"], key) ?? "";
  const gptOnly = value("gpt_only") === "true";
  // Node reads bytes that are not UTF-8 as U+FFFD and passes that on; the variable may name a login's folder.
  if (Object.values(yield* (yield* Env).vars).some((text) => text.includes("\uFFFD"))) {
    yield* warn("an environment variable may not be UTF-8, so the logins below may be wrong");
  }

  // Without Pi no login counts, not even Claude Code's.
  const pi = Option.getOrUndefined(yield* (yield* Which).find("pi"));
  const claude = !gptOnly && (yield* claudeReady);
  const ready = new Set<Provider>();
  if (pi !== undefined) {
    for (const provider of [...providers("claude"), ...providers("gpt")]) {
      if (provider === "claude-bridge" ? claude : yield* piReady(pi, provider)) {
        ready.add(provider);
      }
    }
  }
  const { bridge, rows } = pi === undefined ? { bridge: false, rows: [] } : yield* listModels(pi, gptOnly);
  const loggedIn = (family: string) => providers(family).filter((provider) => ready.has(provider));
  // _bstack_pick_model: the newest release FROM lists, at the level [bstack] effort asks for.
  const pick = (family: string, from = loggedIn(family)) => {
    const model = newestListed(rows, family, from);
    const level = model === undefined ? "" : variant(rows, model, value("effort") || "high");
    return level === "" ? (model ?? "") : `${model}#${level}`;
  };

  yield* log("bstack:");
  if (pi === undefined) {
    yield* log("  pi: missing (bercail bstack setup installs it)");
  } else {
    const version = yield* (yield* Proc).run(pi, ["--version"], { keepOutputOnSignal: true }).pipe(
      Effect.map((result) => result.stdout.replaceAll("\0", "").replace(/\n+$/, "")),
      Effect.orElseSucceed(() => ""),
    );
    yield* log(`  pi: ${pi} (${version || "unknown version"})`);
  }

  if (gptOnly) {
    yield* log("  GPT-only dispatch ignores pins and role overrides. Sessions can switch models manually.");
    // _bstack_gpt_pair: Astra and Sol, both from one login.
    const pair = loggedIn("gpt")
      .map((provider) => [pick("astra", [provider]), pick("sol", [provider])] as const)
      .find((both) => both.every(Boolean));
    if (pair === undefined) {
      yield* warn(
        "GPT-only needs a GPT Astra and a GPT Sol on one logged-in OpenAI provider; check /login and pi --offline --list-models, then run bercail reconfigure",
      );
      return yield* new Failed();
    }
    const [astra, sol] = pair.map(shown);
    for (const role of ROLES) {
      yield* log(`    ${role} = ${role === "judge" ? sol : astra}`);
    }
    return;
  }

  // bstack_resolve_model: a family's pin, else the pick when its login is
  // ready, at the level the spec names. Any other spec is a Pi model id.
  const resolve = (spec: string) => {
    const [, name, level] =
      /^(claude|fable|gpt|opus|sonnet|astra|sol)(?:[:#](off|minimal|low|medium|high|xhigh|max))?$/.exec(spec) ?? [];
    if (name === undefined) {
      return spec;
    }
    const pinned = ["claude", "fable", "gpt"].includes(name) ? value(name) : "";
    const model = pinned || pick(name);
    return pinned || model === "" || level === undefined ? model : `${model.split("#", 1)[0]}#${level}`;
  };
  // bstack_role_model: an old grok means the default, and only the judge tries
  // other families.
  const roleModel = (role: (typeof ROLES)[number]) => {
    const set = value(role);
    const spec = set === "" || set === "grok" ? "gpt" : set;
    return (role === "judge" ? [spec, "gpt", "fable", "claude"] : [spec]).map(resolve).find(Boolean) ?? "";
  };
  const source = (family: string) => (value(family) === "" ? "auto" : "pinned");

  yield* log(
    bridge && (yield* bridgeDeclared(paths.piAgent))
      ? `  bridge: present (${BRIDGE})`
      : `  bridge: missing ${BRIDGE} (bercail bstack setup)`,
  );
  yield* log(
    claude
      ? "  Claude auth: ready (claude auth status --json)"
      : "  Claude auth: no subscription login (claude auth login)",
  );
  yield* log(
    "  on a plan limit: desks Astra > Opus > [bstack] opencode, Shep Opus > opencode, background Shep Astra > opencode, the judge Sol > Sonnet > GLM; all limited: wait for the first reset",
  );
  yield* log("  logins:");
  for (const family of ["claude", "gpt"] as const) {
    const model = resolve(family);
    if (loggedIn(family).length > 0) {
      yield* log(`    ok  ${family}  ${PLAN[family]}  ${shown(model || "no model listed")} (${source(family)})`);
    } else if (model !== "") {
      yield* log(`    ok  ${family}  ${shown(model)} (pinned; not logged in: ${LOGIN[family]})`);
    } else {
      yield* log(`    --  ${family}  ${PLAN[family]}  log in: ${LOGIN[family]}`);
    }
  }
  const fable = resolve("fable");
  if (fable !== "") {
    yield* log(
      `    ok  fable  ${shown(fable)} (${source("fable")}): the lead trial's judge, and background Shep without a GPT model`,
    );
  }
  yield* log("  roles:");
  for (const role of ROLES) {
    const model = roleModel(role);
    const note = model === "" || known(rows, model, false) ? "" : "  (not in pi --list-models)";
    yield* log(`    ${role} = ${shown(model || "(the default model in Pi)")}${note}`);
  }
  yield* log(
    `  config: [bstack] in ${user.file} (auto picks the newest model; set claude, fable or gpt to pin a Pi id)`,
  );

  // bstack_warn_old_config: keys and values from before v0.18.
  if (value("grok") !== "") {
    yield* warn("[bstack] grok is ignored: bstack no longer uses xAI; remove it from config.toml");
  }
  if (value("fallback") !== "") {
    yield* warn(
      "[bstack] fallback is ignored: a limited role now pauses without a stand-in; remove it from config.toml",
    );
  }
  for (const role of ROLES.filter((role) => value(role) === "grok")) {
    yield* warn(`[bstack] ${role} = "grok" is ignored: ${role} uses gpt; set it to claude or gpt`);
  }
});

// A banner can contain several versions. Take the first, even if Pi exited nonzero.
const versionOk = (min: string) =>
  Effect.gen(function* () {
    const proc = yield* Proc;
    const { stdout } = yield* proc.run("pi", ["--version"], { stdoutEncoding: "latin1", keepOutputOnSignal: true });
    const matches = yield* proc.run("grep", ["-oE", "[0-9]+([.][0-9]+)+"], {
      stdin: Buffer.from(stdout, "latin1"),
      stderrFd: 2,
    });
    const version = matches.stdout.split("\n")[0];
    if (!min || !version) {
      return false;
    }
    const sorted = yield* proc.run("sort", ["-V"], { stdin: Buffer.from(`${min}\n${version}\n`), stderrFd: 2 });
    return sorted.stdout.split("\n")[0] === min;
  }).pipe(Effect.orElseSucceed(() => false));

// Pi's own folder, for a step that writes there.
const piFolder = Effect.gen(function* () {
  const dir = (yield* Paths).piAgent;
  if (dir === undefined) {
    yield* Console.error("error: bercail bstack is not on this OS yet");
    return yield* new Failed();
  }
  // Node replaces undecodable bytes. Never install in a different folder, or
  // lose what the deploy left in its scratch one.
  const env = yield* (yield* Env).vars;
  if ([dir, env.HOME, env.PATH, env.TMPDIR].some((path) => path?.includes("\uFFFD"))) {
    yield* warn("check HOME, PATH, TMPDIR and PI_CODING_AGENT_DIR for non-UTF-8 bytes before preparing Pi");
    return yield* new Failed();
  }
  return dir;
});

const dryRun = Flag.Boolean("dry-run").pipe(Flag.withDefault(false));

const preparePi = Command.make(
  "prepare-pi",
  {
    min: Argument.String("minimum"),
    gptOnly: Flag.Boolean("gpt-only").pipe(Flag.withDefault(false)),
    dry: dryRun,
  },
  ({ min, gptOnly, dry }) =>
    Effect.gen(function* () {
      const dir = yield* piFolder;
      if (!(yield* versionOk(min))) {
        yield* warn(`bstack needs Pi >=${min}`);
        return yield* new Failed();
      }
      if (gptOnly) {
        return;
      }
      if (!(yield* bridgeDeclared(dir))) {
        if (dry) {
          yield* log(`→ [dry-run] pi install ${BRIDGE}`);
        } else {
          const code = yield* foreground(["pi", "install", BRIDGE], yield* (yield* Env).vars).pipe(failAs("pi"));
          if (code !== 0) {
            return yield* new Failed();
          }
        }
      }
      // Seed the shared -e cache before several roles race to install there.
      // Pi can exit 0 without filling it, so check the pin again either way.
      if (yield* bridgeCached(dir)) {
        return;
      }
      const args = ["-ne", "-e", BRIDGE, "--list-models"];
      const command = `pi ${args.join(" ")}`;
      if (dry) {
        return yield* log(`→ [dry-run] ${command}`);
      }
      yield* (yield* Proc).run("pi", args, { silent: true }).pipe(Effect.ignore);
      if (!(yield* bridgeCached(dir))) {
        yield* warn(
          `could not install ${BRIDGE} for -e; Pis started together may each install it and one start without it (retry: ${command})`,
        );
      }
    }),
);

const piModels = Command.make("pi-models", { ours: Argument.String("file"), dryRun }, ({ ours, dryRun }) =>
  Effect.flatMap(piFolder, (dir) => mergeModels(dir, ours, dryRun).pipe(failAs("error"))),
);

const bridgeReserve = Command.make("bridge-reserve", { tokens: Argument.Int("tokens"), dryRun }, ({ tokens, dryRun }) =>
  Effect.flatMap(piFolder, (dir) => reserveBridge(dir, tokens, dryRun).pipe(failAs("error"))),
);

const piKeys = Command.make("pi-keys", { dryRun }, ({ dryRun }) =>
  Effect.flatMap(piFolder, (dir) => deployKeys(dir, dryRun).pipe(failAs("error"))),
);

export const bstackCommand = Command.make("bstack").pipe(
  Command.withDescription("The logins and models behind bstack's roles"),
  Command.withSubcommands([
    preparePi,
    piModels,
    bridgeReserve,
    piKeys,
    Command.make("status", {}, () => status).pipe(
      Command.withDescription("What is logged in, and which model each role gets"),
    ),
  ]),
);
