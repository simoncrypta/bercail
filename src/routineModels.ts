// The models routine's query, run = "models" (docs/routines.md#the-models-routine):
// each role's model against the others Pi can run here, by Artificial
// Analysis's scores. It only reads, and changes no role.
//
// Only the primary sources are required. Context never triggers a finding.
import { Effect, Option, Schema } from "effect";
import { freeModel } from "../bstack/pi/extensions/model-pin.ts";
import { modelId, modelList, shepModel } from "./bstack.ts";
import { claudeLogin, listModels } from "./bstackLogins.ts";
import { searchAccount } from "./deskSecret.ts";
import { readJson, readText } from "./files.ts";
import { Argv, eligible, isGpt, modelOf, solRole } from "./judges.ts";
import { at, compact, jsonOf } from "./json.ts";
import type { Role } from "./modelCompare.ts";
import { modelContext } from "./modelContext.ts";
import { compareModels, SKIP_RULE, SOURCE } from "./modelCompare.ts";
import { Env, Paths, Proc, Which } from "./platform/capabilities.ts";
import { configValue, text, UserConfig } from "./platform/config.ts";
import { get } from "./platform/toml.ts";
import { failed, out } from "./routineList.ts";

const LIST = `${SOURCE}api/v2/language/models/free`;
// It has 5 pages today, of the 100 requests a day a free key gets.
const MOST_PAGES = 20;

const Page = Schema.Struct({
  intelligence_index_version: Schema.Finite,
  pagination: Schema.Struct({ total_pages: Schema.Int.check(Schema.isGreaterThan(0)) }),
  data: Schema.NonEmptyArray(
    Schema.Struct({
      name: Schema.String,
      evaluations: Schema.Struct({ artificial_analysis_intelligence_index: Schema.NullOr(Schema.Finite) }),
      artificial_analysis_intelligence_index_cost: Schema.NullOr(
        Schema.Struct({
          cost_per_task: Schema.NullOr(Schema.Struct({ total_cost: Schema.NullOr(Schema.Finite) })),
        }),
      ),
    }),
  ),
});

// The key, read with the agents' service account only: 1Password's app would
// ask the person, and a scheduled run may come while they sleep.
const apiKey = Effect.gen(function* () {
  const paths = yield* Paths;
  const user = yield* UserConfig;
  const rows = Option.getOrElse(user.records, () => []);
  const ref = text(rows, ["bstack"], "aa_key_ref")?.trim() ?? "";
  if (ref === "") {
    return yield* failed("no Artificial Analysis key: set [bstack] aa_key_ref to its op:// reference");
  }
  // Not shown: it may be the key itself.
  if (!ref.startsWith("op://")) {
    return yield* failed("[bstack] aa_key_ref is not an op:// reference; never put the key itself there");
  }
  const account = yield* searchAccount(paths.home, text(rows, ["bstack"], "op_service_account"));
  if (account?.file === undefined || account.problem !== undefined) {
    return yield* failed(
      `[bstack] op_service_account: ${account?.problem ?? "not set, and a routine never asks 1Password's app"}`,
    );
  }
  const env = { ...(yield* (yield* Env).vars), BERCAIL_OP_SERVICE_ACCOUNT: account.file };
  const read = yield* (yield* Proc)
    .run(`${paths.data}/pi/op-shim/op`, ["read", ref], { env, timeout: 30_000, killGroup: true })
    .pipe(Effect.option);
  const key = Option.isSome(read) && read.value.exitCode === 0 ? read.value.stdout.trim() : "";
  return /^[!-~]+$/.test(key)
    ? key
    : yield* failed("1Password gave no Artificial Analysis key (check [bstack] op_service_account and aa_key_ref)");
});

// Every page, all of one index version. The key goes to curl on stdin.
const scoreList = Effect.gen(function* () {
  const key = yield* apiKey;
  const stdin = Buffer.from(`x-api-key: ${key}\n`);
  const proc = yield* Proc;
  const scores = [];
  let first: typeof Page.Type | undefined;
  for (let page = 1; page <= MOST_PAGES; page++) {
    const args = ["-q", "-fsS", "--proto", "=https", "--max-time", "60", "-H", "@-", `${LIST}?page=${page}`];
    const got = yield* proc
      .run("curl", args, { stdin, maxBuffer: 8 * 1024 * 1024 })
      .pipe(Effect.mapError((error) => failed(`could not read ${LIST}: ${error.message}`)));
    if (got.exitCode !== 0) {
      return yield* failed(
        `could not read page ${page} of ${LIST}: ${got.stderr.trim().replaceAll(key, "(the key)") || `curl ${got.exitCode}`}`,
      );
    }
    const read = yield* jsonOf(got.stdout).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Page)),
      Effect.mapError(() => failed(`page ${page} of ${LIST} is not the list bercail knows`)),
    );
    first ??= read;
    const { intelligence_index_version: version, pagination } = first;
    if (read.intelligence_index_version !== version || read.pagination.total_pages !== pagination.total_pages) {
      return yield* failed(`${LIST} changed between two pages; run it again`);
    }
    for (const row of read.data) {
      scores.push({
        name: row.name,
        index: row.evaluations.artificial_analysis_intelligence_index,
        cost: row.artificial_analysis_intelligence_index_cost?.cost_per_task?.total_cost ?? null,
      });
    }
    if (page >= pagination.total_pages) {
      return { version, scores };
    }
  }
  return yield* failed(`${LIST} has over ${MOST_PAGES} pages`);
});

// What Pi lists has a login or a key, but the bridge's Claude models are there without one.
const runnable = Effect.gen(function* () {
  const pi = yield* (yield* Which).find("pi");
  const { rows, complete } = Option.isSome(pi) ? yield* listModels(pi.value) : { rows: [], complete: false };
  if (!complete || rows.length === 0) {
    return yield* failed("Pi did not list its models (pi --offline --list-models)");
  }
  const claude = yield* claudeLogin;
  if (claude === undefined) {
    return yield* failed("Claude Code did not say whether it is logged in (claude auth status --json)");
  }
  const ids = rows.map(({ id }) => id).filter((id) => (claude || !id.startsWith("claude-bridge/")) && !freeModel(id));
  return { rows, ids };
});

// Steps of the chains in bstack/pi/extensions/fallback.ts, as pi/models names them.
const WORK = ["gpt", "claude"];
const REVIEW = ["sonnet", "glm"];

const providerOf = (model: string) => model.split("/", 1)[0] ?? "";
const LIST_ARG = "BERCAIL_MODEL_LIST=";
const listOf = (argv: ReadonlyArray<string>) =>
  argv
    .find((arg) => arg.startsWith(LIST_ARG))
    ?.slice(LIST_ARG.length)
    .split(" ");

export const routineModels = Effect.fn(function* (routine: string) {
  const paths = yield* Paths;
  const user = yield* UserConfig;
  const records = Option.getOrElse(user.records, () => []);
  const { skip, go_plan } = user.config.routine?.[routine] ?? {};
  if (!go_plan && get(records, ["routine", routine], "go_plan")) {
    return yield* failed(`[routine.${routine}] go_plan must be go, go-plus or go-teams`);
  }
  if (skip ? skip.some((rule) => !SKIP_RULE.test(rule)) : get(records, ["routine", routine], "skip")) {
    return yield* failed(
      `[routine.${routine}] skip must list families or providers, like ["bolt:except=shep", "provider:acme"]`,
    );
  }
  const pi = `${paths.data}/pi`;
  const [lead, siblings, models] = yield* Effect.all([
    readJson(`${pi}/lead.json`),
    readJson(`${pi}/roles.json`),
    readText(`${pi}/models`),
  ]).pipe(Effect.mapError((error) => failed(`cannot read bstack's profile (${error.message}); run bercail update`)));
  const steps = new Map(
    models.split("\n").flatMap((line) => {
      const [, name, model] = /^(\w+)=(.+)$/.exec(line) ?? [];
      return name && model ? [[name, model] as const] : [];
    }),
  );
  const { rows, ids } = yield* runnable;

  // A model with no level of its own runs at Pi's default.
  const settings = paths.piAgent === undefined ? undefined : `${paths.piAgent}/settings.json`;
  const set =
    settings && at(yield* readJson(settings).pipe(Effect.orElseSucceed(() => undefined)), "defaultThinkingLevel");
  const usual = typeof set === "string" ? set : "medium";
  const roleOf = (role: string, spec: string): Role => {
    const pin = spec.replace("#", ":");
    const model = modelId(pin);
    return { role, model, effort: pin.slice(model.length + 1) || usual };
  };
  const pinned = (role: string, argv: unknown) => {
    const model: unknown = Array.isArray(argv) ? argv[argv.indexOf("--model") + 1] : undefined;
    return typeof model === "string" && model.includes("/")
      ? Effect.succeed(roleOf(role, model))
      : failed(`bstack's profile names no model for the ${role}; run bercail update`);
  };
  const leads = yield* pinned("lead", lead);
  // The judge bercail sibling starts for this lead: it can be a stand-in, with its own effort.
  const author = modelOf(leads.model);
  const name = isGpt(author) ? solRole(siblings) : "bstack-judge";
  const argvOf = (role: string) => Option.getOrElse(Schema.decodeUnknownOption(Argv)(at(siblings, role)), () => []);
  const started = eligible(siblings, name, argvOf(name), new Set([author]), isGpt(author));
  if ("refused" in started) {
    return yield* failed(`no judge may start for a lead on ${leads.model}: ${started.refused}`);
  }
  const judge = yield* pinned("judge", started.argv);
  const shepList = modelList(models, "shep");
  const shep = roleOf("shep", shepList?.[0] ?? shepModel(configValue(records, ["shep"], "model") ?? "", rows));
  const builderArgv = argvOf("bstack-builder");
  const builder = yield* pinned("builder", builderArgv);
  const roles = [shep, leads, builder, judge];

  // A role on a model that cannot run is a login that failed, not one model less
  // to compare: the findings on that login would drop, and be sent again as new.
  const stuck = roles.find(({ model }) => !ids.includes(model));
  if (stuck) {
    return yield* failed(
      `the ${stuck.role} runs ${stuck.model || "no model"}, which Pi cannot run here; check its login`,
    );
  }

  // A step stands in when a login before it hits its limit, so another model for
  // it comes from its own provider, or one that no other step of its chain is on.
  // It runs at the level of the session it takes over.
  for (const [first, pins, defaults] of [
    [shep, shepList, []],
    [leads, modelList(models, "lead"), WORK],
    [builder, listOf(builderArgv), []],
    [judge, listOf(started.argv), REVIEW],
  ] as const) {
    const chain = pins
      ? pins.slice(1).map((pin, i) => [`${first.role}-${i + 1}`, modelId(pin)] as const)
      : defaults.map((name) => [name, modelId(steps.get(name) ?? "")] as const);
    const taken = new Set([providerOf(first.model), ...chain.map(([, model]) => providerOf(model))]);
    for (const [name, model] of chain) {
      // A model a role runs is compared as that role's, and one with no login is no step.
      if (!ids.includes(model) || roles.some((role) => role.model === model)) {
        continue;
      }
      const own = providerOf(model);
      const providers = new Set(ids.map(providerOf).filter((p) => p === own || !taken.has(p)));
      roles.push({ role: `fallback-${name}`, model, effort: first.effort, providers });
    }
  }

  const { version, scores } = yield* scoreList;
  yield* out(
    compareModels(version, scores, roles, ids, skip, yield* modelContext(ids, go_plan))
      .map((finding) => `${compact(finding)}\n`)
      .join(""),
  );
});
