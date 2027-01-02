// bercail install, the part ported so far: the tools lib/deps.json says
// bercail needs. An entry's install map gives each OS a mise spec, run as
// `mise use -g <spec>`, or the argv of the tool's own installer when mise has
// none (Herdr), or a spec per CPU for a download pinned by its checksum
// (bgrep); a tool missing on an OS or CPU it leaves out is reported. Each
// missing tool is asked about first. Bash passes the selected skills to
// skill-copy.
import { Console, Effect, FileSystem, Option, Schema, Stdio, Stream, Terminal } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import deps from "../../lib/deps.json" with { type: "json" };
import { configMigrate } from "../configMigrations.ts";
import { FileError } from "../files.ts";
import { installCompiled } from "../installCompiled.ts";
import { installHerdr } from "../installHerdr.ts";
import { installHerdrMods } from "../installHerdrMods.ts";
import { installShep } from "../installShep.ts";
import { bindings, defaultAgent, postUpdateHook } from "../omarchy.ts";
import { Env, Host, Hyprland, Proc, Which } from "../platform/capabilities.ts";
import type { Os } from "../platform/Platform.ts";
import { Platform } from "../platform/Platform.ts";
import { configValue, readUserConfig, UserConfig } from "../platform/config.ts";
import { selectSource, sourceTree } from "../platform/posix/installSource.ts";
import { shellRc } from "../shellRc.ts";
import { copier, kind, skillCopy } from "../skillCopy.ts";
import { skillRetire } from "../skillRetire.ts";
import { skillIds } from "../skills.ts";
import { ExitWith, Failed, failAs } from "./failed.ts";

const Run = Schema.Union([Schema.String, Schema.NonEmptyArray(Schema.String)]);
const PerCpu = Schema.Struct({ x64: Schema.optional(Schema.String), arm64: Schema.optional(Schema.String) });
const Way = Schema.Union([Run, PerCpu]);
const isRun = Schema.is(Run);
const Deps = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    install: Schema.optional(
      Schema.Struct({
        bin: Schema.optional(Schema.String),
        linux: Schema.optional(Way),
        macos: Schema.optional(Way),
        windows: Schema.optional(Way),
      }),
    ),
  }),
);

// Each tool bercail needs, in lib/deps.json's order, with the command
// that shows it is there and how this OS installs it, on CPU (x64 or arm64).
const installs = (os: Os, cpu: "x64" | "arm64") =>
  Schema.decodeUnknownSync(Deps)(deps).flatMap(({ name, install }) => {
    const way = install?.[os];
    return install === undefined
      ? []
      : [{ name, bin: install.bin ?? name, way: way === undefined || isRun(way) ? way : way[cpu] }];
  });

const statechartEnabled = Effect.map(UserConfig, ({ records }) =>
  Option.exists(records, (all) => configValue(all, ["bstack"], "statechart") === "true"),
);

const selected = Command.make("skill-ids", {}, () =>
  Effect.flatMap(statechartEnabled, (enabled) => Console.log(skillIds(enabled).join("\n"))),
).pipe(Command.withDescription("List the skills selected for deployment, in install order"));

const preview = Flag.Boolean("dry-run").pipe(Flag.withDefault(false));
const canonical = Argument.String("canonical").pipe(Argument.withSchema(Schema.NonEmptyString));
const names = Argument.String("skill").pipe(
  Argument.filter(
    (id) => /^[a-z][a-z0-9-]*$/.test(id),
    () => "a skill id",
  ),
  Argument.atLeast(1),
);

const sourceRoot = Argument.String("source").pipe(Argument.withSchema(Schema.NonEmptyString));

// Before migrations. Bash supplies default_user_config on stdin, the same template
// it uses when a source install has no compiled bercail yet.
const defaultConfig = Effect.fn(function* (dir: string, dry: boolean) {
  const file = `${dir}/config.toml`;
  const type = yield* kind(file);
  if (type === "File") {
    const { records } = yield* readUserConfig(file);
    const review = (Option.isSome(records) ? configValue(records.value, ["layout"], "review") : undefined) ?? "tuicr";
    return yield* Console.log(`→ using existing config: ${file} (review: ${review === "hunk" ? "hunk diff" : review})`);
  }
  if (dry) {
    return yield* Console.log(`→ [dry-run] would write default ${file}`);
  }
  if (type !== undefined) {
    return yield* new FileError({ message: `${file} is not a regular file` });
  }
  const template = yield* Stdio.Stdio.use((stdio) => Stream.mkString(Stream.decodeText(stdio.stdin)));
  if (!template.trim()) {
    return yield* new FileError({ message: "missing default config on stdin" });
  }
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(dir, { recursive: true });
  // A config created while we read stdin belongs to the user.
  yield* fs.writeFileString(file, template, { flag: "wx" });
  yield* Console.log(`→ saved default config to ${file}`);
});

// Probe the whole tree before choosing a writer. Bash handles raw filename bytes
// and lets cp decide whether to create the target of a dangling dotfile link.
const shippedConfig = Effect.fn(function* (src: string, dir: string, dry: boolean, step: "probe" | "shipped") {
  if ((yield* kind(src, false)) !== "Directory") {
    return;
  }
  const { treeFiles, copy } = yield* copier(dry);
  for (const rel of yield* treeFiles(src)) {
    if (rel === "config.toml") {
      continue;
    }
    const dest = `${dir}/${rel}`;
    if (step === "shipped") {
      yield* copy(`${src}/${rel}`, dest);
    } else if ((yield* kind(dest, false)) === "SymbolicLink" && (yield* kind(dest)) === undefined) {
      return yield* new Failed();
    }
  }
});

const config = Command.make(
  "config",
  {
    step: Argument.Literals("step", ["probe", "default", "shipped"]),
    dry: preview,
    dir: Argument.String("directory").pipe(Argument.withSchema(Schema.NonEmptyString)),
    source: sourceRoot.pipe(Argument.optional),
  },
  ({ step, dry, dir, source }) =>
    Effect.gen(function* () {
      const src = Option.getOrUndefined(source);
      // Only Bash can distinguish a literal U+FFFD from a lossy path argument.
      if (dir.includes("\uFFFD") || src?.includes("\uFFFD")) {
        yield* Console.error("error: ambiguous config directory name; use the Bash installer");
        return yield* new Failed();
      }
      if (step === "default") {
        return yield* defaultConfig(dir, dry).pipe(failAs("error"));
      }
      if (src) {
        yield* shippedConfig(src, dir, dry, step).pipe(failAs("error"));
      }
      if (step === "probe") {
        return yield* Console.log("install-config-v1");
      }
      if (!src) {
        yield* Console.error("error: install config shipped needs a source directory");
        return yield* new Failed();
      }
      // After lib deployment. A tree without config/bercail still retires the
      // webhook example, never the person's notify.d.
      const example = `${dir}/notify.sink.example`;
      if (dry) {
        return yield* Console.log(`→ [dry-run] rm -f ${example}`);
      }
      const proc = yield* Proc;
      const { exitCode } = yield* proc.run("rm", ["-f", "--", example], { inheritOutput: true }).pipe(failAs("error"));
      if (exitCode !== 0) {
        return yield* new ExitWith({ code: exitCode });
      }
    }),
).pipe(Command.withDescription("Write a missing user config or copy the shipped config files"));

const migrate = Command.make(
  "config-migrate",
  {
    step: Argument.Literals("step", ["probe", "graphite", "bstack"]),
    dry: preview,
    file: Argument.String("config").pipe(Argument.withSchema(Schema.NonEmptyString)),
    lead: Argument.String("lead").pipe(Argument.withSchema(Schema.NonEmptyString)),
  },
  ({ step, dry, file, lead }) => configMigrate(step, dry, file, lead).pipe(failAs("error")),
).pipe(Command.withDescription("Move Graphite settings to [git] or remove the old bstack switch"));

const herdr = Command.make(
  "herdr",
  {
    step: Argument.Literals("step", ["probe", "layout", "keys"]),
    dry: preview,
    force: Flag.Boolean("force").pipe(Flag.withDefault(false)),
    source: sourceRoot,
    lib: Argument.String("lib").pipe(Argument.withSchema(Schema.NonEmptyString)),
    dest: Argument.String("destination").pipe(Argument.withSchema(Schema.NonEmptyString)),
    shipped: Argument.String("shipped").pipe(Argument.withSchema(Schema.NonEmptyString)),
  },
  (args) => installHerdr(args).pipe(failAs("error")),
).pipe(Command.withDescription("Deploy the Herdr app's layout or merge its key bindings"));

const herdrMods = Command.make(
  "herdr-mods",
  {
    step: Argument.Literals("step", ["probe", "copy", "check"]),
    dry: preview,
    source: Flag.String("source").pipe(Flag.optional),
    dest: Argument.String("destination").pipe(Argument.withSchema(Schema.NonEmptyString)),
    entries: Argument.String("file-or-mod").pipe(Argument.atLeast(1)),
  },
  (args) => installHerdrMods(args).pipe(failAs("error")),
).pipe(Command.withDescription("Copy the shipped Herdr mod files or check the installed mods in isolation"));

const shep = Command.make(
  "shep",
  {
    step: Argument.Literals("step", ["probe", "copy"]),
    dry: preview,
    source: sourceRoot,
    dest: Argument.String("destination").pipe(Argument.withSchema(Schema.NonEmptyString)),
    entries: Argument.String("extension").pipe(Argument.atLeast(1)),
  },
  (args) =>
    installShep(args).pipe(
      Effect.catchIf(
        (error) => error._tag !== "ExitWith",
        (error) => failAs("error")(Effect.fail(error)),
      ),
    ),
).pipe(Command.withDescription("Prune Shep's Pi extensions and install its rules, brief and extensions"));

const source = Command.make(
  "source",
  {
    step: Argument.Literals("step", ["select"]),
    given: Argument.String("given"),
    running: Argument.String("running"),
    record: Argument.String("record"),
    release: Argument.String("release"),
  },
  ({ given, running, record, release }) =>
    Effect.gen(function* () {
      const selection = yield* selectSource(given, running, record, release);
      if (!selection) {
        return yield* new Failed();
      }
      // Keep trailing line breaks through Bash command substitution.
      yield* Console.log(`install-source-v1:${selection.kind}:${selection.dir}.`);
    }),
).pipe(Command.withDescription("Select the source tree for the installer"));

const installRecord = Command.make(
  "record",
  {
    step: Argument.Literals("step", ["probe", "write"]),
    dry: preview,
    src: sourceRoot,
    share: Argument.String("share").pipe(Argument.withSchema(Schema.NonEmptyString)),
  },
  ({ step, dry, src, share }) =>
    Effect.gen(function* () {
      const { PATH = "" } = yield* (yield* Env).vars;
      if ([src, share, PATH].some((path) => path.includes("\uFFFD"))) {
        return yield* new Failed();
      }
      if (step === "probe") {
        return yield* Console.log("install-record-v1");
      }
      // Bash owns the redirect diagnostics, including failures after mkdir.
      // Pass data as arguments only. -p keeps BASH_ENV out of the child.
      const proc = yield* Proc;
      const run = Effect.fn(function* (command: string, ...args: Array<string>) {
        const { exitCode } = yield* proc
          .run("/bin/bash", ["-p", "-c", command, "bercail install record", ...args], {
            inheritOutput: true,
            keepOutputOnSignal: true,
          })
          .pipe(failAs("error"));
        if (exitCode !== 0) {
          return yield* new ExitWith({ code: exitCode });
        }
      });
      const info = (message: string) => run(String.raw`printf "%s\n" "$1"`, `→ ${message}`);
      if (dry) {
        yield* info(`[dry-run] mkdir -p ${share}`);
        return yield* info(`[dry-run] would record install source ${src}`);
      }
      // Keep Bash waiting for mkdir so it reports a signal instead of execing it.
      yield* run('"$@"; exit $?', "mkdir", "-p", share);
      yield* run(String.raw`printf "%s\n" "$1" >"$2"`, src, `${share}/source-path`);
      yield* info(`recorded install source: ${src}`);
    }),
).pipe(Command.withDescription("Record the source tree for the next update"));

// Plan only: the steps share the installer's shell and its configuration.
const refuseReconfigure = (message: string) => Console.log(`install-reconfigure-v1:stop:${message}`);
const reconfigure = Command.make(
  "reconfigure",
  {
    step: Argument.Literals("step", ["plan"]),
    mode: Argument.Literals("mode", ["client", "full"]),
    src: Argument.String("source"),
    record: Argument.String("record"),
  },
  ({ mode, src, record }) =>
    Effect.gen(function* () {
      if (src.includes("\uFFFD") || record.includes("\uFFFD")) {
        return yield* new Failed();
      }
      if (mode === "client") {
        return yield* refuseReconfigure(
          "this is a client install: skills, Pi and bstack live on the backend; run bercail reconfigure there",
        );
      }
      if (!(yield* sourceTree(Buffer.from(src)))) {
        return yield* refuseReconfigure(
          `no bercail tree at ${src} to deploy from, and ${record} names none: run ./install.sh in your clone, or bercail update for the latest release`,
        );
      }
      yield* Console.log(
        "install-reconfigure-v1:run:prompt_user_config deploy_skills ensure_pi ensure_tuicr ensure_dolt ensure_statechart_tools deploy_bstack sync_omarchy_default_agent",
      );
    }),
).pipe(Command.withDescription("Check the source tree and plan the reconfigure steps"));

const compiled = Command.make(
  "compiled",
  {
    step: Argument.Literals("step", ["runtime", "build-id", "plan", "bundle", "lib-probe", "lib-copy"]),
    dry: preview,
    args: Argument.String("arg").pipe(Argument.variadic()),
  },
  ({ step, dry, args }) => installCompiled(step, dry, args).pipe(Effect.mapError(() => new Failed())),
).pipe(Command.withDescription("Select install artifacts, read a build ID, bundle a clone or stage its library"));

const restartFollower = Command.make(
  "restart-follower",
  { step: Argument.Literals("step", ["probe", "run"]) },
  ({ step }) =>
    Effect.gen(function* () {
      if (step === "probe") {
        return yield* Console.log("install-restart-follower-v1");
      }
      const proc = yield* Proc;
      const hc = (yield* (yield* Env).vars).HC_BIN || "hc";
      // Let jq reject malformed input without waiting for a helper that inherited
      // hc's stdout. A real pipe also keeps both exit statuses in the decision.
      const lookup = `exec -- "$@" | jq -e '.state == "live"'`;
      const args = ["-o", "pipefail", "-c", lookup, "lookup", hc, "get", "bercail-notify", "--json"];
      const live = proc.run("bash", args, { silent: true }).pipe(
        Effect.map(({ exitCode }) => exitCode === 0),
        Effect.orElseSucceed(() => false),
      );
      if (!(yield* live)) {
        return;
      }
      // A --rm terminal can disappear before kill returns, so check again even on failure.
      yield* proc.run(hc, ["kill", "bercail-notify"], { silent: true }).pipe(Effect.ignore);
      if (yield* live) {
        yield* Console.error("could not restart the notify follower; run: hc kill bercail-notify");
      } else {
        yield* Console.log("restarted the notify follower (hc terminal bercail-notify)");
      }
    }),
).pipe(Command.withDescription("End the live notify follower so it restarts on the updated bercail"));

const copy = Command.make(
  "skill-copy",
  {
    dryRun: preview,
    source: sourceRoot,
    dir: canonical,
    ids: names,
  },
  ({ source, dir, ids, dryRun }) => skillCopy(source, dir, ids, dryRun).pipe(failAs("error: copying skills")),
).pipe(Command.withDescription("Copy the selected skill trees into the canonical skills directory"));

const piRoot = Argument.String("pi").pipe(Argument.withSchema(Schema.NonEmptyString));
const retire = Command.make(
  "skill-retire",
  {
    dryRun: preview,
    dir: canonical,
    pi: piRoot,
    checkStatechart: Flag.Boolean("check-statechart").pipe(Flag.withDefault(false)),
    source: sourceRoot.pipe(Argument.optional),
  },
  ({ dryRun, dir, pi, checkStatechart, source }) =>
    Effect.gen(function* () {
      // The standalone --check-statechart form has only the installer's explicit tree.
      const tree = checkStatechart ? (yield* (yield* Env).vars).INSTALL_SRC : undefined;
      const src = Option.getOrUndefined(source) ?? (tree ? `${tree}/skills` : undefined);
      // A fresh invocation after copying sees any change since skill-ids.
      yield* skillRetire(
        dir,
        pi,
        dryRun,
        src && !(yield* statechartEnabled) ? { action: "deploy", source: src } : "retired",
      );
    }).pipe(failAs("error: retiring skills")),
).pipe(Command.withDescription("Remove retired skills and, with a source, unchanged disabled statechart"));

const remove = Command.make(
  "skill-remove",
  { dryRun: preview, source: sourceRoot, dir: canonical, pi: piRoot },
  ({ dryRun, source, dir, pi }) =>
    skillRetire(dir, pi, dryRun, { action: "uninstall", source }).pipe(failAs("error: removing managed skills")),
).pipe(Command.withDescription("Uninstall unchanged skills, their Pi links and retired files"));

const omarchy = Command.make(
  "omarchy",
  {
    step: Argument.Literals("step", ["probe", "agent", "bindings", "lua", "conf", "hook"]),
    dry: preview,
    reconfigure: Flag.Boolean("reconfigure").pipe(Flag.withDefault(false)),
    focus: Flag.Boolean("launch-or-focus").pipe(Flag.withDefault(false)),
  },
  ({ step, dry, reconfigure, focus }) =>
    Effect.gen(function* () {
      if (step === "probe") {
        return;
      }
      const { HOME: home } = yield* (yield* Env).vars;
      if (!home || home.includes("\uFFFD")) {
        yield* Console.error("error: check HOME for non-UTF-8 bytes before setting up Omarchy");
        return yield* new Failed();
      }
      if (step === "agent") {
        return yield* defaultAgent(home, dry, reconfigure).pipe(failAs("error: setting the Omarchy agent"));
      }
      if (step === "hook") {
        return yield* postUpdateHook(home, dry);
      }
      return yield* bindings(home, step, focus, dry).pipe(failAs("error: patching Hyprland bindings"));
    }),
).pipe(Command.withDescription("Set up the Omarchy agent, Hyprland bindings and update hook"));

const rc = Command.make(
  "shell-rc",
  { step: Argument.Literals("step", ["probe", "upsert", "remove"]), dry: preview },
  ({ step, dry }) => shellRc(step, dry).pipe(failAs("error: editing shell startup file")),
).pipe(Command.withDescription("Install or remove the bercail shell marker block"));

// After mise, or without it. The upstream installers only need curl; of
// those, only tuicr tries pacman, and does so even on Omarchy.
const system = Command.make(
  "system",
  { tool: Argument.Literals("tool", ["probe", "git", "fzf", "jq", "curl", "tuicr-curl"]), dryRun: preview },
  ({ tool, dryRun }) =>
    Effect.gen(function* () {
      const linux = yield* Effect.serviceOption(Hyprland);
      if (Option.isNone(linux)) {
        yield* Console.error("error: install system needs Linux");
        return yield* new Failed();
      }
      const env = yield* (yield* Env).vars;
      const { HOME = "", PATH = "" } = env;
      // Spawn searches PATH literally. Use the same directories as the probe,
      // leaving shell-only expansions and unrepresentable paths to bootstrap.
      const dirs = PATH.split(":").map((dir) =>
        dir === "~" || dir.startsWith("~/") ? HOME + dir.slice(1) : dir || ".",
      );
      if (dirs.some((dir) => dir.startsWith("~") || dir.includes(":") || dir.includes("\uFFFD"))) {
        yield* Console.error("error: install system needs a PATH without shell expansions or invalid bytes");
        return yield* new Failed();
      }
      if (tool === "probe") {
        return;
      }
      const proc = yield* Proc;
      const fs = yield* FileSystem.FileSystem;
      const pkg = tool === "tuicr-curl" ? "curl" : tool;
      // Bash's command -v accepts even a non-executable file. Which would
      // reject it and potentially start a second installer under sudo.
      const has = (name: string) =>
        Effect.findFirst(dirs, (dir) =>
          fs.stat(`${dir}/${name}`).pipe(
            Effect.map((info) => info.type !== "Directory"),
            Effect.orElseSucceed(() => false),
          ),
        ).pipe(Effect.map(Option.isSome));
      const installers = [
        { bin: "omarchy", via: "omarchy pkg add", argv: ["omarchy", "pkg", "add", pkg] },
        { bin: "brew", via: "brew", argv: ["brew", "install", pkg] },
        { bin: "apt-get", via: "apt", argv: ["sudo", "apt-get", "install", "-y", pkg] },
        { bin: "pacman", via: "pacman", argv: ["sudo", "pacman", "-S", "--needed", "--noconfirm", pkg] },
      ] as const;
      for (const { bin, via, argv } of installers) {
        if (bin === "brew" && pkg === "curl") {
          continue;
        }
        if (bin === "pacman" && tool !== "tuicr-curl") {
          if (tool === "curl" || (yield* linux.value.hasOmarchy(HOME))) {
            continue;
          }
        }
        // A failed installer may still have put the tool on PATH. Brew alone
        // checks after success instead, and falls through even on a dry run.
        if (bin !== "brew" && (yield* has(pkg))) {
          yield* Console.log(`→ present: ${pkg}`);
          return;
        }
        if (!(yield* has(bin))) {
          continue;
        }
        yield* Console.log(`→ installing via ${via}: ${pkg}`);
        if (dryRun) {
          yield* Console.log(`→ [dry-run] ${argv.join(" ")}`);
        } else {
          const [command, ...args] = argv;
          const installed = yield* proc
            .run(command, args, {
              env: { ...env, PATH: dirs.join(":") },
              stdin: "terminal",
              inheritOutput: true,
              keepOutputOnSignal: true,
            })
            .pipe(
              Effect.map(({ exitCode }) => exitCode === 0),
              Effect.catch(() =>
                Effect.gen(function* () {
                  const reason = (yield* has(command)) ? "cannot execute" : "command not found";
                  yield* Console.error(`warning: ${command}: ${reason}`);
                  return false;
                }),
              ),
            );
          if (!installed) {
            continue;
          }
        }
        if (bin !== "brew" || (yield* has(pkg))) {
          return;
        }
      }
      // curl is best effort: the download itself reports a failure.
      if (pkg !== "curl") {
        yield* Console.error(`warning: missing ${pkg} (install via mise, omarchy pkg add, brew, apt, or pacman)`);
        return yield* new Failed();
      }
    }),
).pipe(Command.withDescription("Install a Linux package without mise or prompts"));

export const install = Command.make(
  "install",
  {
    yes: Flag.Boolean("yes").pipe(
      Flag.withAlias("y"),
      Flag.withDefault(false),
      Flag.withDescription("install each missing tool without asking"),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("print what would run; ask and install nothing"),
    ),
  },
  ({ yes, dryRun }) =>
    Effect.gen(function* () {
      const { os, target } = yield* Platform;
      const which = yield* Which;
      const host = yield* Host;
      const proc = yield* Proc;
      const terminal = yield* Terminal.Terminal;
      // mise holds a release back a day by default; a minimum in lib/deps.json
      // can move the day one comes out.
      const env = { ...(yield* (yield* Env).vars), MISE_MINIMUM_RELEASE_AGE: "0s" };
      const hasMise = Option.isSome(yield* which.find("mise"));
      let missing = 0;
      const lack = (message: string) => {
        missing += 1;
        return Console.error(`warning: ${message}`);
      };
      // No answer, or no terminal to read one from, is no.
      const ask = (question: string) =>
        terminal.display(`${question} [y/N] `).pipe(
          Effect.andThen(terminal.readLine),
          Effect.map((reply) => /^[Yy]$/.test(reply.trim())),
          Effect.orElseSucceed(() => false),
        );

      // Platform's targets end in x64 or arm64, the only CPUs bercail builds for.
      for (const tool of installs(os, target.endsWith("-arm64") ? "arm64" : "x64")) {
        // worktrunk is git-wt on Windows, where wt is Windows Terminal.
        const bin = tool.name === "worktrunk" ? host.worktrunk : tool.bin;
        if (Option.isSome(yield* which.find(bin))) {
          yield* Console.log(`→ present: ${bin}`);
          continue;
        }
        if (tool.way === undefined) {
          yield* lack(`missing ${bin}: not on PATH, and bercail does not install ${tool.name} on ${target}`);
          continue;
        }
        if (typeof tool.way === "string" && !hasMise) {
          yield* lack(`missing ${bin}: it installs with mise, and there is no mise on PATH (https://mise.jdx.dev)`);
          continue;
        }
        const [command, ...args] = typeof tool.way === "string" ? ["mise", "use", "-g", tool.way] : tool.way;
        const shown = [command, ...args.map((arg) => (arg.includes(" ") ? `'${arg}'` : arg))].join(" ");
        if (dryRun) {
          yield* Console.log(`→ [dry-run] ${shown}`);
          continue;
        }
        if (!yes && !(yield* ask(`install ${tool.name}: ${shown}?`))) {
          yield* lack(`missing ${bin}: not installed`);
          continue;
        }
        yield* Console.log(`→ installing ${tool.name}: ${shown}`);
        const exitCode = yield* proc.run(command, args, { env, inheritOutput: true }).pipe(
          Effect.map((result) => result.exitCode),
          Effect.orElseSucceed(() => undefined),
        );
        if (exitCode !== 0) {
          const why = exitCode === undefined ? `cannot start ${command}` : `exit ${exitCode}`;
          yield* lack(`${tool.name} did not install (${shown}: ${why})`);
        }
      }
      if (missing > 0) {
        yield* Console.error(`error: ${missing} tool(s) still missing; run bercail install again once fixed`);
        return yield* new Failed();
      }
    }),
).pipe(
  Command.withDescription("Install the tools bercail needs, asking first (the part ported so far)"),
  Command.withSubcommands([
    system,
    config,
    migrate,
    herdr,
    herdrMods,
    shep,
    source,
    installRecord,
    reconfigure,
    compiled,
    restartFollower,
    selected,
    copy,
    retire,
    remove,
    omarchy,
    rc,
  ]),
);
