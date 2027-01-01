// Bstack status, deployment's launcher inputs and the steps that touch Pi's own folder.
// None calls a model.
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { freeModel } from "../../bstack/pi/extensions/model-pin.ts";
import type { Catalog, PiProvider, Provider } from "../bstack.ts";
import { BRIDGE, catalog, modelsText, NAMED, newestListed, profiles, providers, releases, variant } from "../bstack.ts";
import { bridgeCached, bridgeDeclared, claudeLogin, listModels, piReady } from "../bstackLogins.ts";
import { deployKeys, mergeModels, reserveBridge } from "../bstackPi.ts";
import { publishProfile } from "../bstackProfile.ts";
import { removeProfile } from "../bstackRemove.ts";
import { Env, Paths, Proc, Which } from "../platform/capabilities.ts";
import { configValue, UserConfig } from "../platform/config.ts";
import { foreground } from "../platform/foreground.ts";
import { get } from "../platform/toml.ts";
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

// Compare the exact id Pi gets, stripping only a valid thinking level. Catalog rows are bytes.
const listed = (rows: Catalog["rows"], model: string) => {
  const id = shown(model).replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/, "");
  const bytes = Buffer.from(id).toString("latin1");
  return rows.some((row) => row.id === bytes);
};

// Deployment uses sort -V, including its tie-break on zero-padded releases.
// Keep the last row even on failure: with pipefail, GPT then tries the next flavor too.
const versionListed = Effect.fn(function* (rows: Catalog["rows"], family: string, from: ReadonlyArray<PiProvider>) {
  const proc = yield* Proc;
  for (const provider of from) {
    const picks: Array<string> = [];
    for (const pattern of releases(family, provider)) {
      const ids = rows.map((row) => row.id).filter((id) => pattern.test(id));
      if (ids.length === 0) {
        continue;
      }
      const { stdout, exitCode } = yield* proc
        .run("sort", ["-V"], {
          stdin: Buffer.from(`${ids.join("\n")}\n`),
          keepOutputOnSignal: true,
          stderrFd: 2,
        })
        .pipe(Effect.orElseSucceed(() => ({ stdout: "", exitCode: 1 })));
      const last = stdout.replace(/\n$/, "").split("\n").at(-1);
      if (last) {
        picks.push(last);
        if (exitCode === 0) {
          break;
        }
      }
    }
    if (picks.length > 0) {
      return picks.join("\n");
    }
  }
  return undefined;
});

// Ask for logins and the offline catalog once, even with neither login: the
// fallback pins still follow the catalog. Status keeps its own numeric ordering.
const loadState = Effect.fn(function* (caller: "deploy" | "status") {
  const user = yield* UserConfig;
  const records = Option.getOrElse(user.records, () => []);
  const value = (key: string) => configValue(records, ["bstack"], key) ?? "";
  // Node reads bytes that are not UTF-8 as U+FFFD and passes that on; the variable may name a login's folder.
  if (Object.values(yield* (yield* Env).vars).some((text) => text.includes("\uFFFD"))) {
    const which = caller === "status" ? "below" : "used to pick models";
    yield* warn(`an environment variable may not be UTF-8, so the logins ${which} may be wrong`);
  }

  // Without Pi no login counts, not even Claude Code's.
  const pi = Option.getOrUndefined(yield* (yield* Which).find("pi"));
  const claude = (pi !== undefined || caller === "status") && (yield* claudeLogin) === true;
  const ready = new Set<Provider>();
  if (pi !== undefined) {
    for (const provider of [...providers("claude"), ...providers("gpt")]) {
      if (provider === "claude-bridge" ? claude : yield* piReady(pi, provider)) {
        ready.add(provider);
      }
    }
  }
  const { bridge, rows, complete } = pi === undefined ? catalog(1, "") : yield* listModels(pi);
  const loggedIn = (family: string) => providers(family).filter((provider) => ready.has(provider));
  const pick = Effect.fn(function* (family: string, from: ReadonlyArray<PiProvider> = loggedIn(family)) {
    const model = caller === "status" ? newestListed(rows, family, from) : yield* versionListed(rows, family, from);
    const level = model === undefined ? "" : variant(rows, model, value("effort") || "high");
    return level === "" ? (model ?? "") : `${model}#${level}`;
  });
  const lists = yield* resolveLists(rows, complete, ready).pipe(failAs("error"));
  const resolve = Effect.fn(function* (spec: string) {
    const [, name, level] =
      /^(claude|fable|gpt|opus|sonnet|astra|sol)(?:[:#](off|minimal|low|medium|high|xhigh|max))?$/.exec(spec) ?? [];
    if (name === undefined) {
      return spec;
    }
    const pinned = ["claude", "fable", "gpt"].includes(name) ? value(name) : "";
    const model = pinned || (yield* pick(name));
    return pinned || model === "" || level === undefined ? model : `${model.split("#", 1)[0]}#${level}`;
  });
  // An old grok means the default. Only the judge tries other families.
  const roleModel = Effect.fn(function* (role: (typeof ROLES)[number]) {
    const set = value(role);
    const spec = set === "" || set === "grok" ? "gpt" : set;
    for (const family of role === "judge" ? [spec, "gpt", "fable", "claude"] : [spec]) {
      const model = yield* resolve(family);
      if (model) {
        return model;
      }
    }
    return "";
  });
  return { value, pi, claude, bridge, rows, complete, loggedIn, pick, resolve, roleModel, lists };
});

export const resolveLists = Effect.fn(function* (rows: Catalog["rows"], complete: boolean, ready: Set<Provider>) {
  const user = yield* UserConfig;
  const records = Option.getOrElse(user.records, () => []);
  const effort = configValue(records, ["bstack"], "effort") || "high";
  const lists: Record<string, Array<string>> = {};
  for (const role of [...profiles, "builder", "builder_small", "judge", "web_reader"] as const) {
    // A wrong type disappears from the typed view; only an absent key means defaults.
    if (!get(records, ["models"], role)) {
      continue;
    }
    const specs = user.config.models?.[role];
    const error = (why: string) => Effect.fail({ message: `[models] ${role}: ${why}` });
    if (!specs?.length) {
      return yield* error("set a nonempty list of family names or provider/model ids in config.toml");
    }
    if (!complete || !rows.length) {
      return yield* error("cannot check models: pi --list-models did not return a complete catalog");
    }
    const pins: Array<string> = [];
    for (const spec of specs) {
      const from = providers(spec).filter((p) => ready.has(p));
      const pin = spec.includes("/") ? spec : newestListed(rows, spec, from.length ? from : providers(spec));
      const exact = Buffer.from(pin ?? "").toString("latin1");
      if (!pin || freeModel(pin) || /[\s,#]/.test(pin) || !rows.some(({ id }) => id === exact)) {
        return yield* error(
          `${JSON.stringify(spec)}: choose a paid family or exact provider/model from pi --list-models`,
        );
      }
      const level = variant(rows, exact, role === "web_reader" ? "low" : effort);
      pins.push(level ? `${pin}:${level}` : pin);
    }
    lists[role] = pins;
  }
  return lists;
});

const status = Effect.gen(function* () {
  const paths = yield* Paths;
  const user = yield* UserConfig;
  if (paths.piAgent === undefined) {
    yield* Console.error("error: bercail bstack is not on this OS yet");
    return yield* new Failed();
  }
  const { value, pi, claude, bridge, rows, loggedIn, resolve, roleModel, lists } = yield* loadState("status");
  const configured = Object.entries(lists);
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
    configured.length
      ? "  on a plan limit: try the next listed model; all limited: web reader stops, others wait for reset"
      : "  on a plan limit: desks Astra > Opus, Shep and Discuss Opus only, background Shep Astra only, the judge Sol > Sonnet > GLM; all limited: wait for the first reset",
  );
  yield* log("  logins:");
  for (const family of ["claude", "gpt"] as const) {
    const model = yield* resolve(family);
    if (loggedIn(family).length > 0) {
      yield* log(`    ok  ${family}  ${PLAN[family]}  ${shown(model || "no model listed")} (${source(family)})`);
    } else if (model !== "") {
      yield* log(`    ok  ${family}  ${shown(model)} (pinned; not logged in: ${LOGIN[family]})`);
    } else {
      yield* log(`    --  ${family}  ${PLAN[family]}  log in: ${LOGIN[family]}`);
    }
  }
  const fable = yield* resolve("fable");
  if (fable !== "") {
    yield* log(`    ok  fable  ${shown(fable)} (${source("fable")}): background Shep without a GPT model`);
  }
  yield* log(configured.length ? "  [bstack] roles (judge reviews PRs):" : "  roles:");
  for (const role of ROLES) {
    const model = yield* roleModel(role);
    const note = !model || !rows.length || listed(rows, model) ? "" : "  (not in pi --list-models)";
    yield* log(`    ${role} = ${shown(model || "(the default model in Pi)")}${note}`);
  }
  if (configured.length) {
    yield* log("  [models]:");
    for (const [role, pins] of configured) {
      yield* log(`    ${role} = ${pins.join(" > ")}`);
    }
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

const resolveModels = Effect.gen(function* () {
  const { value, pi, rows, complete, pick, resolve, roleModel, lists } = yield* loadState("deploy");
  const newest = Effect.fn(function* (family: string) {
    return (yield* versionListed(rows, family, providers(family))) ?? NAMED[family];
  });
  const claude = yield* resolve("claude");
  const fable = yield* resolve("fable");
  const gpt = yield* resolve("gpt");
  const opencode = value("opencode");
  const lead = lists.lead?.[0] ?? (yield* roleModel("lead"));
  const judge = yield* roleModel("judge");
  const build = yield* roleModel("build");
  // Check pins first so a role that inherits a bad pin points to the key to fix.
  if (complete && rows.length > 0) {
    for (const [key, model] of Object.entries({ claude, fable, gpt, opencode, lead, build, judge })) {
      const spec = value(key);
      if (spec && model && !listed(rows, model)) {
        yield* Console.error(
          `error: [bstack] ${key} = ${JSON.stringify(spec)} is not in pi --list-models. Fix or clear it in config.toml, then run bercail reconfigure`,
        );
        return yield* new Failed();
      }
    }
  }
  const models = modelsText(rows, {
    claude,
    fable,
    gpt,
    opencode: opencode || (yield* newest("deepseek")),
    sonnet: yield* newest("sonnet"),
    glm: yield* newest("glm"),
    lists,
  });
  const sol = yield* resolve("sol");
  const flash = yield* pick("deepseek", ["opencode-go"]);
  const deepseek = flash && pi && (yield* piReady(pi, "opencode-go")) ? flash : undefined;
  yield* log(JSON.stringify({ lead, build, judge, claude, fable, gpt, sol, deepseek, models, lists }));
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
    dry: dryRun,
  },
  ({ min, dry }) =>
    Effect.gen(function* () {
      const dir = yield* piFolder;
      if (!(yield* versionOk(min))) {
        yield* warn(`bstack needs Pi >=${min}`);
        return yield* new Failed();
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
    Command.make(
      "publish-profile",
      {
        work: Argument.String("work"),
        source: Argument.String("source"),
        retired: Argument.String("retired").pipe(Argument.variadic()),
        dryRun,
      },
      ({ work, source, retired, dryRun }) => publishProfile(work, source, retired, dryRun).pipe(failAs("error")),
    ),
    Command.make(
      "remove-profile",
      {
        probe: Flag.Boolean("probe").pipe(Flag.withDefault(false)),
        retired: Argument.String("retired").pipe(Argument.variadic()),
        dryRun,
      },
      ({ probe, retired, dryRun }) =>
        probe ? log("bstack-remove-v1") : removeProfile(retired, dryRun).pipe(failAs("error")),
    ),
    piModels,
    Command.make("resolve-models", {}, () => resolveModels),
    bridgeReserve,
    piKeys,
    Command.make("status", {}, () => status).pipe(
      Command.withDescription("What is logged in, and which model each role gets"),
    ),
  ]),
);
