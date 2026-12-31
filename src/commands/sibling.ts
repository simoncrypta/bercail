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
import { Argv, eligible, GPT_ONLY_STALE, gptOnlyReady, isGpt, modelOf, pinOf, solRole } from "../judges.ts";
import { at, isJsonObject, parseJson } from "../json.ts";
import { Paths } from "../platform/capabilities.ts";
import { configValue, UserConfig } from "../platform/config.ts";
import { variable } from "../platform/env.ts";
import { failAs } from "./failed.ts";

class SiblingError extends Schema.TaggedError<SiblingError>()("SiblingError", { message: Schema.String }) {}

// The caller's labels the sibling carries too.
const COPIED = ["bercail.space", "bercail.issue", "bercail.issue_title"];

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
    afterBlock: Flag.Boolean("after-block").pipe(
      Flag.withDefault(false),
      Flag.withDescription("bercail's own: one paid GLM review if OpenAI blocks the staged judge"),
    ),
    brief: Argument.String("brief").pipe(Argument.withDescription("its task")),
  },
  ({ role: requested, name, cwd, brief, candidate, afterBlock }) =>
    Effect.gen(function* () {
      const terminal = yield* variable("HC_TERMINAL_ID");
      if (!terminal) {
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
      // Older leads still ask for the trial's Fable judge.
      const lead = afterBlock ? "" : modelOf((yield* variable("PI_MODEL")) ?? "");
      const author = afterBlock ? "" : ((yield* variable("BERCAIL_GPT_AUTHOR")) ?? "");
      const solOnly = (isGpt(lead) || isGpt(author)) && /^bstack-judge(?:-(sol|fable|claude))?$/.test(requested);
      const role = solOnly ? solRole(roles) : requested;
      let argv: ReadonlyArray<string> = yield* Schema.decodeUnknownEffect(Argv)(at(roles, role)).pipe(
        Effect.mapError(() => new SiblingError({ message: `no bstack role ${role} in ${file} (it has: ${known})` })),
      );
      const { records } = yield* UserConfig;
      if (Option.isSome(records) && configValue(records.value, ["bstack"], "gpt_only") === "true") {
        const models = yield* readText(`${profile}/models`).pipe(Effect.orElseSucceed(() => ""));
        if (!gptOnlyReady(role, argv, models)) {
          return yield* new SiblingError({ message: GPT_ONLY_STALE });
        }
      }
      const hc = yield* bin("hc");
      const get = (address: string) =>
        run(hc, ["get", address, "--json"], undefined, 30_000).pipe(Effect.flatMap(parseJson));
      // A blocked judge's extension runs this for its lead, whose child the review must be: the judge's
      // own would end with it.
      const caller = afterBlock ? at(yield* get(terminal), "parent") : terminal;
      if (typeof caller !== "string" || !caller) {
        return yield* new SiblingError({ message: `${terminal} has no lead to review for; review blocked` });
      }
      const labels = at(yield* get(caller), "labels");
      // No model judges its own work. The models that did it are not always the
      // profile's: a lead can switch, and a limit moves a builder down its chain.
      const isJudge = argv.includes("BERCAIL_ROLE=judge");
      if (isJudge && !afterBlock && !lead && !at(labels, `${WORKED}${caller}`)) {
        return yield* new SiblingError({
          message: `PI_MODEL is empty and ${caller} has no ${WORKED}${caller} label, so your own model is unknown; report review blocked`,
        });
      }
      const worked = Object.entries(isJsonObject(labels) ? labels : {}).flatMap(([key, value]) =>
        key.startsWith(WORKED) && typeof value === "string" ? value.split(",") : [],
      );
      const told = afterBlock ? ((yield* variable("BERCAIL_AUTHOR_MODELS")) ?? "").split(",") : [];
      const authors = new Set([lead, author, ...told, ...worked].flatMap((model) => modelOf(model) || []));
      // GLM's own check is below.
      const judge = afterBlock ? { argv } : eligible(roles, role, argv, authors, solOnly);
      if ("refused" in judge) {
        return yield* new SiblingError({ message: judge.refused });
      }
      if (judge.argv !== argv) {
        yield* Console.error(
          `bercail sibling: ${role} runs on ${modelOf(pinOf(argv))}, which worked on this change in this or another version; starting it on ${judge.argv[judge.argv.indexOf("--model") + 1]}`,
        );
        argv = judge.argv;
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
        (!isJudge || !tree || ((yield* variable("BERCAIL_ROLE")) || "lead") !== (afterBlock ? "judge" : "lead"))
      ) {
        return yield* new SiblingError({
          message: "only a lead can start a judge with --candidate TREE, and only a blocked judge its --after-block",
        });
      }
      // A blocked judge hands on its own first message, word for word.
      const task = afterBlock
        ? brief
        : [
            `You are ${isJudge ? "bstack-judge" : role}. Your rules are in your system prompt. Work only the task below.`,
            ...(tree
              ? [`Review tree ${tree} only. Read files from that tree and check the index before reporting.`]
              : []),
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
        if (solOnly) {
          pins.push(`BERCAIL_SOL_JUDGE=${pinOf(argv)}`);
        }
        // The role and brief survive a substitution. Give Pi the final launch model outside the shared task.
        argv = [
          ...argv.slice(0, after),
          ...pins,
          ...argv.slice(after),
          "--append-system-prompt",
          `You started on ${pinOf(argv) || "Pi's default model"}. Before signing the report and the hc send reply, run ` +
            '`printf "%s/%s\\n" "$PI_PROVIDER" "$PI_MODEL"` in bash. Use its output, not the role or the brief.',
        ];
      }
      const args = ["run", "--bg", "--json", "--name", name, "--cwd", dir];
      if (afterBlock) {
        args.push("--parent", caller);
      }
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
        const now = yield* get(address).pipe(Effect.mapError(() => unknown));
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
