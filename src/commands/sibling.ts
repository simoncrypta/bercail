// bercail sibling ROLE --name NAME [--cwd DIR] BRIEF: a bstack lead's builder,
// judge or autopilot, started as an hc sibling with the lead's space and issue
// labels. hc runs the role's argv from roles.json, which bercail update writes,
// with no shell, and the brief goes to Pi as its first message. In a repo with
// Entire on, the argv also loads Entire's extension.
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Clock, Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { stagedTree } from "../describe.ts";
import { bin, git, run } from "../dispatch/host.ts";
import { entireExtension } from "../entireExtension.ts";
import { entryAt, makeDirectory, readJson, readText, writeText } from "../files.ts";
import { at, isJsonObject, parseJson } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { configValue, UserConfig } from "../platform/config.ts";
import { variable } from "../platform/env.ts";
import { failAs } from "./failed.ts";

class SiblingError extends Schema.TaggedError<SiblingError>()("SiblingError", { message: Schema.String }) {}

// The caller's labels the sibling carries too.
const COPIED = ["bercail.space", "bercail.issue", "bercail.issue_title"];

// A role's argv in roles.json: its program, then its words.
const Argv = Schema.NonEmptyArray(Schema.String);

// The judges bercail update writes for a judge on a model that did the work, in
// the order one is taken: Sol, then Claude where Claude is allowed.
const STAND_INS = ["bstack-judge-sol", "bstack-judge-claude"];

const pinOf = (argv: ReadonlyArray<string>) => {
  const index = argv.indexOf("--model");
  return index < 0 ? "" : (argv[index + 1]?.split(":", 1)[0] ?? "");
};

// Astra on openai and on openai-codex, at any effort, is one model.
const modelOf = (pin: string) => pin.slice(pin.lastIndexOf("/") + 1).split(":", 1)[0] ?? "";

// A model without its version: a judge on a newer Sonnet is no second opinion on
// an older one's work (line in bstack's fallback.ts).
const lineOf = (model: string) => model.replaceAll(/-?\d+(?:\.\d+)*/g, "");

// The label a lead, builder or autopilot sets on the lead's terminal, its own
// address after it: the models it ran on (record in bstack's fallback.ts).
const WORKED = "bercail.worked.";

// hc's own words when it said any, on one line.
const hcError = (error: { readonly message: string; readonly stderr?: string | undefined }) =>
  new SiblingError({ message: (error.stderr?.trim() || error.message).split("\n").join(" ") });

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const spent = "The one GLM try for this change was spent. Simon decides what happens next.";

export const siblingCommand = Command.make(
  "sibling",
  {
    role: Argument.String("role").pipe(
      Argument.withDescription("the bstack role: bstack-builder, bstack-judge, bstack-autopilot, …"),
    ),
    name: Flag.String("name").pipe(Flag.withDescription("the sibling's terminal name")),
    cwd: Flag.String("cwd").pipe(Flag.optional, Flag.withDescription("its folder (default: here)")),
    candidate: Flag.String("candidate").pipe(Flag.optional, Flag.withDescription("the staged tree to review")),
    afterBlock: Flag.Boolean("after-block").pipe(Flag.withDefault(false), Flag.withDescription("review after a block")),
    brief: Argument.String("brief").pipe(Argument.withDescription("its task")),
  },
  ({ role: requested, name, cwd, brief, candidate, afterBlock }) =>
    Effect.gen(function* () {
      const caller = yield* variable("HC_TERMINAL_ID");
      if (!caller) {
        return yield* new SiblingError({
          message: "not in an hc terminal (HC_TERMINAL_ID is empty); ask the person to open a desk",
        });
      }
      const { data, state } = yield* Paths;
      const profile = `${data}/pi`;
      const file = `${profile}/roles.json`;
      const roles = yield* readJson(file).pipe(
        Effect.mapError(() => new SiblingError({ message: `cannot read ${file}; run bercail update` })),
      );
      const known = isJsonObject(roles) ? Object.keys(roles).join(", ") : "";
      // Older leads still ask for the trial's Fable judge. GPT-only publishes Sol as bstack-judge.
      const lead = modelOf((yield* variable("PI_MODEL")) ?? "");
      const author = (yield* variable("BERCAIL_GPT_AUTHOR")) ?? "";
      const solOnly =
        (lead.startsWith("gpt-") || author.startsWith("gpt-")) &&
        /^bstack-judge(?:-(sol|fable|claude))?$/.test(requested);
      const solRole = at(roles, "bstack-judge-sol") ? "bstack-judge-sol" : "bstack-judge";
      const role = solOnly ? solRole : requested;
      let argv: ReadonlyArray<string> = yield* Schema.decodeUnknownEffect(Argv)(at(roles, role)).pipe(
        Effect.mapError(() => new SiblingError({ message: `no bstack role ${role} in ${file} (it has: ${known})` })),
      );
      // As in pi_profile_ready, the old argv can outlive a failed deploy.
      const { records } = yield* UserConfig;
      if (Option.isSome(records) && configValue(records.value, ["bstack"], "gpt_only") === "true") {
        const models = yield* readText(`${profile}/models`).pipe(Effect.orElseSucceed(() => ""));
        const pins = models.replaceAll(/#\w+$/gm, "").trimEnd();
        const [, astra, , sol] =
          /^gpt_only=true\ngpt=((openai|openai-codex)\/gpt-[\d.]+-astra)\njudge=(\2\/gpt-[\d.]+-sol)$/.exec(pins) ?? [];
        if (!astra || pinOf(argv) !== (role === "bstack-judge" ? sol : astra)) {
          return yield* new SiblingError({ message: "GPT-only profile is not ready; run bercail reconfigure" });
        }
      }
      const hc = yield* bin("hc");
      const self = yield* parseJson(yield* run(hc, ["get", caller, "--json"], undefined, 30_000));
      const labels = at(self, "labels");
      // No model judges its own work. The models that did it are not always the
      // profile's: a lead can switch, and a limit moves a builder down its chain.
      const isJudge = argv.includes("BERCAIL_ROLE=judge");
      if (isJudge && !lead && !at(labels, `${WORKED}${caller}`)) {
        return yield* new SiblingError({
          message: `PI_MODEL is empty and ${caller} has no ${WORKED}${caller} label, so your own model is unknown; report review blocked`,
        });
      }
      const worked = Object.entries(isJsonObject(labels) ? labels : {}).flatMap(([key, value]) =>
        key.startsWith(WORKED) && typeof value === "string" ? value.split(",") : [],
      );
      const authors = new Set([lead, author, ...worked].flatMap((model) => modelOf(model) || []));
      const lines = new Set([...authors].map(lineOf));
      const pin = pinOf(argv);
      const own = modelOf(pin);
      if (solOnly) {
        if (!isJudge || !/^openai(?:-codex)?\/gpt-\d+(?:\.\d+)*-sol$/.test(pin)) {
          return yield* new SiblingError({
            message: "GPT leads require an OpenAI Sol judge; check /login and run bercail reconfigure; review blocked",
          });
        }
        if (lines.has(lineOf(own))) {
          return yield* new SiblingError({
            message: `${role} runs on ${own}, which worked on this change in this or another version; review blocked`,
          });
        }
      } else if (isJudge && lines.has(lineOf(own))) {
        const standIn = STAND_INS.flatMap((name) => {
          const other = Schema.decodeUnknownOption(Argv)(at(roles, name));
          if (Option.isNone(other)) {
            return [];
          }
          // One with no --model would run Pi's default model, which can be one of them.
          const model = modelOf(pinOf(other.value));
          return model && !lines.has(lineOf(model)) ? [other.value] : [];
        })[0];
        if (standIn === undefined) {
          return yield* new SiblingError({
            message: `${role} runs on ${own}, which worked on this change in this or another version, and no judge on another model is set up; report review blocked`,
          });
        }
        argv = standIn;
        yield* Console.error(
          `bercail sibling: ${role} runs on ${own}, which worked on this change in this or another version; starting it on ${standIn[standIn.indexOf("--model") + 1]}`,
        );
      }
      const copied = COPIED.flatMap((key) => {
        const value = at(labels, key);
        return typeof value === "string" && value ? ["--label", `${key}=${value}`] : [];
      });
      const dir = resolve(Option.getOrElse(cwd, () => process.cwd()));
      const entire = yield* entireExtension(dir);
      // Last, as Pi loaded it: the guard reads a command before Entire adds to it.
      argv = entire ? [...argv, "-e", entire] : argv;
      const tree = Option.getOrUndefined(candidate);
      if (
        (afterBlock || tree !== undefined) &&
        (!isJudge || !tree || ((yield* variable("BERCAIL_ROLE")) || "lead") !== "lead")
      ) {
        return yield* new SiblingError({ message: "only a lead can start a judge with --candidate TREE" });
      }
      const task = [
        `You are ${role}. Your rules are in your system prompt. Work only the task below.`,
        ...(tree ? [`Review tree ${tree} only. Read files from that tree and check the index before reporting.`] : []),
        brief,
        `Report with hc send ${caller} when done or stuck.`,
      ].join("\n\n");
      // The judge must exclude the authors' models even on a later quota switch.
      const after = argv.indexOf("BERCAIL_ROLE=judge") + 1;
      if (after > 0) {
        const pins = [`BERCAIL_AUTHOR_MODELS=${[...authors].join(",")}`];
        if (tree) {
          const current = yield* stagedTree(dir);
          if ("error" in current || current.tree !== tree) {
            return yield* new SiblingError({ message: "the staged tree changed; start a fresh review" });
          }
          pins.push(`BERCAIL_CANDIDATE=${tree}`, `BERCAIL_REVIEW_TASK=${hash(task)}`);
          const folder = resolve(state, "blocked-reviews");
          const key = hash(`${yield* git(dir, "rev-parse", "--absolute-git-dir")}\0${tree}`);
          const record = resolve(folder, key);
          const binding = hash(JSON.stringify([task, [...authors].sort()]));
          if (yield* entryAt(`${record}.spent`)) {
            return yield* new SiblingError({ message: spent });
          }
          if (afterBlock) {
            const stop = yield* readText(record).pipe(Effect.orElseSucceed(() => ""));
            if (stop !== binding) {
              return yield* new SiblingError({ message: "no matching OpenAI judge block; review blocked" });
            }
            const models = yield* readText(`${profile}/models`);
            const replacement = /^blocked_review=(opencode-go\/glm-\d+(?:\.\d+)*)$/m.exec(models)?.[1];
            const workedOnChange = [...authors].some((model) => /^glm(?:-|\d|$)/i.test(model));
            if (!replacement || !pinOf(argv) || workedOnChange || /^gpt_only=true$/m.test(models)) {
              return yield* new SiblingError({ message: "no independent paid reviewer on GLM; review blocked" });
            }
            // Claim before hc run. A crash or an ambiguous start must not buy a second review.
            yield* writeText(`${record}.spent`, replacement, { flag: "wx", mode: 0o600 }).pipe(
              Effect.mapError(() => new SiblingError({ message: spent })),
            );
            argv = argv.with(argv.indexOf("--model") + 1, `${replacement}:high`);
            pins.push(`BERCAIL_BLOCK_REVIEW_JUDGE=${replacement}`, `BERCAIL_REVIEW_INPUT=${record}.input`);
            yield* Console.error(`Starting ${replacement} for ${tree}. If startup fails: ${spent}`);
          } else {
            yield* makeDirectory(folder, { recursive: true, mode: 0o700 });
            pins.push(`BERCAIL_REVIEW_RECORD=${record}`, `BERCAIL_REVIEW_BINDING=${binding}`);
          }
        }
        if (solOnly && !afterBlock) {
          pins.push(`BERCAIL_SOL_JUDGE=${pin}`);
        }
        argv = [...argv.slice(0, after), ...pins, ...argv.slice(after)];
      }
      const args = ["run", "--bg", "--json", "--name", name, "--cwd", dir];
      args.push("--label", `bercail.role=${role}`, ...copied, "--", ...argv, task);
      const started = yield* run(hc, args, undefined, 30_000);
      const address = at(yield* parseJson(started), "address");
      if (typeof address !== "string") {
        return yield* new SiblingError({ message: `hc started no terminal: ${started}` });
      }
      // hc gives an argv run no launch task, so it would count the sibling, idle
      // as Pi starts, as stopped: return once Pi is at work on the brief.
      const unknown = new SiblingError({
        message: `${name} started, but hc cannot say whether it took the brief: hc read ${name}`,
      });
      const deadline = (yield* Clock.currentTimeMillis) + 60_000;
      while ((yield* Clock.currentTimeMillis) < deadline) {
        const now = yield* run(hc, ["get", address, "--json"], undefined, 30_000).pipe(
          Effect.flatMap(parseJson),
          Effect.mapError(() => unknown),
        );
        const turn = at(now, "turn");
        const status = at(at(now, "status"), "state");
        if (at(now, "state") !== "live") {
          return yield* new SiblingError({ message: `${name} exited before it took the brief: hc read ${name}` });
        }
        if ((typeof turn === "number" && turn > 0) || status === "working" || status === "done") {
          return yield* Console.log(started);
        }
        if (status === "blocked" || status === "error") {
          return yield* new SiblingError({ message: `${name} is ${status} before it took the brief: hc read ${name}` });
        }
        yield* Effect.sleep("500 millis");
      }
      return yield* new SiblingError({
        message: `${name} has not started on the brief after a minute: hc read ${name}`,
      });
    }).pipe(Effect.catchTags({ RunError: (error) => Effect.fail(hcError(error)) }), failAs("bercail sibling")),
).pipe(
  Command.withDescription("Start a bstack role (builder, judge, autopilot) with this desk's space and issue labels"),
);
