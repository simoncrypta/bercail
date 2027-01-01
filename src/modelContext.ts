// Secondary evidence only. None of these reads gets the Artificial Analysis key.
import { Console, Effect, FileSystem, Schema } from "effect";
import { at, isJsonObject, jsonOf } from "./json.ts";
import { keyOf, piKey, reviewRole } from "./modelCompare.ts";
import { Proc } from "./platform/capabilities.ts";

const scale = "https://labs.scale.com/leaderboard/";
const catalog = "https://opencode.ai/inference/go/v1/models";
const atlas = ["overall", "testwriting", "refactoring", "qna"];
const names: Readonly<Record<string, string>> = {
  overall: "SWE Atlas Overall",
  testwriting: "Test Writing",
  refactoring: "Refactoring",
  qna: "SWE Atlas QnA",
  hil: "HiL-Bench",
  "psi-bench": "PSI Bench",
};
const amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Entry = Schema.Struct({
  model: Schema.String,
  version: Schema.String,
  score: amount,
  confidenceInterval_upper: amount,
  deprecated: Schema.optional(Schema.Boolean),
  contaminationMessage: Schema.optional(Schema.String),
});
const entries = Schema.is(Schema.NonEmptyArray(Entry));
const levelOf = /^(low|medium|high|xhigh|max)$/;
type Board = Map<string, { score: number; margin: number; setting: string } | null>;

// Next streams JSON inside strings. Check the route, not the navigation list of all boards.
const boardsOn = (html: string, slug: string) => {
  let stream = "";
  for (const [, chunk] of html.matchAll(/self\.__next_f\.push\(\[1,(".*?")\]\)<\/script>/g)) {
    stream += String(JSON.parse(chunk ?? ""));
  }
  const payloads = stream.matchAll(/^([a-f0-9]+):([[{].*)$/gm);
  const records = new Map(Array.from(payloads, ([, id, body]) => [id, body] as const));
  const root: unknown = JSON.parse(records.get("0") ?? "null");
  if (JSON.stringify(at(root, "c")) !== JSON.stringify(["", "leaderboard", slug])) {
    return undefined;
  }
  const boards = new Map<string, Board>();
  const add = (key: string, rows: unknown) => {
    if (!entries(rows) || boards.has(key)) {
      throw new Error("unexpected Scale board");
    }
    const board: Board = new Map();
    for (const row of rows) {
      const [, name, harness, level] = /^(.+) \(([\w .-]{1,48})\)(?: (\w+))?$/.exec(row.model) ?? [];
      // PSI puts effort in version; HiL sometimes names a different, dated build there.
      const { version } = row;
      const psi = key === "psi-bench";
      const dated = level && /^\d{4}$/.test(level);
      const build = key === "hil" && /^[\w./]+(?:-[\w.]+)+$/.test(version);
      const valid = psi
        ? !level && levelOf.test(version)
        : (!version || build) && (!level || dated || levelOf.test(level));
      if (!name || !valid) {
        throw new Error("unknown Scale setting");
      }
      const model = keyOf(name);
      const different = build && piKey(version) !== model;
      if (row.deprecated || row.contaminationMessage || different || dated) {
        continue;
      }
      const setting = `${harness} ${psi ? version : (level ?? "(effort unspecified)")}`;
      board.set(model, board.has(model) ? null : { score: row.score, margin: row.confidenceInterval_upper, setting });
    }
    boards.set(key, board);
  };
  const section = /^([a-f0-9]+):I\[.*,"LeaderboardEntriesSection"\]$/m.exec(stream)?.[1];
  // Follow only records linked from the route tree. The stream can carry unrelated sections.
  const linked = new Set([JSON.stringify(at(root, "f"))]);
  for (const line of linked) {
    JSON.parse(line, (_, value: unknown) => {
      const ref = typeof value === "string" && /^\$L?([a-f0-9]+)$/.exec(value)?.[1];
      const record = ref && records.get(ref);
      if (record) {
        linked.add(record);
      }
      const variants = at(value, "variants");
      if (slug !== "swe-atlas" && section && Array.isArray(value) && value[0] === "$" && value[1] === `$L${section}`) {
        add(slug, at(value[3], "entries"));
      } else if (slug === "swe-atlas" && at(value, "leaderboardTitle") === "SWE Atlas" && Array.isArray(variants)) {
        for (const variant of variants) {
          if (isJsonObject(variant) && typeof variant.key === "string" && atlas.includes(variant.key)) {
            add(variant.key, variant.entries);
          }
        }
      }
      return value;
    });
  }
  return (slug === "swe-atlas" ? atlas : [slug]).every((key) => boards.has(key)) ? boards : undefined;
};

const price = Schema.Struct({ price: amount });
const limits = Schema.NullOr(Schema.Struct({ go: amount, "go-plus": amount, "go-teams": amount }));
const GoModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  go: Schema.Struct({ monthly_usage: limits, training: Schema.Boolean }),
  cost: Schema.Struct({ text: Schema.Struct({ input: price, output: price }) }),
});
const tiers = { go: "Go", "go-plus": "Go Plus", "go-teams": "Go Teams" };
const goPrices = (body: string, tier?: keyof typeof tiers) => {
  const prices = new Map<string, { model: string | null; terms: string }>();
  const data = at(JSON.parse(body), "data");
  const rows: ReadonlyArray<unknown> = Array.isArray(data) ? data : [];
  for (const row of rows.filter(Schema.is(GoModel))) {
    const { monthly_usage: limit, training } = row.go;
    const usage = !tier
      ? "Go (set go_plan for limits)"
      : `${tiers[tier]}: ${limit ? `$${limit[tier]} monthly usage` : "no limit listed"}`;
    const { input, output } = row.cost.text;
    const terms = `${usage}, base $${input.price} in/$${output.price} out per 1M tokens${training ? ", trains on requests" : ""}`;
    // The Go name can include a newer release date than the stable id used by AA.
    const model = keyOf(row.name);
    prices.set(`opencode-go/${row.id}`, { model: model === keyOf(row.id) ? model : null, terms });
  }
  return prices;
};

// Scale's terms specify browser access. Never use the person's profile.
const pageOf = (slug: string) =>
  Effect.gen(function* () {
    const profile = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const flags = ["--headless", "--dump-dom", "--disable-background-networking"];
    const args = [...flags, "--blink-settings=imagesEnabled=false", `--user-data-dir=${profile}`, scale + slug];
    const bounds = { timeout: 20_000, killGroup: true, maxBuffer: 1024 * 1024 };
    const result = yield* (yield* Proc).run("chromium", args, bounds);
    return result.exitCode === 0 ? yield* Effect.try(() => boardsOn(result.stdout, slug)) : undefined;
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => undefined),
  );

const verdict = (board: Board | undefined, current?: string | null, other?: string | null) => {
  if (!board || current === undefined || other === undefined) {
    return "unavailable";
  }
  const a = current && board.get(current);
  const b = other && board.get(other);
  if (!a || !b) {
    return "not listed";
  }
  // The boards publish hundredths. Don't let binary rounding split touching intervals.
  const close = Math.round(100 * Math.abs(b.score - a.score)) <= Math.round(100 * (a.margin + b.margin));
  const result = close ? "too close to call" : b.score > a.score ? "agrees" : "disagrees";
  return `${result} (${b.setting} vs ${a.setting})`;
};

export const modelContext = Effect.fn(function* (ids: ReadonlyArray<string>, tier?: keyof typeof tiers) {
  const boards = new Map<string, Board>();
  for (const slug of ["swe-atlas", "hil", "psi-bench"]) {
    const page = yield* pageOf(slug);
    if (!page) {
      yield* Console.error(`Scale Labs ${slug} unavailable; check chromium and ${scale}${slug}`);
    }
    page?.forEach((board, key) => boards.set(key, board));
  }
  const args = ["-q", "-fsS", "--max-time", "15", "--max-filesize", "1048576", catalog];
  const prices = yield* (yield* Proc).run("curl", args).pipe(
    Effect.flatMap(({ exitCode, stdout }) => Effect.try(() => (exitCode === 0 ? goPrices(stdout, tier) : undefined))),
    Effect.orElseSucceed(() => undefined),
  );
  const plans = new Map(Object.entries({ opencode: "OpenCode credits", "claude-bridge": "Claude plan" }));
  const providers = new Set(ids.map((id) => id.split("/")[0]));
  for (const provider of ["openai", "openai-codex"].filter((p) => providers.has(p))) {
    const check = ["auth", "check", "--provider", provider, "--no-refresh", "--json"];
    const auth = yield* (yield* Proc).run("pi", check, { timeout: 5000, killGroup: true, maxBuffer: 65_536 }).pipe(
      Effect.flatMap(({ exitCode, stdout }) => (exitCode === 0 ? jsonOf(stdout) : Effect.undefined)),
      Effect.orElseSucceed(() => undefined),
    );
    if (at(auth, "authType") === "oauth") {
      plans.set(provider, "ChatGPT plan");
    }
  }
  const plan = (id: string) =>
    id.startsWith("opencode-go/")
      ? `OpenCode ${prices?.get(id)?.terms ?? "Go terms unavailable"}`
      : (plans.get(id.split("/")[0] ?? "") ?? "plan unknown");
  const model = (id: string) => (id.startsWith("opencode-go/") ? prices?.get(id)?.model : piKey(id));
  return (role: string, current: string, others: ReadonlyArray<string>) => {
    const shep = role === "shep" || role.startsWith("fallback-shep-");
    const keys = shep ? ["hil", "psi-bench"] : reviewRole(role) ? ["qna"] : atlas.slice(0, 3);
    return [
      `Current: ${plan(current)}`,
      ...others.map((id) => {
        const results = keys.map((key) => `${names[key]} ${verdict(boards.get(key), model(current), model(id))}`);
        return `${id} (${plan(id)}); Scale Labs: ${results.join("; ")}`;
      }),
    ].join("\n           ");
  };
});
