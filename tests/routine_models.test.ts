// The models routine's comparison (src/modelCompare.ts), on made-up models and
// scores: Artificial Analysis's own stay out of this public repo.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { expect, it, onTestFinished } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import type { Role, Score } from "../src/modelCompare.ts";
import { compareModels } from "../src/modelCompare.ts";
import { Env } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { routineFindings } from "../src/routineFindings.ts";
import { routineModels } from "../src/routineModels.ts";

const score = (name: string, index: number | null, cost: number | null = null): Score => ({ name, index, cost });
const lead: Role = { role: "lead", model: "acme/bolt-2.1", effort: "high" };
const now = score("Bolt 2.1 (High)", 50, 2);
// What the lead, on Bolt 2.1 at high, is told of OTHERS, which Pi runs as RUNNABLE.
const forLead = (others: ReadonlyArray<Score>, ...runnable: ReadonlyArray<string>) =>
  compareModels(9.1, [now, ...others], [lead], runnable);

it("finds a model that scores clearly higher, or about the same at half the cost, and no other", () => {
  const found = (index: number | null, cost: number | null) =>
    forLead([score("Comet 5 (High)", index, cost)], "zeta/comet-5").length;
  expect(found(53, 9), "3 points higher, at any cost").toBe(1);
  expect(found(53, null), "3 points higher, at no known cost").toBe(1);
  expect(found(52, 1.5), "2 points higher, for a bit less").toBe(0);
  expect(found(49, 1), "a point lower, at half the cost").toBe(1);
  expect(found(49, 1.1), "a point lower, at over half").toBe(0);
  expect(found(48, 0.1), "2 points lower, for almost nothing").toBe(0);
  expect(found(50, 0), "a cost of 0 is not known").toBe(0);
  expect(found(null, 0.1), "no score").toBe(0);
});

it("names the best 3, one model once, with both scores and costs and where they come from", () => {
  const others = [
    score("Comet 5 (High)", 55, 3),
    score("Dart (High)", 60, 4),
    score("Ember (High)", 55, 1.234),
    score("Flare (High)", 54, 1),
  ];
  expect(forLead(others, "zeta/comet-5", "beta/comet-5", "zeta/dart", "zeta/ember", "zeta/flare")).toEqual([
    {
      key: "model:lead",
      title: "lead: zeta/dart looks better than acme/bolt-2.1",
      detail: [
        "lead runs acme/bolt-2.1 at high",
        "zeta/dart scores clearly higher at high: 60 against 50, $4 against $2 a task",
        "zeta/ember scores clearly higher at high: 55 against 50, $1.2 against $2 a task",
        "beta/comet-5 scores clearly higher at high: 55 against 50, $3 against $2 a task",
        "Artificial Analysis Intelligence Index 9.1, https://artificialanalysis.ai/",
      ].join("; "),
    },
  ]);
});

it("skips only suggestions, before choosing a provider, and gives context only for the models named", () => {
  const scores = [now, score("Shop Comet 5", 80), score("Dart", 70), score("Cometary", 60)];
  const ids = ["hub/shop/Comet.5", "hub/dart", "acme/cometary", "acme2/cometary", "acme/missing"];
  const roles = [lead, { ...lead, role: "shep" }, { ...lead, role: "fallback-gpt" }];
  const skip = ["comet:except=shep", "dart", "provider:acme"];
  const findings = compareModels(9.1, scores, roles, ids, skip, (role, current, others) =>
    [role, current, ...others].join(" "),
  );
  expect(findings.map((row) => row.context)).toEqual([
    "lead acme/bolt-2.1 acme2/cometary",
    "shep acme/bolt-2.1 hub/shop/Comet.5 acme2/cometary",
    "fallback-gpt acme/bolt-2.1 acme2/cometary",
    undefined,
  ]);
  expect(findings.at(-1)?.detail).toContain("acme/missing");
  expect(findings.at(-1)).not.toHaveProperty("context");
});

it("compares two models at the effort nearest the role's that both are listed at", () => {
  const compared = (...others: ReadonlyArray<Score>) =>
    forLead([score("Bolt 2.1 (Low)", 30, 1), score("Bolt 2.1 (Max)", 58, 9), ...others], "zeta/comet-5")[0]?.detail;
  expect(compared(score("Comet 5 (Max)", 70), score("Comet 5 (High, Default Fallback)", 53))).toContain(
    "at high: 53 against 50",
  );
  expect(compared(score("Comet 5 (Max)", 57)), "its max is under Bolt's own").toBeUndefined();
  expect(compared(score("Comet 5 (Max)", 61))).toContain("at max: 61 against 58");
  expect(compared(score("Comet 5 (Medium)", 90)), "no effort in common").toBeUndefined();
  expect(compared(score("Comet 5", 53)), "a single setting").toContain(
    "at high (one is listed at a single setting): 53 against 50",
  );
  expect(
    compared(score("Comet 5 (Reasoning)", 90), score("Comet 5 (High)", null)),
    "its high has no score",
  ).toBeUndefined();
  const off = { ...lead, effort: "off" };
  const plain = [score("Bolt 2.1 (Non-reasoning)", 20), score("Comet 5 (Reasoning)", 90)];
  expect(compareModels(9.1, plain, [off], ["zeta/comet-5"]), "one reasons and the other does not").toEqual([]);
});

it("reports a model it cannot match or score, and guesses none", () => {
  const roles = [lead, { ...lead, role: "judge", model: "acme/bolt-1" }];
  const scores = [
    now,
    score("Bolt 1", null),
    score("Comet 5+ (High)", 90),
    score("Dart (Jan '26)", 90),
    score("Ember (High)", 90),
    score("EMBER (High)", 20),
  ];
  const runnable = ["acme/bolt-2.1", "zeta/ember", "zeta/comet-5", "zeta/comet-5-fast", "zeta/dart"];
  expect(compareModels(9.1, scores, roles, runnable)).toEqual([
    {
      key: "models:not-compared",
      title: "1 roles and 4 models not compared",
      detail:
        "no score for the model of judge (acme/bolt-1); " +
        "no model of that name for zeta/comet-5, zeta/comet-5-fast, zeta/dart, zeta/ember; " +
        "Artificial Analysis Intelligence Index 9.1, https://artificialanalysis.ai/",
    },
  ]);
});

it("never recommends the lead's family for review, even from a different provider", () => {
  const roles = ["judge", "fallback-judge-1", "builder"].map((role) => ({ ...lead, role, model: "acme/dart" }));
  const scores = [now, score("Bolt 3 (High)", 90), score("Dart (High)", 50)];
  const found = compareModels(9.1, scores, [lead, ...roles], ["other/bolt-3"]);
  expect(found.map(({ key }) => key)).toEqual(["model:lead", "model:builder"]);
});

it("looks for a fallback step's model only among the providers it may come from", () => {
  const step = { ...lead, providers: new Set(["acme"]) };
  const scores = [now, score("Comet 5 (High)", 60), score("Dart (High)", 55)];
  const [finding] = compareModels(9.1, scores, [step], ["zeta/comet-5", "acme/dart"]);
  expect(finding?.title).toBe("lead: acme/dart looks better than acme/bolt-2.1");
});

// The runner sends a finding again only when its hash changes.
it.effect("keeps a finding's hash until its models, scores, costs or index version change", () =>
  Effect.gen(function* () {
    const models = ["zeta/comet-5", "beta/comet-5", "zeta/dart"];
    const hash = Effect.fn(function* (version: number, scores: ReadonlyArray<Score>, runnable = models) {
      const found = compareModels(version, scores, [lead], runnable);
      const rows = yield* routineFindings(found.map((finding) => JSON.stringify(finding)).join("\n"));
      return rows.map((row) => ("hash" in row ? row.hash : ""));
    });
    const comet = score("Comet 5 (High)", 55, 3);
    const dart = score("Dart (High)", 40, 3);
    const first = yield* hash(9.1, [now, comet, dart]);
    expect(first).toHaveLength(1);
    expect(yield* hash(9.1, [now, comet, dart], models.toReversed()), "Pi lists them in another order").toEqual(first);

    expect(yield* hash(9.1, [score("New 1", 99), dart, comet, now]), "another order, and a model Pi has not").toEqual(
      first,
    );
    const ember = { ...comet, name: "Dart (High)", cost: 3.004 };
    expect(yield* hash(9.1, [now, comet, ember])).toEqual(yield* hash(9.1, [now, { ...comet, cost: 3.01 }, ember]));
    expect(yield* hash(9.1, [now, { ...comet, cost: 3.004 }, { ...dart, index: 41 }]), "a loser's score").toEqual(
      first,
    );

    expect(yield* hash(9.1, [now, { ...comet, index: 56 }, dart]), "its score").not.toEqual(first);
    expect(yield* hash(9.1, [now, { ...comet, cost: 4 }, dart]), "its cost").not.toEqual(first);
    expect(yield* hash(9.1, [{ ...now, index: 51 }, comet, dart]), "the role's own score").not.toEqual(first);
    expect(yield* hash(9.1, [now, comet, { ...dart, index: 60 }]), "a better one").not.toEqual(first);
    expect(yield* hash(9.2, [now, comet, dart]), "the index").not.toEqual(first);
  }),
);

// Why the query fails in a home with no key, which it reads after the roles.
const failure = (lead: string, judge: string, claude: string, standIn?: string, skip = "") => {
  const home = mkdtempSync(join(tmpdir(), "routine-models-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin");
  const pi = join(home, ".local/share/bercail/pi");
  mkdirSync(bin);
  mkdirSync(pi, { recursive: true });
  symlinkSync(execFileSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).trim(), join(bin, "jq"));
  const models = ["openai gpt-9-astra", "openai gpt-9-sol", "opencode-go bolt-2", "claude-bridge claude-opus-9"];
  const table = ["provider model context max-out thinking", ...models.map((model) => `${model} 1M 128K yes`)];
  writeFileSync(join(bin, "pi"), `#!/bin/sh\necho '${table.join("\n")}'\n`, { mode: 0o755 });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n${claude}\n`, { mode: 0o755 });
  const role = (name: string, model: string) => ["env", `BERCAIL_ROLE=${name}`, "pi", "--model", `${model}:high`];
  const roles = {
    "bstack-builder": role("builder", lead),
    "bstack-judge": role("judge", judge),
    ...(standIn && { "bstack-judge-sol": role("judge", standIn) }),
  };
  writeFileSync(join(pi, "lead.json"), JSON.stringify(role("lead", lead)));
  writeFileSync(join(pi, "roles.json"), JSON.stringify(roles));
  writeFileSync(join(pi, "models"), "");
  mkdirSync(join(home, ".config/bercail"), { recursive: true });
  const config = `[shep]\nmodel = "opencode-go/bolt-2"\n[routine.weekly]\n${skip}\n`;
  writeFileSync(join(home, ".config/bercail/config.toml"), config);
  const env = { HOME: home, PATH: bin };
  return routineModels("weekly").pipe(
    Effect.flip,
    Effect.map((error) => error.message),
    Effect.provideService(Env, { vars: Effect.succeed(env), namesIntact: Effect.succeed(true) }),
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      ),
    ),
  );
};
const ASTRA = "openai/gpt-9-astra";
const SOL = "openai/gpt-9-sol";
const OUT = `echo '{"loggedIn":false,"authMethod":"none"}'; exit 1`;
const posixOnly = it.effect.skipIf(process.platform === "win32");

posixOnly("rejects a bad skip in the named routine before checking logins", () =>
  Effect.gen(function* () {
    const check = (skip: string) => failure(ASTRA, SOL, "exit 2", undefined, `skip = ${skip}`);
    for (const bad of ['"bolt"', '["bolt", 1]', '["provider:"]', '["bolt:except="]', '["bolt:except=shep2"]']) {
      expect(yield* check(bad), bad).toContain("[routine.weekly] skip");
    }
    expect(yield* check('["bolt:except=shep", "provider:acme"]')).toContain("did not say whether it is logged in");
    expect(yield* check('["bolt:except=fallback-judge-1"]')).toContain("did not say whether it is logged in");
    expect(yield* check('["bolt:except=fallback-lead-0"]')).toContain("[routine.weekly] skip");
  }),
);

// A run that succeeds without Claude's models would drop their findings, and send them again as new.
posixOnly("fails when Claude Code's login check breaks, and goes on when it says logged out", () =>
  Effect.gen(function* () {
    expect(yield* failure(ASTRA, SOL, OUT)).toContain("no Artificial Analysis key");
    for (const broken of [
      "exit 2",
      OUT.replace("exit 1", "exit 2"),
      "echo '{'",
      `echo '{"loggedIn":true}'`,
      `echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 1`,
    ]) {
      expect(yield* failure(ASTRA, SOL, broken), broken).toContain("did not say whether it is logged in");
    }
  }),
);

posixOnly("fails when bercail sibling would start no judge for the lead", () =>
  Effect.gen(function* () {
    expect(yield* failure(ASTRA, "opencode-go/bolt-2", OUT)).toContain("GPT leads require an OpenAI Sol judge");
    expect(yield* failure("opencode-go/bolt-2", "opencode-go/bolt-2", OUT)).toContain("review blocked");
    expect(yield* failure("opencode-go/bolt-2", SOL, OUT)).toContain("no Artificial Analysis key");
    // The stand-in is the judge compared, so a login it lacks is named.
    expect(yield* failure("opencode-go/bolt-2", "opencode-go/bolt-2", OUT, "openai/gpt-10-sol")).toContain(
      "the judge runs openai/gpt-10-sol",
    );
  }),
);
