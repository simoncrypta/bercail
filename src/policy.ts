// lib/policy.sh's policy_json for the compiled bercail: a repo's
// .bercail/policy.toml, the person's [policy."<main checkout>"] in config.toml,
// and trust by sha256, without the brief and prompt texts. A value that lets
// agents do more than the default (looser) counts from the repo's file only
// once the person trusts that exact file: the guard relies on it.
// tests/policy_native.test.ts holds it to bash's while bash still has it.
import { createHash } from "node:crypto";
import { Effect, FileSystem } from "effect";
import { deskSecretFile, secretProblem } from "./deskSecret.ts";
import { gitOut } from "./git.ts";
import { Paths } from "./platform/capabilities.ts";
import { isJsonObject, jsonOf } from "./json.ts";
import { json } from "./platform/config.ts";
import { variable } from "./platform/env.ts";
import type { TomlRecord, TomlValue } from "./platform/toml.ts";
import { records as tomlRecords } from "./platform/toml.ts";
import { configFile, entireCapture, mainCheckout, physical, tilde } from "./repo.ts";

export const POLICY_FILE = ".bercail/policy.toml";

export type PolicyValue = TomlValue;

// POLICY_DEFAULTS, in its order.
export const POLICY_DEFAULTS = {
  push: "ask",
  integrate: "",
  pr_draft: false,
  release: "",
  agent_may_release: false,
  merge_reversible: false,
  rebase_keeps_pick: false,
  rules: "",
  pr_template: "",
  provenance: "line",
  review: "by-stakes",
  high_stakes: [],
  diff_budget: 400,
  review_budget: 1000,
  required_ci: [],
  shep_may_run: [],
  production_scripts: [],
} satisfies Readonly<Record<string, PolicyValue>>;

// Each key's default, by name.
export const DEFAULTS: ReadonlyMap<string, PolicyValue> = new Map(Object.entries(POLICY_DEFAULTS));

// jq's test(): ^ is the start of the text, and $ its end or the line break that ends it.
const OUTSIDE = /^\/|(^|\/)\.\.(\/|\n?$)/;
const OUTSIDE_OR_PATHSPEC = /^[/:]|(^|\/)\.\.(\/|\n?$)/;
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml\n?$/;

const isString = (v: PolicyValue): v is string => typeof v === "string";
const unique = (v: ReadonlyArray<TomlValue>) => new Set(v.map(json)).size === v.length;

// Oniguruma's \s, which jq's regexes use: not JavaScript's, which takes U+FEFF and leaves U+0085.
export const WS = String.raw`\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`;
// jq's sub("^\\s+"; "") | sub("\\s+$"; "").
export const trim = (s: string) => s.replace(new RegExp(`^[${WS}]+`), "").replace(new RegExp(`[${WS}]+$`), "");

// high_stakes as a string: one glob a line, without blanks or comments.
const globs = (v: PolicyValue): PolicyValue =>
  isString(v)
    ? v
        .split("\n")
        .map(trim)
        .filter((line) => line !== "" && !line.startsWith("#"))
    : v;

// _policy_object's ok(): whether V is allowed for K, or undefined for a key it does not know.
const allowed = (k: string, v: PolicyValue): boolean | undefined => {
  switch (k) {
    case "push":
      return v === "ask" || v === "branch" || v === "main";
    case "integrate":
      return v === "pr" || v === "direct";
    case "pr_draft":
    case "agent_may_release":
    case "merge_reversible":
    case "rebase_keeps_pick":
      return typeof v === "boolean";
    case "release":
    case "rules":
      return isString(v);
    case "provenance":
      return v === "line" || v === "trailer" || v === "none";
    case "pr_template":
      return isString(v) && !OUTSIDE.test(v);
    case "review":
      return v === "always" || v === "by-stakes" || v === "none";
    case "high_stakes":
      return typeof v === "object" && v.every((g) => isString(g) && g.length > 0 && !OUTSIDE_OR_PATHSPEC.test(g));
    case "diff_budget":
    case "review_budget":
      return typeof v === "bigint" ? v >= 1n : typeof v === "number" && v >= 1 && Number.isInteger(v);
    case "required_ci":
      return typeof v === "object" && unique(v) && v.every((f) => isString(f) && WORKFLOW.test(f));
    case "shep_may_run":
      return (
        typeof v === "object" &&
        unique(v) &&
        v.every((w) => w === "cleanup" || w === "land ref delete" || w === "trail link" || w === "trail merge")
      );
    case "production_scripts":
      return typeof v === "object" && v.every((s) => isString(s) && s.length > 0 && !OUTSIDE.test(s));
    default:
      return undefined;
  }
};

// _policy_object: the known keys among RECORDS as one object, a later line
// winning, and a warning naming WHERE for each unknown key, bad value, and
// line the reader could not take, in bash's order.
export const policyObject = (records: ReadonlyArray<TomlRecord>, where: string) => {
  const object: Record<string, PolicyValue> = {};
  const rows: Array<{ key: string; value: PolicyValue; ok: boolean | undefined }> = [];
  for (const record of records) {
    if ("value" in record) {
      const value = record.key === "high_stakes" ? globs(record.value) : record.value;
      rows.push({ key: record.key, value, ok: allowed(record.key, value) });
    }
  }
  for (const row of rows) {
    if (row.ok === true) {
      object[row.key] = row.value;
    }
  }
  const warnings = [
    ...records.flatMap((r) => ("error" in r ? [`bercail policy: ${where} line ${r.line}: ${r.error}`] : [])),
    ...records.flatMap((r) =>
      "raw" in r
        ? [`bercail policy: ${where} line ${r.line}: ${r.key} = ${r.raw}: use a quoted string, true, or false`]
        : [],
    ),
    ...rows.flatMap((row) =>
      row.ok === true
        ? []
        : [
            `bercail policy: ${where}: ${row.ok === undefined ? `unknown key ${row.key}` : `${row.key} = ${json(row.value)} is not allowed`}, ignored`,
          ],
    ),
  ];
  return { object, warnings };
};

// looser(): whether V, from the repo's file, lets agents do more than the
// default. Untrusted, such a value falls back to the default.
export const looser = (k: string, v: PolicyValue): boolean => {
  switch (k) {
    case "push":
      return v !== "ask";
    case "agent_may_release":
    case "merge_reversible":
    case "rebase_keeps_pick":
      return v === true;
    case "review":
      return v === "none";
    case "diff_budget":
    case "review_budget": {
      const d = DEFAULTS.get(k);
      return (
        (typeof v === "number" || typeof v === "bigint") && (typeof d === "number" || typeof d === "bigint") && v > d
      );
    }
    case "required_ci":
    case "shep_may_run":
      return !Array.isArray(v) || v.length > 0;
    default:
      return false;
  }
};

// The text of FILE when it is a regular file (links followed), or none.
const regularText = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* fs.stat(path).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
    return file ? yield* fs.readFile(path).pipe(Effect.orElseSucceed(() => undefined)) : undefined;
  });

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);

const inPolicy = (r: TomlRecord) => r.section?.length === 2 && r.section[0] === "policy";

// _policy_local: the keys the person set for MAIN under [policy."<path>"], a
// path whose ~ expanded and folder made physical is MAIN.
const policyLocal = (main: string, config: string, records: ReadonlyArray<TomlRecord> | undefined) =>
  Effect.gen(function* () {
    if (records === undefined) {
      return { object: {}, warnings: [] };
    }
    const { home } = yield* Paths;
    // _policy_scopes: jq -r's lines of each name, as written, once each.
    const names = new Set(records.filter(inPolicy).flatMap((r) => (r.section?.[1] ?? "").split("\n")));
    const scopes: Array<string> = [];
    for (const name of names) {
      if ((yield* physical(tilde(home, name))) === main) {
        scopes.push(name);
      }
    }
    if (scopes.length === 0) {
      return { object: {}, warnings: [] };
    }
    const mine = records.filter((r) => inPolicy(r) && scopes.includes(r.section?.[1] ?? ""));
    return policyObject(mine, `${config} [policy."${main}"]`);
  });

export interface PolicyJson {
  readonly repo: string;
  readonly root: string;
  readonly file: string;
  readonly sha256: string;
  readonly trusted: boolean;
  readonly entire: boolean;
  readonly desk_secret: { readonly file: string; readonly problem: string } | null;
  readonly policy: Readonly<Record<string, PolicyValue>>;
  readonly sources: Readonly<Record<string, string>>;
  readonly untrusted: ReadonlyArray<string>;
}

export type PolicyRead =
  | { readonly error: string }
  | { readonly json: PolicyJson; readonly warnings: ReadonlyArray<string> };

// policy_json DIR: the effective policy and where each value came from, with
// the warnings bash prints on stderr. None, and why, when DIR is no checkout.
export const policyJson = (dir: string) =>
  Effect.gen(function* () {
    const top = yield* gitOut(["-C", dir, "rev-parse", "--show-toplevel"], { quiet: true });
    if (!top.ok) {
      const refused: PolicyRead = { error: `bercail policy: ${dir} is not a git checkout` };
      return refused;
    }
    const root = yield* physical(top.out);
    const main = (yield* mainCheckout(root)) ?? root;
    const warnings: Array<string> = [];
    let file = "";
    let hash = "";
    let trusted = false;
    let repo: Record<string, PolicyValue> = {};
    const bytes = yield* regularText(`${root}/${POLICY_FILE}`);
    if (bytes !== undefined) {
      file = `${root}/${POLICY_FILE}`;
      hash = createHash("sha256").update(bytes).digest("hex");
      const read = policyObject(
        tomlRecords(decode(bytes)).filter((r) => r.section === null || r.section.length === 0),
        file,
      );
      repo = read.object;
      warnings.push(...read.warnings);
      const state = (yield* variable("XDG_STATE_HOME")) ?? `${(yield* Paths).home}/.local/state`;
      const trust = yield* regularText(`${state}/bercail/policy-trust.json`);
      if (trust !== undefined) {
        // jq's .[$m].sha256: null has none; any other kind of value is an error.
        const all = yield* jsonOf(decode(trust));
        const entry = isJsonObject(all) ? all[main] : undefined;
        trusted = isJsonObject(entry) && entry.sha256 === hash;
      }
    }
    const config = yield* configFile;
    const configBytes = yield* regularText(config);
    const configRecords = configBytes === undefined ? undefined : tomlRecords(decode(configBytes));
    const local = yield* policyLocal(main, config, configRecords);
    warnings.push(...local.warnings);
    const entire = yield* entireCapture(root);
    const secretFile =
      configRecords === undefined ? undefined : yield* deskSecretFile(configRecords, (yield* Paths).home, main);
    const secret =
      secretFile === undefined ? null : { file: secretFile, problem: (yield* secretProblem(secretFile)) ?? "" };
    const policy: Record<string, PolicyValue> = {};
    const sources: Record<string, string> = {};
    const untrusted: Array<string> = [];
    for (const [k, fallback] of Object.entries(POLICY_DEFAULTS)) {
      const own = local.object[k];
      const theirs = repo[k];
      if (own !== undefined) {
        policy[k] = own;
        sources[k] = "local";
      } else if (theirs !== undefined && looser(k, theirs) && !trusted) {
        policy[k] = fallback;
        sources[k] = `default: the repo says ${typeof theirs === "string" ? theirs : json(theirs)}, not trusted`;
        untrusted.push(k);
      } else if (theirs !== undefined) {
        policy[k] = theirs;
        sources[k] = "repo";
      } else {
        policy[k] = fallback;
        sources[k] = "default";
      }
    }
    const result: PolicyJson = {
      repo: main,
      root,
      file,
      sha256: hash,
      trusted,
      entire,
      desk_secret: secret,
      policy,
      sources,
      untrusted,
    };
    const read: PolicyRead = { json: result, warnings };
    return read;
  });
