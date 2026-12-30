// Bstack owns this profile, not Pi's agent folder. Each file changes by rename
// so a running desk can finish reading the previous version.
import { randomBytes } from "node:crypto";
import { Console, Effect, FileSystem, Option, Schema } from "effect";
import inventory from "../lib/bstack-profile.json" with { type: "json" };
import { BRIDGE } from "./bstack.ts";
import { outsideShare } from "./bstackPi.ts";
import { failAs } from "./commands/failed.ts";
import { FileError, readText, writeText } from "./files.ts";
import { Env, Paths, Proc, Which } from "./platform/capabilities.ts";
import { configValue, UserConfig } from "./platform/config.ts";
import { copier, kind } from "./skillCopy.ts";
import { sha256 } from "./skillOwnership.ts";
import { skillIds } from "./skills.ts";

const { rendered, web, commands, extras, license } = inventory;
export const EMPHASIS = inventory.emphasis;
const extensions = [...inventory.extensions, EMPHASIS];
const copied = [...extensions, ...extras, ...web, license];
export const bstackProfileFiles = [...rendered, ...extensions, ...web, inventory.models, ...commands, inventory.roles];
export const profileInventory = new Set(Object.values(inventory).flat());

export const retiredTemplates = Effect.fn(function* (
  dir: string,
  retired: ReadonlyArray<string>,
  mode: "publish" | "remove",
) {
  const proc = yield* Proc;
  const files: Array<string> = [];
  for (const name of retired) {
    const path = `${dir}/${name}.md`;
    const type = name.includes("/") ? undefined : yield* kind(path, false);
    if (type === "SymbolicLink" && mode === "remove") {
      yield* outsideShare(path);
    }
    if (type === "File") {
      const { exitCode } = yield* proc.run("grep", ["-qF", "managed by bercail (bstack)", path]);
      if (exitCode === 0) {
        files.push(path);
      } else if (exitCode !== 1 && mode === "remove") {
        return yield* new FileError({ message: `cannot check bstack marker in ${path}` });
      }
    }
  }
  return files;
});

const Resolved = Schema.Struct({
  gptOnly: Schema.Boolean,
  models: Schema.String,
  lead: Schema.String,
  build: Schema.String,
  judge: Schema.String,
  fable: Schema.String,
  gpt: Schema.String,
  deepseek: Schema.optional(Schema.String),
  sol: Schema.optional(Schema.String),
  claude: Schema.optional(Schema.String),
});

// Shell command substitution used to read each model from resolved.json.
const pin = (model: string) => model.replaceAll("\0", "").replace(/\n+$/, "");
const decode = Schema.decodeEffect(Schema.fromJsonString(Resolved));
const shown = (model: string) => model.replace("#", ":");
const prompts = (...files: Array<string>) => files.flatMap((file) => ["--append-system-prompt", file]);
const launchers = Effect.fn(function* (dir: string, resolved: typeof Resolved.Type) {
  const { home, data, agentSkills: skills } = yield* Paths;
  const local = `${home}/.local/bin/bercail`;
  const packaged = (yield* (yield* Env).vars).BERCAIL_PACKAGED === "1";
  const cli = !packaged && Option.isSome(yield* (yield* Which).find(local)) ? local : "bercail";
  const records = Option.getOrElse((yield* UserConfig).records, () => []);
  const ids = skillIds(configValue(records, ["bstack"], "statechart") === "true");
  const { gptOnly, models } = resolved;
  const lead = pin(resolved.lead);
  const judge = pin(resolved.judge);
  const gpt = pin(resolved.gpt);
  const fable = pin(resolved.fable);
  const load = (...files: Array<string>) => files.flatMap((file) => ["-e", `${dir}/extensions/${file}`]);
  const pi = (model: string) => [
    "pi",
    ...(model ? ["--model", shown(model)] : []),
    ...(gptOnly ? [] : ["-e", BRIDGE]),
    "--no-extensions",
    ...load("fallback.ts"),
  ];
  // Register web_search before the guard checks the active tools for the Exa key.
  const agent = (model: string, role?: string) => [
    ...pi(model),
    ...load("web-search.ts", "guard.ts", "siblings.ts"),
    "-e",
    `${dir}/${EMPHASIS}`,
    ...load("actor.ts", "web-fetch.ts"),
    "--prompt-template",
    `${dir}/prompts`,
    ...prompts(`${dir}/instructions.md`, ...(role ? [`${dir}/agents/bstack-${role}.md`] : [])),
    ...ids.flatMap((id) => ["--skill", `${skills}/${id}`]),
  ];
  const roles: Record<string, Array<string>> = {};
  const add = (role: string, model: string, suffix = "") => {
    roles[`bstack-${role}${suffix}`] = [
      "env",
      ...["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"].flatMap((key) => ["-u", key]),
      "GIT_EDITOR=true",
      "GIT_SEQUENCE_EDITOR=true",
      "GIT_MERGE_AUTOEDIT=no",
      `BERCAIL_ROLE=${role}`,
      "BERCAIL_SIBLING=1",
      cli,
      "scratch",
      "run",
      "--",
      ...agent(model, role),
      ...(role === "autopilot" ? [] : ["-e", `${data}/pi-extensions/bercail-desk.ts`]),
    ];
  };
  add("builder", pin(resolved.build));
  add("judge", judge);
  add("autopilot", lead);
  if (fable) {
    add("builder", fable, "-fable");
  }
  if (resolved.deepseek) {
    add("builder", pin(resolved.deepseek), "-deepseek");
  }
  if (gpt.split(/[#:]/, 1)[0].endsWith("/gpt-6.3-astra") && fable.split(/[#:]/, 1)[0].includes("/claude-fable-")) {
    add("judge", fable, "-fable");
  }
  for (const family of ["sol", "claude"] as const) {
    const model = resolved[family];
    if (!gptOnly && model) {
      add("judge", pin(model), `-${family}`);
    }
  }

  // No project .pi/ or personal context, whatever Pi's trust settings say.
  const isolated = ["--no-skills", "--no-prompt-templates", "--no-context-files", "--no-approve"];
  const review = [
    ...pi(judge),
    ...load("review.ts"),
    "--tools",
    "read,grep,find,ls",
    ...isolated,
    ...prompts(`${dir}/agents/bstack-pr-review.md`, `${skills}/describe/standard.md`),
  ];
  const first = /(?:^|\n)(?:gpt|opencode)=([^\n]+)/.exec(models)?.[1] ?? "";
  const readerModel = shown(pin(first)).replace(/:(off|minimal|low|medium|high|xhigh|max)$/, "");
  const reader = [
    ...pi(`${readerModel}:low`),
    ...load("guard.ts", "web-fetch.ts", "web-reader.ts"),
    "--tools",
    "web_search,web_fetch,answer",
    "--no-mcp",
    ...isolated,
    "--no-session",
    "-p",
    "--system-prompt",
    `${dir}/agents/bstack-web-reader.md`,
    ...prompts(""),
  ];
  return { "lead.json": agent(lead), "review.json": review, "web-reader.json": reader, "roles.json": roles };
});

export const profile = Effect.fn(function* (work: string, dry: boolean) {
  const { data, herdrTemplates } = yield* Paths;
  const dir = `${data}/pi`;
  if (!herdrTemplates || [dir, work, herdrTemplates].some((path) => path.includes("\uFFFD"))) {
    return yield* new FileError({ message: "check HOME, XDG_CONFIG_HOME and TMPDIR before deploying bstack" });
  }
  const { copy, run, paths } = yield* copier(dry);
  const change = (cmd: string, ...args: Array<string>) =>
    dry ? Console.log(`→ [dry-run] ${cmd} ${args.join(" ")}`) : run(cmd, ...args).pipe(Effect.asVoid);
  const install = (name: string, rel = name) => copy(`${work}/${name}`, `${dir}/${rel}`);
  const fs = yield* FileSystem.FileSystem;
  const unlink = Effect.fn(function* (path: string) {
    if ((yield* kind(path, false)) === "SymbolicLink") {
      yield* change("rm", "-f", path);
    }
  });
  const disable = Effect.gen(function* () {
    yield* writeText(`${work}/disabled`, "gpt_only=true\n");
    yield* writeText(`${work}/empty-roles`, "{}\n");
    yield* writeText(`${work}/empty-command`, "[]\n");
    yield* unlink(dir);
    // Block dispatch before touching even the first launcher.
    yield* unlink(`${dir}/models`);
    yield* install("disabled", "models");
    for (const file of ["roles.json", ...commands]) {
      yield* unlink(`${dir}/${file}`);
      yield* install(file === "roles.json" ? "empty-roles" : "empty-command", file);
    }
  });

  const publish = Effect.fn(function* (source: string, retired: ReadonlyArray<string>) {
    if (source.includes("\uFFFD")) {
      return yield* new FileError({ message: "ambiguous bstack source path" });
    }
    const resolved = yield* decode(yield* readText(`${work}/resolved.json`));
    const { models, gptOnly, lead, build, judge } = resolved;
    yield* unlink(dir);
    const entries = [...commands, inventory.roles];
    // Mixed mode has no readiness marker. Take all dispatchers offline before
    // pruning even one dependency. A refusal restores the complete old set.
    const stageName = `.bc-${randomBytes(6).toString("hex")}`;
    const stage = !gptOnly && !dry ? `${dir}/${stageName}` : undefined;
    // Reserve the receipt before withdrawing a working mixed profile.
    const tmp = `${data}/${stageName}`;
    if (!dry) {
      yield* fs.makeDirectory(data, { recursive: true });
      const receipt = yield* kind(`${dir}.sha256`, false);
      if (receipt !== undefined && receipt !== "File") {
        return yield* new FileError({ message: `move ${dir}.sha256 aside before deploying` });
      }
      yield* Effect.acquireRelease(writeText(tmp, "", { flag: "wx" }), () =>
        fs.remove(tmp, { force: true }).pipe(Effect.orDie),
      );
    }
    if (stage) {
      yield* fs.makeDirectory(dir, { recursive: true });
      yield* Effect.acquireRelease(fs.makeDirectory(stage, { mode: 0o700 }), () =>
        fs.remove(stage, { recursive: true, force: true }).pipe(Effect.orDie),
      );
      const moved = new Map<string, string>();
      const withdraw = Effect.fn(function* (file: string) {
        const path = `${dir}/${file}`;
        const type = yield* kind(path, false);
        if (type === "File" || type === "SymbolicLink") {
          // Never let the copier follow a link. Regular files keep modes and mtimes.
          const saved = `${stage}/${file}${type === "SymbolicLink" ? ".link" : ""}`;
          yield* run("mv", "-f", path, saved);
          moved.set(path, saved);
        }
      });
      yield* Effect.forEach(entries, withdraw).pipe(
        Effect.tapError(() => Effect.forEach(moved, ([path, saved]) => fs.rename(saved, path))),
      );
    }
    const deploy = Effect.gen(function* () {
      // Prune dropped files and all links, but keep unchanged files' mtimes.
      if ((yield* kind(dir)) === "Directory") {
        const keep = new Set([...profileInventory].map((rel) => `${dir}/${rel}`));
        for (const file of yield* paths("find", dir, "!", "-type", "d", "-print0")) {
          if (stage && file.startsWith(`${stage}/`)) {
            continue;
          }
          if (!keep.has(file) || (yield* kind(file, false)) !== "File") {
            yield* change("rm", "-f", file);
          }
        }
        const exclude = stage ? ["!", "-name", stageName] : [];
        yield* change("find", dir, "-mindepth", "1", "-depth", "-type", "d", ...exclude, "-empty", "-delete");
      }
      const render = `
        /^@gpt_only@$/ { skip = !only; next }
        /^@mixed@$/ { skip = only; next }
        /^@end@$/ { skip = 0; next }
        !skip { gsub("@pi_dir@", pi_dir); print }`;
      const args = ["-v", `pi_dir=${dir}`, "-v", `only=${Number(gptOnly)}`, render];
      // Hash our inputs, never an edit made to a file after it was installed.
      const hashes: Array<string> = [];
      const record = Effect.fn(function* (rel: string, src: string) {
        if (!dry) {
          hashes.push(`${yield* sha256(`${work}/${src}`)}  ${rel}\n`);
        }
      });
      for (const rel of rendered) {
        const { stdout } = yield* run("awk", ...args, `${work}/src/pi/${rel}`);
        yield* fs.writeFile(`${work}/pi-rendered`, Buffer.from(stdout, "latin1"));
        yield* record(rel, "pi-rendered");
        yield* install("pi-rendered", rel);
      }
      // Even a stopped mixed deploy must leave fallback.ts its judge steps.
      yield* writeText(`${work}/models`, `${models}\n`);
      yield* record("models", "models");
      if (!gptOnly) {
        yield* install("models");
      }
      for (const rel of copied) {
        yield* record(rel, `src/pi/${rel}`);
        yield* install(`src/pi/${rel}`, rel);
      }
      yield* change("chmod", "755", `${dir}/op-shim/op`);
      const files = Object.entries(yield* launchers(dir, resolved));
      for (const [file, argv] of files) {
        yield* writeText(`${work}/${file}`, `${JSON.stringify(argv, null, 2)}\n`);
        yield* record(file, file);
      }
      if (!dry) {
        yield* writeText(tmp, hashes.join(""));
        yield* fs.rename(tmp, `${dir}.sha256`);
      }
      yield* copy(`${source}/config/pi/extensions/bercail-desk.ts`, `${data}/pi-extensions/bercail-desk.ts`);
      for (const path of yield* retiredTemplates(herdrTemplates, retired, "publish")) {
        yield* Console.log(`→ remove: ${path}`);
        yield* change("rm", "-f", path);
      }
      for (const file of entries) {
        yield* copy(`${work}/${file}`, `${stage ?? dir}/${file}`, `${dir}/${file}`);
      }
      if (stage) {
        // Expose the lead only once its roles and the other commands are in place.
        for (const file of entries.toReversed()) {
          yield* fs.rename(`${stage}/${file}`, `${dir}/${file}`);
        }
      }
      // GPT-only launchers cannot run until this marker contains both pins.
      if (gptOnly) {
        yield* install("models");
      }
    });
    const blocked = "warning: could not clear all launch commands; GPT-only remains blocked until reconfigure succeeds";
    const rollback = gptOnly
      ? Effect.catch(disable.pipe(failAs("error")), () => Console.error(blocked))
      : change("rm", "-f", ...entries.map((file) => `${dir}/${file}`));
    yield* Effect.tapError(deploy.pipe(failAs("error")), () => rollback);
    yield* Console.log(
      `→ bstack (pi): lead=${pin(lead)} build=${pin(build)} judge=${pin(judge)} (empty: Pi's default model)`,
    );
  }, Effect.scoped);
  return { disable, publish };
});
